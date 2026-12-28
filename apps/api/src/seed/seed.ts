import type { CoopSettings, Member, ProductVersion, TreasuryAccount, UserRecord } from '@coopasaportes/contracts';
import { hashPassword } from '../auth/password.js';
import { CommandExecutor, type CommandCtx, type HandlerOutput } from '../core/executor.js';
import { P } from '../core/repo.js';
import { activateProduct, approveProduct, createProduct } from '../handlers/products.js';
import { createAccount, generateObligations } from '../handlers/admin.js';
import { activateMember, changeMemberStatus, createMember } from '../handlers/members.js';
import { applyLoan, approveLoan, disburseLoan } from '../handlers/loans.js';
import { createReceipt } from '../handlers/receipts.js';
import { newId } from '../util/hash.js';
import { addDays, businessToday, monthOf } from '../util/dates.js';
import type { DataStore } from '../store/types.js';
import { demoMember, demoProducts, emptyProducts, MEMBERS } from './data.js';

export const SEED_ADMIN = { username: 'admincoopasaportes', password: 'coopasaportes2026#' } as const;
/** Comprobante ficticio (PNG de 1×1) para los cobros de demostración: todo cobro exige foto del comprobante. */
export const DEMO_PROOF = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
export interface SeedOptions { empty?: boolean; today?: Date }
export interface SeedResult { skipped: boolean; revision: string; admin: string; demoUsers: { username: string; password: string; role: string }[] }

const json = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;

/**
 * Dónde se siembra. Ajustes y usuarios entran de una vez (no hay todavía quien inicie sesión); lo demás se registra con
 * comandos de la API, como lo haría la gente, con la sesión de cada usuario cuando el almacén las exige (PostgreSQL).
 */
export interface SeedTarget {
  initialized(): Promise<boolean>;
  boot(files: Record<string, string>): Promise<void>;
  executor(): CommandExecutor;
  session(userId: string): Promise<string | undefined>;
  revision(): Promise<string>;
}

export function docSeedTarget(store: DataStore): SeedTarget {
  return {
    initialized: async () => (await store.readAll(await store.head())).files.has(P.settings),
    boot: async (files) => { await store.commit({ expectedRev: await store.head(), changes: files, message: 'seed: ajustes y usuarios' }); },
    executor: () => new CommandExecutor(store),
    session: async () => undefined,
    revision: () => store.head()};
}

/** Siembra idempotente: no toca datos existentes (el reset del directorio lo hace el CLI). */
export async function seedDatabase(where: DataStore | SeedTarget, opts: SeedOptions = {}): Promise<SeedResult> {
  const target = 'boot' in where ? where : docSeedTarget(where);
  const demoUsers: SeedResult['demoUsers'] = [];
  if (await target.initialized()) return { skipped: true, revision: await target.revision(), admin: SEED_ADMIN.username, demoUsers };

  const real = opts.today ?? new Date();
  const today = businessToday(real);
  const at = (d: string): Date => new Date(`${d}T18:00:00Z`);
  const created = at(addDays(today, -60)).toISOString();
  const demo = !opts.empty;

  const settings: CoopSettings = {
    name: 'coopasaportes (entorno de pruebas)', legal_id: null, currency: 'HNL', timezone: 'America/Tegucigalpa', max_active_members: 60,
    contribution_amount: demo ? '500.00' : null, contribution_day: 5, test_environment: true, require_dual_approval_above: null};
  const mkUser = async (username: string, display_name: string, role: UserRecord['role'], extra: UserRecord['extra_permissions'], password: string): Promise<UserRecord> => ({
    id: newId(), username, display_name, role, extra_permissions: extra, password_hash: await hashPassword(password), active: true, must_change_password: false, created_at: created});
  const admin = await mkUser(SEED_ADMIN.username, 'Cuenta de revisión (Gerencia)', 'GERENTE', ['users.manage'], SEED_ADMIN.password);
  const files: Record<string, string> = { [P.settings]: json(settings), [P.user(admin.id)]: json(admin) };
  let operatorId: string | null = null;
  if (demo) {
    for (const [u, n, r, pw] of [['operador.demo', 'Operador de demostración', 'OPERADOR', 'Operador2026#demo'], ['consulta.demo', 'Consulta de demostración', 'CONSULTA', 'Consulta2026#demo']] as const) {
      const rec = await mkUser(u, n, r, [], pw);
      files[P.user(rec.id)] = json(rec);
      if (r === 'OPERADOR') operatorId = rec.id;
      demoUsers.push({ username: u, password: pw, role: r });
    }
  }
  await target.boot(files);

  const exec = target.executor();
  const setDay = (d: string): void => { exec.clock = () => at(d); };
  const runAs = <Pl, T>(userId: string, name: string, payload: Pl, handler: (c: CommandCtx, p: Pl) => HandlerOutput<T>, key?: string) =>
    target.session(userId).then((session) => exec.run({ name, userId, permission: null, payload, handler, idempotencyKey: key, session })).then((r) => r.data);
  const run = <Pl, T>(name: string, payload: Pl, handler: (c: CommandCtx, p: Pl) => HandlerOutput<T>, key?: string) => runAs(admin.id, name, payload, handler, key);

  setDay(addDays(today, -60));
  // Una cuenta por tipo de préstamo (lo disponible para prestar) y una aparte para las aportaciones de los afiliados.
  const cuentas = [
    ['NORMAL', 'Préstamo Normal', 'BANCO', '100000.00'], ['Préstamo Rápido', 'BANCO', '30000.00'],
    ['Préstamo aportaciones', 'BANCO', '50000.00'], ['APORTACIONES', 'Aportaciones de afiliados', 'CAJA', '0.00']] as const;
  const accounts: Record<string, TreasuryAccount> = {};
  for (const [code, name, kind, opening] of cuentas) {
    accounts[code] = await run('account.create', { code, name, kind, opening_balance: demo ? opening : '0.00' }, createAccount) as TreasuryAccount;
  }
  const cuentaNormal = accounts.NORMAL as TreasuryAccount;
  const aportaciones = accounts.APORTACIONES as TreasuryAccount;

  const products: ProductVersion[] = [];
  for (const input of demo ? demoProducts(Number(today.slice(0, 4))) : emptyProducts()) {
    let p = await run('product.create', input, createProduct) as ProductVersion;
    if (demo) {
      p = await run('product.approve', { id: p.id }, approveProduct) as ProductVersion;
      p = await run('product.activate', { id: p.id, effective_from: addDays(today, -60) }, activateProduct) as ProductVersion;
    }
    products.push(p);
  }
  if (!demo) return { skipped: false, revision: await target.revision(), admin: SEED_ADMIN.username, demoUsers };

  const members: Member[] = [];
  // Toda la cartera; los dos últimos quedan pendiente de activar y suspendido para mostrar esos estados.
  for (let n = 1; n <= MEMBERS.length; n++) {
    let m = await run('member.create', demoMember(n), createMember) as Member;
    if (n !== MEMBERS.length - 1) m = await run('member.activate', { id: m.id }, activateMember) as Member;
    if (n === MEMBERS.length) m = await run('member.status', { id: m.id, status: 'SUSPENDIDO' as const, reason: 'Suspensión de demostración' }, changeMemberStatus) as Member;
    members.push(m);
  }
  const active = members.filter((m) => m.status === 'ACTIVO');

  const payContribution = async (m: Member, date: string, amount = '500.00'): Promise<void> => {
    await run('receipt.create', { member_id: m.id, business_date: date, account_id: aportaciones.id, method: 'EFECTIVO' as const, external_ref: '', lines: [{ type: 'CONTRIBUTION' as const, amount }], proof_data_url: DEMO_PROOF }, createReceipt, `seed-${m.code}-${date}`);
  };

  const seen = new Set<string>();
  const contribRound = async (day: string, payers: Member[], partialLast = false): Promise<void> => {
    setDay(day);
    const period = monthOf(day);
    if (seen.has(period)) return;
    seen.add(period);
    await run('contributions.generate', { period }, generateObligations);
    for (const [i, m] of payers.entries()) await payContribution(m, day, partialLast && i === payers.length - 1 ? '200.00' : '500.00');
  };

  await contribRound(addDays(today, -60), active);

  const normal = products.find((p) => p.product_code === 'NORMAL') as ProductVersion;
  const first = active[0] as Member;
  const disbDay = addDays(today, -45);
  setDay(disbDay);
  // Las solicitudes las registra caja y las aprueba gerencia: nadie aprueba lo que solicitó.
  const operator = operatorId as string;
  const loan1 = await runAs(operator, 'loan.request', { product_id: normal.id, member_id: first.id, principal: '10000.00', installments: 12, disbursement_date: disbDay, purpose: 'Capital de trabajo (demostración)' }, applyLoan, 'seed-loan-1-request');
  await run('loan.approve', { id: loan1.id }, approveLoan);
  const disbursed = await run('loan.disburse', { id: loan1.id, account_id: cuentaNormal.id }, disburseLoan);
  await contribRound(addDays(today, -30), active);
  setDay(addDays(today, -10));
  await run('receipt.create', { member_id: first.id, business_date: addDays(today, -10), account_id: cuentaNormal.id, method: 'TRANSFERENCIA' as const, external_ref: 'DEMO-TRX-0001', lines: [{ type: 'LOAN' as const, loan_id: disbursed.id, amount: '600.00' }], proof_data_url: DEMO_PROOF }, createReceipt, 'seed-loan-1-pay-1');

  await contribRound(today, active.slice(0, 6), true);
  setDay(today);
  const second = active[1] as Member;
  await runAs(operator, 'loan.request', { product_id: normal.id, member_id: second.id, principal: '5000.00', installments: 6, disbursement_date: today, purpose: 'Mejoras del hogar (demostración)' }, applyLoan, 'seed-loan-2-request');
  return { skipped: false, revision: await target.revision(), admin: SEED_ADMIN.username, demoUsers };
}
