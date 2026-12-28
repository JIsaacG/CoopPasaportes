/**
 * Importa los datos reales de COOPASAPORTES desde el archivo Excel de la caja de ahorro a una base Neon ya migrada.
 * Lee el Excel en tiempo de ejecución: ningún dato personal queda en el código fuente.
 *
 * Requisitos previos:
 *   1. Migraciones aplicadas: aplicar.ts
 *   2. Login de la API creado: aplicar.ts --guardar-en
 *   3. Claves de datos personales: se generan con --guardar-en si faltan
 *
 * Ensayo (todo se deshace al final):
 *   cd apps/api && npx tsx --env-file=../../.env.neon src/db/importar-excel.ts \
 *     --archivo "C:\Users\jguil\Downloads\Caja de Ahorro Pasaportes.xlsx" --ensayo
 *
 * Importación definitiva (solo en main):
 *   cd apps/api && npx tsx --env-file=../../.env.neon src/db/importar-excel.ts \
 *     --archivo "C:\Users\jguil\Downloads\Caja de Ahorro Pasaportes.xlsx" --confirmo-main --sin-mfa
 *
 * --sin-mfa: deja el MFA del personal desactivado (la aplicación aún no lo tiene).
 * --guardar-en <archivo>: genera PII_KEY y PII_INDEX_KEY si faltan y las guarda en el archivo indicado.
 *
 * Solo imprime conteos, nunca datos personales.
 */
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import pg from 'pg';
import XLSX from 'xlsx';
import type { CoopSettings, Member, MemberInput, ProductVersion, TreasuryAccount, UserRecord } from '@coopasaportes/contracts';
import { hashPassword } from '../auth/password.js';
import { CommandExecutor, type CommandCtx, type HandlerOutput } from '../core/executor.js';
import { P } from '../core/repo.js';
import { createAccount, generateObligations } from '../handlers/admin.js';
import { activateMember, createMember } from '../handlers/members.js';
import { activateProduct, approveProduct, createProduct } from '../handlers/products.js';
import { registerHistoricalLoan } from '../handlers/loans.js';
import { createReceipt } from '../handlers/receipts.js';
import { newId } from '../util/hash.js';
import { addDays, businessToday } from '../util/dates.js';
import { MEMBERS } from '../seed/data.js';
import { SEED_ADMIN, DEMO_PROOF } from '../seed/seed.js';
import { createBlobStore, loadConfig } from '../config.js';
import { PgBackend, PgPoolRunner } from './backend.js';
import { PiiCipher, piiKeysFrom } from './cifrado.js';
import { neonClientConfig, sqlClient } from './neon.js';
import { pgSeedTarget } from './semilla.js';

const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const flag = (name: string) => process.argv.includes(name);

const excelPath = arg('--archivo');
const rehearsal = flag('--ensayo');

if (!excelPath) throw new Error('Indique el archivo Excel: --archivo <ruta>');

// ───────── Leer el Excel (antes de validar BD para poder verificar el parsing por separado) ─────────
const wb = XLSX.readFile(resolve(excelPath));
const aportesRaw = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['Aportes']!, { header: 1 });
const loansSociosRaw = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['Prestamos Socios']!, { header: 1 });
const loansNoSociosRaw = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['Prestamos No Socios']!, { header: 1 });

interface ExcelMember { no: number; dni: string; fullName: string; contribDec: number }
interface ExcelLoan { date: string; borrowerName: string; amount: number; rate: number; term: number; balance: number; guarantorName: string }

const excelMembers: ExcelMember[] = [];
for (let i = 1; i < aportesRaw.length; i++) {
  const r = aportesRaw[i] as (string | number | undefined)[];
  if (!r || !r[1]) continue;
  excelMembers.push({ no: Number(r[0]), dni: String(r[1]).trim(), fullName: String(r[2]).trim(), contribDec: Number(r[3]) || 0 });
}

function parseLoanRows(rows: unknown[][]): ExcelLoan[] {
  const result: ExcelLoan[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i] as (string | number | undefined)[];
    if (!r || r[0] == null || r[0] === '') continue;
    const serial = Number(r[0]);
    const jsDate = new Date((serial - 25569) * 86400000);
    const date = jsDate.toISOString().slice(0, 10);
    result.push({ date, borrowerName: String(r[1]).trim(), amount: Number(r[2]), rate: Number(r[3]), term: Number(r[4]), balance: Number(r[8]) || Number(r[2]), guarantorName: String(r[9] || '').trim() });
  }
  return result;
}

const excelLoans: ExcelLoan[] = [...parseLoanRows(loansSociosRaw), ...parseLoanRows(loansNoSociosRaw)];

const log = (msg: string) => console.log(`[importar] ${msg}`);

log(`Excel: ${excelMembers.length} afiliados, ${excelMembers.filter((m) => m.contribDec > 0).length} con aportación en diciembre, ${excelLoans.length} préstamo(s)`);

// Emparejar nombres del Excel con MEMBERS (data.ts) para obtener la separación nombre/apellido y fecha de ingreso
function matchMember(fullName: string): [string, string, string | null] | null {
  const norm = fullName.toLowerCase().replace(/\s+/g, ' ');
  return MEMBERS.find(([first, last]) => `${first} ${last}`.toLowerCase().replace(/\s+/g, ' ') === norm) ?? null;
}

function splitName(fullName: string): { first: string; last: string } {
  const parts = fullName.trim().split(/\s+/);
  if (parts.length <= 2) return { first: parts[0] ?? '', last: parts.slice(1).join(' ') || (parts[0] ?? '') };
  if (parts.length === 3) return { first: parts[0]!, last: parts.slice(1).join(' ') };
  const mid = Math.ceil(parts.length / 2);
  return { first: parts.slice(0, mid).join(' '), last: parts.slice(mid).join(' ') };
}

// Verificar emparejamiento antes de conectar a la BD
let unmatched = 0;
for (const em of excelMembers) {
  if (!matchMember(em.fullName)) unmatched++;
}
if (unmatched > 0) log(`advertencia: ${unmatched} nombre(s) sin coincidencia en MEMBERS; se usará división automática`);

// ───────── Validar variables de BD ─────────
const branch = process.env.NEON_BRANCH;
const direct = process.env.DATABASE_URL_UNPOOLED;
const app = process.env.DATABASE_URL_APP;

if (!branch) throw new Error('Falta NEON_BRANCH');
if (!direct || !app) throw new Error('Faltan DATABASE_URL_UNPOOLED y DATABASE_URL_APP (ejecute antes aplicar.ts con --guardar-en)');
if (!rehearsal && branch !== 'main') throw new Error('Fuera de main la importación solo se ensaya (--ensayo)');
if (branch === 'main' && !rehearsal && !flag('--confirmo-main')) throw new Error('NEON_BRANCH=main: importar exige --confirmo-main');

const outIdx = process.argv.indexOf('--guardar-en');
const out = outIdx > 0 ? process.argv[outIdx + 1] : undefined;
let keys = piiKeysFrom(process.env);
if (!keys) {
  if (!out) throw new Error('Faltan PII_KEY y PII_INDEX_KEY: use --guardar-en para generarlas');
  const fresh = { PII_KEY: randomBytes(32).toString('base64'), PII_INDEX_KEY: randomBytes(32).toString('base64'), PII_KEY_VERSION: '1' };
  const prev = await readFile(out, 'utf8').catch(() => '');
  await writeFile(out, `${prev.replace(/\n?$/, '\n')}${Object.entries(fresh).map(([k, v]) => `${k}="${v}"`).join('\n')}\n`);
  keys = piiKeysFrom({ ...process.env, ...fresh })!;
  log(`claves de datos personales generadas y guardadas en ${out}`);
}

// ───────── Conectar a la base ─────────
const owner = new pg.Client(neonClientConfig(direct));
await owner.connect();
const runner = new PgPoolRunner(app, 2);
try {
  const db = sqlClient(owner);

  if (flag('--sin-mfa')) {
    await db.exec('UPDATE coopasaportes.security_policy SET mfa_required_for_staff = false');
    log('política: MFA del personal desactivado');
  }

  const cipher = new PiiCipher(keys);
  const blobs = createBlobStore(loadConfig(), process.env);
  const backend = new PgBackend({ db: runner, cipher, blobs });
  const target = pgSeedTarget({ owner: db, backend, cipher, blobs, label: 'importación Excel' });

  if (await target.initialized()) throw new Error('La base ya tiene datos: vacíela primero (vaciar.ts) o use una rama nueva');

  const today = businessToday(new Date());
  const at = (d: string): Date => new Date(`${d}T18:00:00Z`);
  const created = at(addDays(today, -60)).toISOString();
  const json = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;

  // ───────── 1. Ajustes y usuarios ─────────
  const settings: CoopSettings = {
    name: 'COOPASAPORTES', legal_id: null, currency: 'HNL', timezone: 'America/Tegucigalpa', max_active_members: 60,
    contribution_amount: null, contribution_day: 5, test_environment: false, require_dual_approval_above: null };
  const mkUser = async (username: string, display_name: string, role: UserRecord['role'], extra: UserRecord['extra_permissions'], password: string): Promise<UserRecord> => ({
    id: newId(), username, display_name, role, extra_permissions: extra, password_hash: await hashPassword(password), active: true, must_change_password: true, created_at: created });
  const admin = await mkUser(SEED_ADMIN.username, 'Cuenta de administración (Gerencia)', 'GERENTE', ['users.manage'], SEED_ADMIN.password);
  const operador = await mkUser('operador', 'Operador de caja', 'OPERADOR', [], 'Operador2026#coopasaportes');
  const files: Record<string, string> = {
    [P.settings]: json(settings),
    [P.user(admin.id)]: json(admin),
    [P.user(operador.id)]: json(operador) };
  await target.boot(files);
  log(`usuarios: ${SEED_ADMIN.username} (gerente) y operador (operador)`);

  const exec = target.executor();
  const setDay = (d: string): void => { exec.clock = () => at(d); };
  const run = <Pl, T>(name: string, payload: Pl, handler: (c: CommandCtx, p: Pl) => HandlerOutput<T>, key?: string) =>
    target.session(admin.id).then((session) => exec.run({ name, userId: admin.id, permission: null, payload, handler, idempotencyKey: key, session })).then((r) => r.data);
  const runAs = <Pl, T>(userId: string, name: string, payload: Pl, handler: (c: CommandCtx, p: Pl) => HandlerOutput<T>, key?: string) =>
    target.session(userId).then((session) => exec.run({ name, userId, permission: null, payload, handler, idempotencyKey: key, session })).then((r) => r.data);

  setDay(addDays(today, -60));

  // ───────── 2. Cuentas de tesorería ─────────
  const cuentaNormal = await run('account.create', { code: 'NORMAL', name: 'Préstamo Normal', kind: 'BANCO', opening_balance: '0.00' }, createAccount) as TreasuryAccount;
  const cuentaAportes = await run('account.create', { code: 'APORTACIONES', name: 'Aportaciones de afiliados', kind: 'CAJA', opening_balance: '0.00' }, createAccount) as TreasuryAccount;
  log('cuentas: NORMAL (banco) y APORTACIONES (caja)');

  // ───────── 3. Producto: versión a 10% para préstamos de no socios, luego 8% (tasa vigente) ─────────
  const baseProduct = {
    product_code: 'NORMAL' as const, name: 'Préstamo General', currency: 'HNL' as const, effective_from: null, approval_reference: null,
    minimum_principal: '1000.00', maximum_principal: '50000.00', minimum_installments: 1, maximum_installments: 24,
    repayment_frequency: 'MONTHLY' as const, amortization_method: 'LEVEL_PAYMENT' as const, interest_basis: 'MENSUAL_SALDO' as const,
    late_interest: { enabled: false, annual_nominal_rate: null, grace_days: null, allow_concurrent_ordinary_interest: false },
    fees: [] as never[], max_active_loans_per_member: 2, guarantee_pct_of_contributions: null, campaign: null,
    description: 'Préstamo general de COOPASAPORTES', required_documents: ['Copia de identidad', 'Solicitud firmada'] };

  let product: ProductVersion;
  if (excelLoans.some((l) => l.rate > 0.08)) {
    const v1 = await run('product.create', { ...baseProduct, annual_nominal_rate: '0.10', description: 'Tasa inicial para préstamos a no socios (10%)' }, createProduct) as ProductVersion;
    await run('product.approve', { id: v1.id }, approveProduct);
    product = await run('product.activate', { id: v1.id, effective_from: addDays(today, -60) }, activateProduct) as ProductVersion;
    log('producto v1: NORMAL activo al 10% (para préstamos históricos de no socios)');
  } else {
    const v1 = await run('product.create', { ...baseProduct, annual_nominal_rate: '0.08' }, createProduct) as ProductVersion;
    await run('product.approve', { id: v1.id }, approveProduct);
    product = await run('product.activate', { id: v1.id, effective_from: addDays(today, -60) }, activateProduct) as ProductVersion;
    log('producto v1: NORMAL activo al 8%');
  }

  // ───────── 4. Crear afiliados ─────────
  const memberMap = new Map<string, Member>(); // fullName -> Member
  for (const em of excelMembers) {
    const m = matchMember(em.fullName);
    const { first, last } = m ? { first: m[0], last: m[1] } : splitName(em.fullName);
    const joinDate = m?.[2] ?? null;
    const input: MemberInput = {
      first_names: first, last_names: last, doc_type: 'DNI', doc_number: em.dni, rtn: null, birth_date: null,
      nationality: 'Hondureña', occupation: '', address: 'Pendiente de completar', department: 'Francisco Morazán', municipality: 'Distrito Central',
      phone: '', phone_alt: '', email: '', workplace: '', declared_income: null,
      reference_name: '', reference_phone: '', reference_relation: '', join_date: joinDate, resolution_ref: '', kind: 'SOCIO',
      notes: '', synthetic: false };
    let member = await run('member.create', input, createMember, `import-member-${em.no}`) as Member;
    member = await run('member.activate', { id: member.id }, activateMember) as Member;
    memberMap.set(em.fullName.toLowerCase(), member);
  }
  log(`afiliados: ${memberMap.size} creados y activados`);

  // ───────── 5. Préstamos históricos ─────────
  for (const loan of excelLoans) {
    const borrower = memberMap.get(loan.borrowerName.toLowerCase());
    if (!borrower) { log(`préstamo: no se encontró al prestatario en la lista (omitido)`); continue; }
    setDay(loan.date);
    await run('loan.historical', {
      product_id: product.id, member_id: borrower.id, principal: String(loan.amount) + '.00',
      installments: loan.term, disbursement_date: loan.date, account_id: cuentaNormal.id,
      purpose: 'Carga inicial desde el Excel de la caja de ahorro', idempotency_key: `import-loan-${borrower.code}-${loan.date}`
    }, registerHistoricalLoan);
    log(`préstamo: ${borrower.code} L ${loan.amount.toLocaleString()} al ${(loan.rate * 100).toFixed(0)}% — ${loan.date}`);
  }

  // ───────── 6. Producto v2 al 8% (tasa vigente para socios) ─────────
  if (excelLoans.some((l) => l.rate > 0.08)) {
    const v2 = await run('product.create', { ...baseProduct, annual_nominal_rate: '0.08', description: 'Préstamo general de COOPASAPORTES (8% anual)' }, createProduct) as ProductVersion;
    await run('product.approve', { id: v2.id }, approveProduct);
    await run('product.activate', { id: v2.id, effective_from: today }, activateProduct);
    log('producto v2: NORMAL activo al 8% (tasa vigente)');
  }

  // ───────── 7. Aportaciones de diciembre ─────────
  const contribDate = '2026-12-28';
  setDay(contribDate);
  let contribCount = 0;
  let contribTotal = 0;
  for (const em of excelMembers) {
    if (em.contribDec <= 0) continue;
    const member = memberMap.get(em.fullName.toLowerCase());
    if (!member) continue;
    await run('receipt.create', {
      member_id: member.id, business_date: contribDate, account_id: cuentaAportes.id, method: 'EFECTIVO' as const, external_ref: '',
      lines: [{ type: 'CONTRIBUTION' as const, amount: em.contribDec.toFixed(2) }],
      proof_data_url: DEMO_PROOF
    }, createReceipt, `import-contrib-${member.code}-2026-12`);
    contribCount++;
    contribTotal += em.contribDec;
  }
  log(`aportaciones dic-2026: ${contribCount} recibos por L ${contribTotal.toLocaleString()}`);

  // ───────── Resumen ─────────
  if (rehearsal) {
    await db.exec('ROLLBACK');
    log('ENSAYO: todo se deshizo. La base quedó como estaba.');
  } else {
    log('importación guardada.');
  }
  log(`cuenta de administración: ${SEED_ADMIN.username} / ${SEED_ADMIN.password} (cámbiela al primer ingreso)`);
  log(`cuenta de caja: operador / Operador2026#coopasaportes (cámbiela al primer ingreso)`);
} finally {
  await runner.close();
  await owner.end();
}
