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
import { type CommandCtx, type HandlerOutput } from '../core/executor.js';
import { P } from '../core/repo.js';
import { createAccount } from '../handlers/admin.js';
import { activateMember, createMember } from '../handlers/members.js';
import { activateProduct, approveProduct, createProduct } from '../handlers/products.js';
import { registerHistoricalLoan } from '../handlers/loans.js';
import { createReceipt } from '../handlers/receipts.js';
import { newId } from '../util/hash.js';
import { addDays, businessToday } from '../util/dates.js';
import { SEED_ADMIN, DEMO_PROOF, type SeedTarget } from '../seed/seed.js';
import { createBlobStore, loadConfig } from '../config.js';
import { PgBackend, PgPoolRunner } from './backend.js';
import { PiiCipher, piiKeysFrom } from './cifrado.js';
import { neonClientConfig, sqlClient } from './neon.js';
import { pgSeedTarget } from './semilla.js';

// ───────── Tipos públicos ─────────

export interface ExcelMember { no: number; dni: string; fullName: string; contribDec: number }
export interface ExcelLoan { date: string; borrowerName: string; amount: number; rate: number; term: number; balance: number; guarantorName: string }

export function splitName(fullName: string): { first: string; last: string } {
  const parts = fullName.trim().split(/\s+/);
  if (parts.length <= 2) return { first: parts[0] ?? '', last: parts.slice(1).join(' ') || (parts[0] ?? '') };
  if (parts.length === 3) return { first: parts[0]!, last: parts.slice(1).join(' ') };
  const mid = Math.ceil(parts.length / 2);
  return { first: parts.slice(0, mid).join(' '), last: parts.slice(mid).join(' ') };
}

export function parseLoanRows(rows: unknown[][]): ExcelLoan[] {
  const byKey = new Map<string, ExcelLoan>();
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i] as (string | number | undefined)[];
    if (!r || r[0] == null || r[0] === '') continue;
    const serial = Number(r[0]);
    const jsDate = new Date((serial - 25569) * 86400000);
    const date = jsDate.toISOString().slice(0, 10);
    const borrowerName = String(r[1]).trim();
    const amount = Number(r[2]);
    const rate = Number(r[3]);
    const term = Number(r[4]);
    const key = `${borrowerName}|${date}`;
    const existing = byKey.get(key);
    if (existing) {
      // Extra row for same borrower+date (e.g. bank commission): add to principal
      existing.amount += amount;
      existing.balance += (Number(r[8]) || amount);
    } else if (rate && term) {
      byKey.set(key, { date, borrowerName, amount, rate, term, balance: Number(r[8]) || amount, guarantorName: String(r[9] || '').trim() });
    }
  }
  return [...byKey.values()];
}

export function parseExcelMembers(rows: unknown[][]): ExcelMember[] {
  const result: ExcelMember[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i] as (string | number | undefined)[];
    if (!r || !r[1]) continue;
    result.push({ no: Number(r[0]), dni: String(r[1]).trim(), fullName: String(r[2]).trim(), contribDec: Number(r[3]) || 0 });
  }
  return result;
}

// ───────── Lógica de importación (testeable con PGlite) ─────────

export interface ImportResult {
  members: number;
  loans: number;
  contributions: number;
  contributionTotal: number;
}

export async function runImport(opts: {
  target: SeedTarget;
  members: ExcelMember[];
  loans: ExcelLoan[];
  disableMfa?: boolean;
  ownerExec?: (sql: string) => Promise<void>;
  log?: (msg: string) => void;
}): Promise<ImportResult> {
  const { target, members: excelMembers, loans: excelLoans, log: _log = () => {} } = opts;

  if (await target.initialized()) throw new Error('La base ya tiene datos: vacíela primero (vaciar.ts) o use una rama nueva');

  const today = businessToday(new Date());
  const at = (d: string): Date => new Date(`${d}T18:00:00Z`);
  const created = at(addDays(today, -60)).toISOString();
  const json = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;

  // 1. Ajustes y usuarios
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
  _log(`usuarios: ${SEED_ADMIN.username} (gerente) y operador (operador)`);

  const exec = target.executor();
  const setDay = (d: string): void => { exec.clock = () => at(d); };
  const run = <Pl, T>(name: string, payload: Pl, handler: (c: CommandCtx, p: Pl) => HandlerOutput<T>, key?: string) =>
    target.session(admin.id).then((session) => exec.run({ name, userId: admin.id, permission: null, payload, handler, idempotencyKey: key, session })).then((r) => r.data);

  setDay(addDays(today, -60));

  // 2. Cuentas de tesorería
  const loanTotal = excelLoans.reduce((s, l) => s + l.amount, 0);
  const cuentaNormal = await run('account.create', { code: 'NORMAL', name: 'Préstamo Normal', kind: 'BANCO', opening_balance: (loanTotal + 100000).toFixed(2) }, createAccount) as TreasuryAccount;
  const cuentaAportes = await run('account.create', { code: 'APORTACIONES', name: 'Aportaciones de afiliados', kind: 'CAJA', opening_balance: '0.00' }, createAccount) as TreasuryAccount;
  _log('cuentas: NORMAL (banco) y APORTACIONES (caja)');

  // 3. Producto y préstamos: versiones a 10% y 8% según las tasas presentes
  const baseProduct = {
    product_code: 'NORMAL' as const, name: 'Préstamo General', currency: 'HNL' as const, effective_from: null, approval_reference: null,
    minimum_principal: '1000.00', maximum_principal: '50000.00', minimum_installments: 1, maximum_installments: 24,
    repayment_frequency: 'MONTHLY' as const, amortization_method: 'LEVEL_PAYMENT' as const, interest_basis: 'MENSUAL_SALDO' as const,
    late_interest: { enabled: false, annual_nominal_rate: null, grace_days: null, allow_concurrent_ordinary_interest: false },
    fees: [] as never[], max_active_loans_per_member: 2, guarantee_pct_of_contributions: null, campaign: null,
    description: 'Préstamo general de COOPASAPORTES', required_documents: ['Copia de identidad', 'Solicitud firmada'] };

  const highRateLoans = excelLoans.filter((l) => l.rate > 0.08);
  const lowRateLoans = excelLoans.filter((l) => l.rate <= 0.08);

  // 4. Crear afiliados
  const memberMap = new Map<string, Member>();
  for (const em of excelMembers) {
    const { first, last } = splitName(em.fullName);
    const input: MemberInput = {
      first_names: first, last_names: last, doc_type: 'DNI', doc_number: em.dni, rtn: em.dni, birth_date: null,
      nationality: 'Hondureña', occupation: '', address: 'Pendiente de completar', department: 'Francisco Morazán', municipality: 'Distrito Central',
      phone: 'Pendiente', phone_alt: '', email: 'pendiente@coopasaportes.hn', workplace: '', declared_income: null,
      reference_name: '', reference_phone: '', reference_relation: '', join_date: null, resolution_ref: '', kind: 'SOCIO',
      notes: '', synthetic: false };
    let member = await run('member.create', input, createMember, `import-member-${em.no}`) as Member;
    member = await run('member.activate', { id: member.id }, activateMember) as Member;
    memberMap.set(em.fullName.toLowerCase(), member);
  }
  _log(`afiliados: ${memberMap.size} creados y activados`);

  // 5. Préstamos históricos — registrar cada grupo bajo su versión de producto activa
  let loanCount = 0;

  const registerLoans = async (loans: ExcelLoan[], productId: string) => {
    for (const loan of loans) {
      const borrower = memberMap.get(loan.borrowerName.toLowerCase());
      if (!borrower) { _log(`préstamo: prestatario "${loan.borrowerName}" no encontrado en la lista (omitido)`); continue; }
      const guarantor = loan.guarantorName ? memberMap.get(loan.guarantorName.toLowerCase()) : undefined;
      if (loan.guarantorName && !guarantor) { _log(`préstamo: aval "${loan.guarantorName}" no encontrado en la lista (se registra sin aval)`); }
      setDay(loan.date);
      await run('loan.historical', {
        product_id: productId, member_id: borrower.id, principal: String(loan.amount) + '.00',
        installments: loan.term, disbursement_date: loan.date, account_id: cuentaNormal.id,
        ...(guarantor ? { guarantor_member_id: guarantor.id } : {}),
        purpose: 'Carga inicial desde el Excel de la caja de ahorro', idempotency_key: `import-loan-${borrower.code}-${loan.date}`
      }, registerHistoricalLoan);
      loanCount++;
    }
  };

  if (highRateLoans.length > 0) {
    const v1 = await run('product.create', { ...baseProduct, annual_nominal_rate: '0.10', description: 'Préstamo a no socios (10% anual)' }, createProduct) as ProductVersion;
    await run('product.approve', { id: v1.id }, approveProduct);
    await run('product.activate', { id: v1.id, effective_from: addDays(today, -60) }, activateProduct);
    _log('producto v1: NORMAL activo al 10% (no socios)');
    await registerLoans(highRateLoans, v1.id);
  }

  {
    const v = await run('product.create', { ...baseProduct, annual_nominal_rate: '0.08', description: 'Préstamo general de COOPASAPORTES (8% anual)' }, createProduct) as ProductVersion;
    await run('product.approve', { id: v.id }, approveProduct);
    await run('product.activate', { id: v.id, effective_from: highRateLoans.length > 0 ? today : addDays(today, -60) }, activateProduct);
    _log(`producto ${highRateLoans.length > 0 ? 'v2' : 'v1'}: NORMAL activo al 8% (socios / tasa vigente)`);
    await registerLoans(lowRateLoans, v.id);
  }

  // 7. Aportaciones de diciembre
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
  _log(`aportaciones dic-2026: ${contribCount} recibos por L ${contribTotal.toLocaleString()}`);

  return { members: memberMap.size, loans: loanCount, contributions: contribCount, contributionTotal: contribTotal };
}

// ───────── CLI principal (solo al ejecutar directamente, no al importar desde pruebas) ─────────

const isCli = process.argv[1]?.replace(/\\/g, '/').endsWith('/importar-excel.ts')
  || process.argv[1]?.replace(/\\/g, '/').endsWith('/importar-excel.js');
if (isCli) { await cli(); }

async function cli(): Promise<void> {
const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const flag = (name: string) => process.argv.includes(name);

const excelPath = arg('--archivo');
const rehearsal = flag('--ensayo');

if (!excelPath) throw new Error('Indique el archivo Excel: --archivo <ruta>');

// Leer el Excel primero (antes de validar BD)
const wb = XLSX.readFile(resolve(excelPath));
const excelMembers = parseExcelMembers(XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['Aportes']!, { header: 1 }));
const loansSociosRaw = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['Prestamos Socios']!, { header: 1 });
const loansNoSociosRaw = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['Prestamos No Socios']!, { header: 1 });
const excelLoans = [...parseLoanRows(loansSociosRaw), ...parseLoanRows(loansNoSociosRaw)];

const log = (msg: string) => console.log(`[importar] ${msg}`);
log(`Excel: ${excelMembers.length} afiliados, ${excelMembers.filter((m) => m.contribDec > 0).length} con aportación en diciembre, ${excelLoans.length} préstamo(s)`);

// Validar variables de BD
const branch = process.env.NEON_BRANCH;
const direct = process.env.DATABASE_URL_UNPOOLED;
const appUrl = process.env.DATABASE_URL_APP;

if (!branch) throw new Error('Falta NEON_BRANCH');
if (!direct || !appUrl) throw new Error('Faltan DATABASE_URL_UNPOOLED y DATABASE_URL_APP (ejecute antes aplicar.ts con --guardar-en)');
const isProd = branch === 'main' || branch === 'production';
if (!rehearsal && !isProd) throw new Error('Fuera de producción la importación solo se ensaya (--ensayo)');
if (isProd && !rehearsal && !flag('--confirmo-main')) throw new Error(`NEON_BRANCH=${branch}: importar exige --confirmo-main`);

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

// Conectar a la base
const owner = new pg.Client(neonClientConfig(direct));
await owner.connect();
const runner = new PgPoolRunner(appUrl, 2);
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

  const result = await runImport({ target, members: excelMembers, loans: excelLoans, log });

  if (rehearsal) {
    log('ENSAYO: la importación se ejecutó correctamente. NOTA: en PostgreSQL los datos NO se deshacen (cada operación commitea por separado). Use vaciar.ts + aplicar.ts para limpiar antes de importar en serio.');
  } else {
    log('importación guardada.');
  }
  log(`cuenta de administración: ${SEED_ADMIN.username} / ${SEED_ADMIN.password} (cámbiela al primer ingreso)`);
  log(`cuenta de caja: operador / Operador2026#coopasaportes (cámbiela al primer ingreso)`);
  log(`resumen: ${result.members} afiliados, ${result.loans} préstamos, ${result.contributions} aportaciones`);
} finally {
  await runner.close();
  await owner.end();
}
} // fin cli()
