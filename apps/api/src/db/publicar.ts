import { createHash, randomBytes } from 'node:crypto';
import { hashPassword } from '../auth/password.js';
import { P } from '../core/repo.js';
import type { BlobStore } from '../store/blobs.js';
import type { PiiCipher } from './cifrado.js';
import { applyOps, loadCatalog, loadDocs, plan, type Loaded, type PlanEnv } from './mapa.js';
import type { SqlClient } from './migrate.js';

type Doc = Record<string, any>;

/**
 * Estados por los que pasa un préstamo nacido en el sistema hasta su estado actual. La base exige que empiece SOLICITADO y
 * que recorra transiciones válidas (0002, tg_prestamo); los importados del registro anterior (origin IMPORTADO) entran tal cual.
 */
const ETAPAS: Record<string, string[]> = {
  SOLICITADO: [], EN_REVISION: ['EN_REVISION'], RECHAZADO: ['RECHAZADO'], DESISTIDO: ['DESISTIDO'], APROBADO: ['APROBADO'],
  APROBACION_VENCIDA: ['APROBADO', 'APROBACION_VENCIDA'], DESEMBOLSADO: ['APROBADO', 'DESEMBOLSADO'],
  CANCELADO_POR_PAGO: ['APROBADO', 'DESEMBOLSADO', 'CANCELADO_POR_PAGO'], ANULADO: ['APROBADO', 'DESEMBOLSADO', 'ANULADO'],
};

/** El préstamo como estaba en una etapa anterior: sin lo que se registra al aprobar, al desembolsar o al cancelar. */
function loanAt(l: Doc, status: string): Doc {
  if (status === l.status) return l;
  const at: Doc = { ...l, status, closed_at: null, closed_reason: null };
  if (status !== 'DESEMBOLSADO') Object.assign(at, { disbursed_at: null, disbursement_date: null, disbursement_account_id: null });
  if (status === 'SOLICITADO') Object.assign(at, { contract: null, approvals: [] });
  return at;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** UUID estable (formato v5) derivado de un id que no lo es: el mismo id da siempre el mismo UUID. */
function stableUuid(id: string): string {
  const h = createHash('sha256').update(`coopasaportes:${id}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Los cierres históricos de la importación del respaldo tienen ids legibles (HIS-2013-2021) y la base usa UUID: se
 * reemplazan por un UUID estable en la ruta y en todo valor JSON que sea exactamente ese id (filas, dividendos, reporte).
 */
export function normalizeIds(files: ReadonlyMap<string, string>): { files: Map<string, string>; renamed: Map<string, string> } {
  const closingId = (path: string) => /^state\/closings\/(.+)\.json$/.exec(path)?.[1];
  const renamed = new Map<string, string>();
  for (const path of files.keys()) {
    const id = closingId(path);
    if (id && !UUID.test(id)) renamed.set(id, stableUuid(id));
  }
  if (!renamed.size) return { files: new Map(files), renamed };
  const re = new RegExp(`"(${[...renamed.keys()].map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})"`, 'g');
  const out = new Map<string, string>();
  for (const [path, content] of files) {
    const id = closingId(path);
    out.set(id && renamed.has(id) ? `state/closings/${renamed.get(id)}.json` : path, content.replace(re, (_, k: string) => `"${renamed.get(k)}"`));
  }
  return { files: out, renamed };
}

/** Lo que conserva un arranque con solo los afiliados: configuración, usuarios, productos, cuentas de caja y afiliados. */
const AFILIADOS_CONSERVA = [P.settings, P.counters, 'config/access/', 'config/products/', 'state/treasury/', 'state/members/'];
/** Lo que descarta: préstamos, ahorros, obligaciones, pagos reportados, peticiones de préstamo, recibos, contabilidad, cierres, historial, bitácora y derivados. */
const AFILIADOS_DESCARTA = ['state/loans/', 'state/savings/', 'state/obligations/', 'state/closings/', 'state/import/', 'state/reminders/', 'state/payment_reports/', 'state/loan_requests/',
  'events/', 'journals/', 'receipts/', 'audit/', P.idempotency, P.memberIndex];
const startsWithAny = (path: string, list: string[]) => list.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p));

/**
 * Arranque con los datos reales de afiliados y sin movimientos: deja socios y clientes (con su expediente), los usuarios, la
 * configuración, los productos y las cuentas de caja (con saldo cero); quita préstamos, ahorros y todo lo que nace de ellos. Los contadores de
 * préstamos y recibos vuelven a cero (la numeración empieza de nuevo); el de afiliados se conserva.
 * Una ruta que no esté en ninguna de las dos listas detiene todo: un tipo de documento nuevo debe clasificarse aquí.
 */
export function soloAfiliados(files: ReadonlyMap<string, string>): { files: Map<string, string>; dropped: Record<string, number> } {
  const out = new Map<string, string>();
  const dropped: Record<string, number> = {};
  for (const [path, content] of files) {
    if (startsWithAny(path, AFILIADOS_DESCARTA)) {
      const kind = path.split('/').slice(0, path.startsWith('state/') ? 2 : 1).join('/');
      dropped[kind] = (dropped[kind] ?? 0) + 1;
    } else if (!startsWithAny(path, AFILIADOS_CONSERVA)) {
      throw new Error(`Documento sin clasificar para el arranque con solo afiliados: ${path.split('/').slice(0, 2).join('/')}`);
    } else if (path === P.settings) {
      // Datos reales: sin la fecha fija ni la franja de una demostración anterior, y fuera del modo de pruebas.
      const { demo_as_of: _d, banner: _b, ...settings } = JSON.parse(content) as Record<string, unknown>;
      out.set(path, JSON.stringify({ ...settings, test_environment: false }));
    } else if (path === P.counters) {
      out.set(path, JSON.stringify({ member: (JSON.parse(content) as { member?: number }).member ?? 0 }));
    } else if (path.startsWith('state/treasury/')) {
      // El saldo de una cuenta sale solo de los asientos (vista treasury_balance), incluido el de apertura, que se descarta:
      // la cuenta arranca en cero y el saldo real se registra después (asiento de apertura, BASE_DE_DATOS.md §4.6).
      out.set(path, JSON.stringify({ ...JSON.parse(content), opening_balance: '0.00', balance: '0.00' }));
    } else {
      out.set(path, content);
    }
  }
  return { files: out, dropped };
}

/**
 * Publica un conjunto de documentos (una siembra o una importación ya armada en memoria) en una base vacía, como propietario
 * y dentro de la transacción que abra quien llama. Crea también el usuario SISTEMA de las tareas automáticas.
 * Adjuntos: se leen todos (la base guarda su huella SHA-256) y, si se indica `blobs`, se copian allí los que falten.
 * Datos reales: solo con la migración de datos aprobada (docs/seguridad/BASE_DE_DATOS.md §4); las pruebas usan datos ficticios.
 */
export async function publishDocs(db: SqlClient, o: {
  files: ReadonlyMap<string, string>;
  readBlob: (path: string) => Promise<string | null>;
  blobs?: BlobStore;
  cipher: PiiCipher;
}): Promise<{ documents: number; operations: number; attachments: number; copied: number; staged: number; renamed: Map<string, string> }> {
  const [{ n } = { n: 0 }] = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM coopasaportes.settings');
  if (n > 0) throw new Error('La base ya tiene datos: publicar solo se hace sobre una base vacía');

  // Contraseña aleatoria que nadie conoce: el usuario SISTEMA no inicia sesión (la API lo rechaza) y solo abre sesiones de tarea.
  await db.query("INSERT INTO coopasaportes.app_user (username, display_name, role, password_hash) VALUES ('sistema', 'Tarea automática', 'SISTEMA', $1)",
    [await hashPassword(randomBytes(32).toString('base64url'))]);

  const { files, renamed } = normalizeIds(o.files);
  const blobs = new Map<string, string>();
  let copied = 0;
  for (const [path, content] of files) {
    const doc = JSON.parse(content) as { documents?: Record<string, { path?: string }>; proof?: { path?: string } };
    const refs = path.startsWith('state/members/') ? Object.values(doc.documents ?? {}).map((d) => d.path) : path.startsWith('receipts/') ? [doc.proof?.path] : [];
    for (const ref of refs) {
      if (!ref || blobs.has(ref)) continue;
      const data = await o.readBlob(ref);
      if (!data) throw new Error(`Falta el adjunto ${ref}`);
      if (o.blobs && !(await o.blobs.exists(ref))) { await o.blobs.put(ref, data); copied++; }
      blobs.set(ref, data);
    }
  }

  // Primera pasada: todo, con los préstamos del sistema en SOLICITADO y sin el enlace al préstamo que los refinanció (puede
  // insertarse después); luego una pasada por cada transición pendiente y, al final, los enlaces.
  const first = new Map(files);
  const stages: Record<string, string>[] = [];
  const links: Record<string, string> = {};
  let staged = 0;
  for (const [path, content] of files) {
    if (!path.startsWith('state/loans/')) continue;
    const l = JSON.parse(content) as Doc;
    const steps = (l.origin ?? 'SISTEMA') === 'SISTEMA' ? ETAPAS[l.status as string] : [];
    if (!steps) throw new Error(`Préstamo ${String(l.number)}: estado desconocido ${String(l.status)}`);
    if (!steps.length && !l.refinanced_by) continue;
    first.set(path, JSON.stringify({ ...loanAt(l, steps.length ? 'SOLICITADO' : l.status), refinanced_by: null }));
    steps.forEach((status, i) => { (stages[i] ??= {})[path] = JSON.stringify({ ...loanAt(l, status), refinanced_by: null }); });
    if (l.refinanced_by) links[path] = content;
    if (steps.length) staged++;
  }
  // Las cuentas del portal de socios apuntan a su afiliado, que la base inserta después que los usuarios, y no pueden existir
  // sin él (socio_vinculado): entran completas al final, junto con los enlaces de refinanciamiento.
  for (const [path, content] of files) {
    if (!path.startsWith('config/access/') || !(JSON.parse(content) as Doc).member_id) continue;
    first.delete(path);
    links[path] = content;
  }
  if (Object.keys(links).length) stages.push(links);

  const receipts = new Map<string, string>();
  for (const [path, content] of files) {
    if (!path.startsWith('receipts/')) continue;
    const r = JSON.parse(content) as { id: string; folio: string };
    receipts.set(r.folio, r.id);
  }
  const env: PlanEnv = { cipher: o.cipher, sessionUserId: null, actorName: 'importación', blobs, receiptByFolio: () => receipts };
  const cat = await loadCatalog(db);
  const empty: Loaded = { files: new Map(), version: '0', revisions: new Map(), payments: new Map(), memberDocs: new Map(), hiddenPii: new Set() };
  let operations = 0;
  for (const [i, changes] of [Object.fromEntries(first), ...stages].entries()) {
    const ops = plan(i === 0 ? empty : await loadDocs(db, o.cipher), changes, env);
    await applyOps(db, cat, ops, 'importación', true);
    operations += ops.length;
  }
  return { documents: files.size, operations, attachments: blobs.size, copied, staged, renamed };
}
