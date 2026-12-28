/**
 * Formato del respaldo (docs/seguridad/RESPALDOS.md). Un solo archivo por noche, coopasaportes_respaldo_AAAA-MM-DD.zip:
 *
 *   LEEME.txt                 sin cifrar: qué es y cómo se restaura (no lleva datos)
 *   contenido.zip             cifrado con AES-256 (se abre con 7-Zip y la contraseña del respaldo)
 *     manifiesto.json         fecha, rama, migraciones, filas y huella de cada tabla, bitácora, adjuntos y la huella de cada archivo
 *     base/coopasaportes.dump       pg_dump -Fc del esquema coopasaportes (estructura, permisos, RLS, disparadores y datos)
 *     base/migraciones.dump   pg_dump -Fc de public.coopasaportes_schema_migrations
 *     claves/claves.env       PII_KEY, PII_INDEX_KEY y PII_KEY_VERSION (decisión del usuario del 19-nov-2026: dentro del respaldo)
 *     adjuntos/<ruta>         cada expediente y comprobante con la misma ruta que tiene en Hostinger
 *
 * El ZIP de adentro existe porque un ZIP cifrado deja ver los nombres de sus archivos sin la contraseña, y las carpetas de los
 * adjuntos llevan el nombre del socio: así, sin la contraseña solo se ven «LEEME.txt» y «contenido.zip».
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, openAsBlob } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import { BlobReader, configure, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter, type Entry, type FileEntry } from '@zip.js/zip.js';
import type { SqlClient } from '../migrate.js';

configure({ useWebWorkers: false });

export const FORMATO = 1;
export const INNER = 'contenido.zip';
export const MANIFEST = 'manifiesto.json';
export const DUMP_SCHEMA = 'base/coopasaportes.dump';
export const DUMP_MIGRATIONS = 'base/migraciones.dump';
export const KEYS = 'claves/claves.env';
export const BLOB_DIR = 'adjuntos/';

export interface Manifest {
  formato: number;
  creado: string;
  /** Fecha del respaldo en Tegucigalpa (la del nombre del archivo). */
  fecha: string;
  rama: string;
  servidor: string;
  pg_dump: string;
  migraciones: string[];
  /** Por tabla (esquema.tabla): filas y huella md5 de su contenido completo, para comprobar la restauración fila por fila. */
  tablas: Record<string, { filas: number; huella: string }>;
  contabilidad: { debe: string; haber: string };
  bitacora: { eventos: number; ultimo_hash: string | null; problemas: number | null };
  adjuntos: { esperados: number; guardados: number; bytes: number; faltantes: string[]; huella_distinta: string[] };
  claves: boolean;
  /** Cada archivo del contenido (menos este manifiesto) con su huella SHA-256 y su tamaño. */
  archivos: Record<string, { sha256: string; bytes: number }>;
}

/** Fecha de hoy en Tegucigalpa (AAAA-MM-DD). */
export function fechaTegucigalpa(d = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Tegucigalpa', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

export const backupName = (fecha: string): string => `coopasaportes_respaldo_${fecha}.zip`;
export const BACKUP_NAME_RE = /^coopasaportes_respaldo_(\d{4}-\d{2}-\d{2})\.zip$/;

/** Ajustes de sesión para que la huella de una tabla sea la misma en el origen y en la copia restaurada. */
export const FINGERPRINT_SETTINGS = "SET TimeZone = 'UTC'; SET DateStyle = 'ISO, YMD'; SET IntervalStyle = 'postgres'; SET extra_float_digits = 1; SET bytea_output = 'hex'";

/** Filas y huella de cada tabla del esquema coopasaportes y del registro de migraciones. */
export async function tableFingerprints(db: SqlClient): Promise<Manifest['tablas']> {
  const tables = await db.query<{ t: string }>(
    "SELECT format('%I.%I', schemaname, tablename) AS t FROM pg_tables WHERE schemaname = 'coopasaportes' OR (schemaname = 'public' AND tablename = 'coopasaportes_schema_migrations') ORDER BY 1");
  const out: Manifest['tablas'] = {};
  for (const { t } of tables) {
    const [r] = await db.query<{ n: string; h: string | null }>(`SELECT count(*)::text AS n, md5(string_agg(x::text, E'\\n' ORDER BY x::text COLLATE "C")) AS h FROM ${t} x`);
    out[t] = { filas: Number(r!.n), huella: r!.h ?? '' };
  }
  return out;
}

const hasTable = async (db: SqlClient, t: string): Promise<boolean> =>
  (await db.query<{ ok: boolean }>('SELECT to_regclass($1) IS NOT NULL AS ok', [t]))[0]!.ok;

/** Debe y haber de toda la contabilidad (deben ser iguales) y estado de la cadena de la bitácora. */
export async function financialSummary(db: SqlClient, verifyAudit: boolean): Promise<Pick<Manifest, 'contabilidad' | 'bitacora'>> {
  const [j] = await db.query<{ d: string; h: string }>('SELECT coalesce(sum(debit), 0)::text AS d, coalesce(sum(credit), 0)::text AS h FROM coopasaportes.journal_line');
  const [a] = await db.query<{ n: string; h: string | null }>(
    "SELECT count(*)::text AS n, (SELECT encode(hash, 'hex') FROM coopasaportes.audit_log ORDER BY chain_pos DESC LIMIT 1) AS h FROM coopasaportes.audit_log");
  let problemas: number | null = null;
  if (verifyAudit) problemas = Number((await db.query<{ n: string }>('SELECT count(*)::text AS n FROM coopasaportes.audit_verify()'))[0]!.n);
  return { contabilidad: { debe: j!.d, haber: j!.h }, bitacora: { eventos: Number(a!.n), ultimo_hash: a!.h, problemas } };
}

/** Todos los adjuntos a los que apunta la base (ruta en el almacén y huella SHA-256 de sus bytes). */
export async function blobInventory(db: SqlClient): Promise<{ path: string; sha256: string }[]> {
  const parts = [
    "SELECT object_key AS path, encode(sha256, 'hex') AS sha FROM coopasaportes.member_document",
    "SELECT object_key, encode(sha256, 'hex') FROM coopasaportes.receipt_proof"];
  if (await hasTable(db, 'coopasaportes.payment_report_decision')) {
    // Al decidirse, el comprobante se mueve de la carpeta de pendientes a la definitiva: la ruta vigente es la de la decisión.
    parts.push("SELECT r.object_key, encode(r.sha256, 'hex') FROM coopasaportes.payment_report r WHERE NOT EXISTS (SELECT 1 FROM coopasaportes.payment_report_decision d WHERE d.report_id = r.id)");
    parts.push("SELECT object_key, encode(sha256, 'hex') FROM coopasaportes.payment_report_decision");
  }
  const rows = await db.query<{ path: string; sha: string }>(`${parts.join(' UNION ')} ORDER BY 1`);
  return rows.map((r) => ({ path: r.path, sha256: r.sha }));
}

export const sha256Hex = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

export async function fileHash(path: string, algo: 'sha256' | 'md5' = 'sha256'): Promise<{ hex: string; bytes: number }> {
  const h = createHash(algo);
  let bytes = 0;
  for await (const chunk of createReadStream(path)) { h.update(chunk as Buffer); bytes += (chunk as Buffer).length; }
  return { hex: h.digest('hex'), bytes };
}

/* ───────── Escritura ───────── */

/** El ZIP de adentro, sin cifrar y sin comprimir (los dump ya vienen comprimidos; las fotos y los PDF también). */
export class InnerZip {
  private readonly w: ZipWriter<unknown>;
  readonly files: Manifest['archivos'] = {};

  constructor(path: string) {
    this.w = new ZipWriter(Writable.toWeb(createWriteStream(path)) as WritableStream, { level: 0, zip64: true });
  }

  async addBytes(name: string, data: Uint8Array): Promise<void> {
    this.files[name] = { sha256: sha256Hex(data), bytes: data.length };
    await this.w.add(name, new Uint8ArrayReader(data));
  }

  async addFile(name: string, path: string): Promise<void> {
    const h = await fileHash(path);
    this.files[name] = { sha256: h.hex, bytes: h.bytes };
    await this.w.add(name, new BlobReader(await openAsBlob(path)));
  }

  /** Cierra con el manifiesto (que no se lista a sí mismo). */
  async close(manifest: Manifest): Promise<void> {
    await this.w.add(MANIFEST, new Uint8ArrayReader(new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`)));
    await this.w.close();
  }
}

export const MIN_PASSWORD = 20;

export function checkPassword(p: string | undefined): string {
  if (!p || p.length < MIN_PASSWORD) throw new Error(`Falta RESPALDO_CLAVE o es corta: use al menos ${MIN_PASSWORD} caracteres al azar`);
  return p;
}

/** Archivo final: LEEME.txt sin cifrar y el ZIP de adentro cifrado con AES-256. */
export async function writeOuterZip(outPath: string, innerPath: string, password: string, leeme: string): Promise<void> {
  const w = new ZipWriter(Writable.toWeb(createWriteStream(outPath)) as WritableStream, { level: 0, zip64: true });
  await w.add('LEEME.txt', new Uint8ArrayReader(new TextEncoder().encode(leeme)));
  await w.add(INNER, new BlobReader(await openAsBlob(innerPath)), { password, encryptionStrength: 3, zipCrypto: false });
  await w.close();
}

/* ───────── Lectura ───────── */

const isFile = (e: Entry): e is FileEntry => !e.directory;

async function entryToFile(e: FileEntry, dest: string, password?: string): Promise<void> {
  await mkdir(dirname(dest), { recursive: true });
  await e.getData(Writable.toWeb(createWriteStream(dest)) as WritableStream, password ? { password } : {});
}

/** Rutas seguras dentro de la carpeta de trabajo (un ZIP alterado no escribe fuera de ella). */
function safeJoin(root: string, name: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9/_.-]*$/.test(name) || name.split('/').some((p) => p === '..' || p === '')) throw new Error(`Nombre de archivo no válido en el respaldo: ${name}`);
  return join(root, ...name.split('/'));
}

/**
 * Abre el respaldo con la contraseña, saca el contenido a `workDir` y comprueba la huella de cada archivo contra el
 * manifiesto. Lanza si la contraseña no es la correcta o si falta o cambió cualquier archivo.
 */
export async function openBackup(path: string, password: string, workDir: string): Promise<Manifest> {
  const outer = new ZipReader(new BlobReader(await openAsBlob(path)));
  const entry = (await outer.getEntries()).filter(isFile).find((e) => e.filename === INNER);
  if (!entry) throw new Error(`El archivo no es un respaldo de coopasaportes (no trae ${INNER})`);
  const innerPath = join(workDir, INNER);
  try {
    await entryToFile(entry, innerPath, password);
  } catch (e) {
    throw new Error(/password/i.test((e as Error).message) ? 'La contraseña del respaldo no es la correcta' : `No se pudo abrir el respaldo: ${(e as Error).message}`);
  } finally {
    await outer.close();
  }

  const inner = new ZipReader(new BlobReader(await openAsBlob(innerPath)));
  try {
    const entries = (await inner.getEntries()).filter(isFile);
    const m = entries.find((e) => e.filename === MANIFEST);
    if (!m) throw new Error('El respaldo no trae su manifiesto');
    const manifest = JSON.parse(new TextDecoder().decode(await m.getData(new Uint8ArrayWriter()))) as Manifest;
    if (manifest.formato !== FORMATO) throw new Error(`Formato de respaldo ${manifest.formato} no reconocido (se esperaba ${FORMATO})`);
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const e of entries) {
      if (e.filename === MANIFEST) continue;
      const expected = manifest.archivos[e.filename];
      if (!expected) { problems.push(`sobra ${e.filename}`); continue; }
      const dest = safeJoin(workDir, e.filename);
      await entryToFile(e, dest);
      const h = await fileHash(dest);
      if (h.hex !== expected.sha256 || h.bytes !== expected.bytes) problems.push(`cambió ${e.filename}`);
      seen.add(e.filename);
    }
    for (const name of Object.keys(manifest.archivos)) if (!seen.has(name)) problems.push(`falta ${name}`);
    if (problems.length) throw new Error(`El respaldo está incompleto o alterado (${problems.length}): ${problems.slice(0, 5).join('; ')}`);
    return manifest;
  } finally {
    await inner.close();
  }
}

export function leemeText(fecha: string): string {
  return [
    `Respaldo de coopasaportes del ${fecha}.`,
    '',
    'contenido.zip está cifrado (AES-256). Se abre con 7-Zip (https://www.7-zip.org) y la contraseña de los respaldos.',
    'Adentro: la base de datos completa (base/), los expedientes y comprobantes con sus carpetas (adjuntos/),',
    'las claves de los datos personales (claves/) y manifiesto.json con los conteos y las huellas para comprobarlo.',
    '',
    'Para restaurar todo, en la carpeta apps/api del proyecto:',
    '  npx tsx --env-file=<archivo .env de la rama> src/db/restaurar.ts --archivo <este archivo>',
    'Primero ensaya (no cambia nada); el procedimiento completo está en docs/seguridad/RESPALDOS.md.',
    '',
    'Contiene datos personales: no lo comparta y no lo abra en computadoras ajenas.',
    ''].join('\r\n');
}
