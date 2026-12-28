import { ProductCode, areasOfScope, type Permission, type CoopSettings, type PublicUser, type Role, type TreasuryAccount, type UserRecord } from '@coopasaportes/contracts';
import { effectivePermissions } from '../auth/permissions.js';
import { hashPassword, passwordPolicyError } from '../auth/password.js';
import { accrueLoanThrough } from '../core/accrual.js';
import { cmEnsureThrough } from '@coopasaportes/domain';
import { cmOf, isCoop, withLedger } from '../core/coop.js';
import type { CommandCtx, HandlerOutput, ReadCtx } from '../core/executor.js';
import { ACC, cr, dr } from '../core/ledger.js';
import type { ContributionObligation } from '@coopasaportes/contracts';
import { conflict, forbidden, notFound, unprocessable } from '../errors.js';
import { hasGeneralContribution } from './receipts.js';
import { dayInPeriod, isPeriod } from '../util/dates.js';
import { ZERO, add, gt, m2, sub } from '../util/money.js';

/* ───── Ajustes ───── */
export function updateSettings(ctx: CommandCtx, patch: Partial<CoopSettings>): HandlerOutput<CoopSettings> {
  const cur = ctx.repo.settings();
  const next: CoopSettings = { ...cur, ...patch };
  ctx.repo.ws.write('config/settings.json', next);
  const changes = Object.fromEntries(Object.keys(patch).map((k) => [k, { from: (cur as Record<string, unknown>)[k], to: (next as Record<string, unknown>)[k] }]));
  return { data: next, type: 'settings.updated', audit: [{ action: 'settings.update', entity: 'settings', entity_id: 'coop', detail: { changes } }] };
}

/* ───── Aportaciones: obligaciones mensuales ───── */
export function generateObligations(ctx: CommandCtx, a: { period: string }): HandlerOutput<{ period: string; created: number; existing: number }> {
  const { repo } = ctx;
  if (!isPeriod(a.period)) throw unprocessable('INVALID_PERIOD', 'Período inválido (YYYY-MM)', { period: 'YYYY-MM' });
  const s = repo.settings();
  if (s.contribution_amount === null) throw unprocessable('CONTRIBUTION_NOT_CONFIGURED', 'Monto de aportación ordinaria pendiente de configurar');
  const list = repo.obligations(a.period);
  const known = new Set(list.map((o) => o.member_id));
  const created: ContributionObligation[] = repo.members()
    // Quien ya hizo su aportación general de ese mes no recibe otra obligación (no se cobra doble).
    .filter((m) => m.status === 'ACTIVO' && !known.has(m.id) && !hasGeneralContribution(repo, m.id, a.period)).map((m) => ({
    id: `OBL-${a.period}-${m.code}`, member_id: m.id, period: a.period, due_date: dayInPeriod(a.period, s.contribution_day),
    expected: m2(s.contribution_amount as string), paid: ZERO, status: 'PENDIENTE'}));
  if (created.length) repo.saveObligations(a.period, [...list, ...created]);
  return {
    data: { period: a.period, created: created.length, existing: list.length }, type: 'contributions.generated',
    audit: [{ action: 'contributions.generate', entity: 'obligations', entity_id: a.period, detail: { created: created.length, existing: list.length, amount: s.contribution_amount } }]};
}

/* ───── Caja y bancos ───── */
export function createAccount(ctx: CommandCtx, a: { code: string; name: string; kind: 'CAJA' | 'BANCO'; opening_balance: string }): HandlerOutput<TreasuryAccount> {
  const code = a.code.trim().toUpperCase();
  if (ctx.repo.accounts().some((x) => x.code === code)) throw conflict('DUPLICATE_ACCOUNT', 'Ya existe una cuenta con ese código');
  const opening = m2(a.opening_balance);
  const acc: TreasuryAccount = { id: ctx.newId(), code, name: a.name, kind: a.kind, active: true, opening_balance: opening, balance: opening };
  ctx.repo.saveAccount(acc);
  ctx.entry(ctx.today, `Saldo de apertura ${code}`, [dr(ACC.treasury(code), opening), cr(ACC.APERTURA, opening)]);
  return { data: acc, type: 'account.created', audit: [{ action: 'account.create', entity: 'account', entity_id: acc.id, detail: { code, opening_balance: opening } }] };
}

/** Asiento que pasa `amount` de una cuenta de tesorería a otra (negativo: en sentido contrario). */
const moveLines = (from: string, to: string, amount: string) =>
  gt(amount, ZERO) ? [dr(ACC.treasury(to), amount), cr(ACC.treasury(from), amount)] : [dr(ACC.treasury(from), sub(ZERO, amount)), cr(ACC.treasury(to), sub(ZERO, amount))];

/** Une varias cuentas en una nueva: un asiento traslada sus saldos y las de origen quedan inactivas, con su historial intacto. */
export function mergeAccounts(ctx: CommandCtx, a: { source_ids: string[]; code: string; name: string; kind: 'CAJA' | 'BANCO' }): HandlerOutput<TreasuryAccount> {
  const { repo } = ctx;
  const ids = [...new Set(a.source_ids)];
  if (ids.length < 2) throw unprocessable('MERGE_NEEDS_TWO', 'Elija al menos dos cuentas para unificar', { source_ids: 'Mínimo dos' });
  const sources = ids.map((id) => repo.account(id));
  if (sources.some((s) => !s.active)) throw unprocessable('ACCOUNT_INACTIVE', 'Una de las cuentas elegidas ya está inactiva');
  const code = a.code.trim().toUpperCase();
  if (repo.accounts().some((x) => x.code === code)) throw conflict('DUPLICATE_ACCOUNT', 'Ya existe una cuenta con ese código');
  const total = add(...sources.map((s) => s.balance));
  const acc: TreasuryAccount = { id: ctx.newId(), code, name: a.name, kind: a.kind, active: true, opening_balance: ZERO, balance: total };
  repo.saveAccount(acc);
  for (const s of sources) repo.saveAccount({ ...s, active: false, balance: ZERO });
  ctx.entry(ctx.today, `Unificación de cuentas en ${code}: ${sources.map((s) => s.code).join(', ')}`, sources.flatMap((s) => moveLines(s.code, code, s.balance)));
  return {
    data: acc, type: 'account.merged',
    audit: [{ action: 'account.merge', entity: 'account', entity_id: acc.id, detail: { code, total, sources: sources.map((s) => ({ id: s.id, code: s.code, balance: s.balance })) } }]};
}

/** Traslado de dinero entre dos cuentas activas (por ejemplo, separar el aportaciones en su propia cuenta). */
export function transferBetweenAccounts(ctx: CommandCtx, a: { from_id: string; to_id: string; amount: string; reason: string }): HandlerOutput<{ from: TreasuryAccount; to: TreasuryAccount }> {
  const { repo } = ctx;
  if (a.from_id === a.to_id) throw unprocessable('SAME_ACCOUNT', 'Elija dos cuentas distintas', { to_id: 'Debe ser otra cuenta' });
  const from = repo.account(a.from_id);
  const to = repo.account(a.to_id);
  if (!from.active || !to.active) throw unprocessable('ACCOUNT_INACTIVE', 'La cuenta de caja/banco está inactiva');
  const amount = m2(a.amount);
  if (!gt(amount, ZERO)) throw unprocessable('INVALID_AMOUNT', 'El importe debe ser mayor que cero', { amount: 'Mayor que cero' });
  if (gt(amount, from.balance)) throw unprocessable('INSUFFICIENT_FUNDS', `${from.code} solo tiene ${from.balance}`, { amount: 'Mayor que el saldo de la cuenta' });
  const next = { from: { ...from, balance: sub(from.balance, amount) }, to: { ...to, balance: add(to.balance, amount) } };
  repo.saveAccount(next.from);
  repo.saveAccount(next.to);
  ctx.entry(ctx.today, `Traslado de ${from.code} a ${to.code}: ${a.reason}`, moveLines(from.code, to.code, amount));
  return { data: next, type: 'account.transferred', audit: [{ action: 'account.transfer', entity: 'account', entity_id: from.id, detail: { from: from.code, to: to.code, amount, reason: a.reason } }] };
}

/* ───── Devengo programado ───── */
export function accrueAll(ctx: CommandCtx, a: { date?: string | undefined }): HandlerOutput<{ date: string; loans: number; interest: string; late: string }> {
  const date = a.date ?? ctx.today;
  if (date > ctx.today) throw unprocessable('FUTURE_DATE', 'No se devenga a fecha futura');
  let interest = ZERO, late = ZERO, n = 0;
  for (const loan of ctx.repo.loans().filter((l) => l.status === 'DESEMBOLSADO')) {
    if (isCoop(loan)) {
      // coopasaportes: se registran los meses vencidos sin pago (el interés se suma al saldo).
      const before = (loan.ledger ?? []).length;
      const cm = cmEnsureThrough(cmOf(loan), date);
      const added = cm.lines.slice(before);
      if (!added.length) continue;
      const gained = add(...added.map((x) => x.interest));
      ctx.repo.saveLoan({ ...withLedger(loan, cm), revision: loan.revision + 1 });
      ctx.entry(date, `Interés capitalizado ${loan.number}`, [dr(ACC.CARTERA, gained), cr(ACC.INGRESO_INT, gained)]);
      interest = add(interest, gained); n += 1;
      continue;
    }
    const r = accrueLoanThrough(loan, date);
    if (r.loan === loan) continue;
    ctx.repo.saveLoan({ ...r.loan, revision: loan.revision + 1 });
    ctx.entry(date, `Devengo ${loan.number}`, [dr(ACC.INT_COBRAR, r.interest), cr(ACC.INGRESO_INT, r.interest), dr(ACC.MORA_COBRAR, r.late), cr(ACC.INGRESO_MORA, r.late)]);
    interest = add(interest, r.interest); late = add(late, r.late); n += 1;
  }
  return { data: { date, loans: n, interest, late }, type: 'accrual.run', audit: [{ action: 'accrual.run', entity: 'loans', entity_id: date, detail: { loans: n, interest, late } }] };
}

/* ───── Usuarios ───── */
export const toPublicUser = (u: UserRecord): PublicUser => ({
  id: u.id, username: u.username, display_name: u.display_name, role: u.role, permissions: effectivePermissions(u), member_id: u.member_id ?? null,
  ...(u.product_scope?.length ? { product_scope: u.product_scope } : {})});

/** Alcance por producto: solo para cuentas de personal; se guarda sin repetidos y en orden fijo. */
function productScope(role: Role, scope: ProductCode[] | undefined): ProductCode[] | undefined {
  if (!scope?.length) return undefined;
  if (role === 'SOCIO') throw unprocessable('SOCIO_NO_SCOPE', 'Una cuenta de socio no opera productos', { product_scope: 'No permitido' });
  return ProductCode.options.filter((p) => scope.includes(p));
}
const adminView = (u: UserRecord) => ({ ...toPublicUser(u), extra_permissions: u.extra_permissions, active: u.active, must_change_password: u.must_change_password, created_at: u.created_at });

/**
 * Un administrador solo concede permisos que él mismo posee (un técnico no se otorga capacidades financieras).
 * `self.read` no cuenta: solo deja ver la cuenta del propio socio vinculado.
 */
function assertGrantable(ctx: CommandCtx, role: Role, extra: Permission[], product_scope?: ProductCode[]): void {
  const mine = new Set<Permission>([...ctx.permissions, 'self.read']);
  // El perfil de administrador de producto también concede permisos (aprobar y entregar préstamos de su producto).
  const wanted = effectivePermissions({ role, extra_permissions: extra, ...(product_scope ? { product_scope } : {}) });
  const denied = wanted.filter((p) => !mine.has(p));
  if (denied.length) throw forbidden(`No puede conceder permisos que usted no posee: ${denied.join(', ')}`);
}

/**
 * Cuenta de socio: queda vinculada a un afiliado existente y sin permisos extra (solo consulta lo suyo).
 * Un afiliado tiene a lo sumo una cuenta de socio activa. Los demás roles no llevan vínculo.
 */
function socioLink(ctx: CommandCtx, role: Role, memberId: string | null | undefined, extra: Permission[], selfId?: string): string | null {
  if (role !== 'SOCIO') return null;
  if (!memberId) throw unprocessable('MEMBER_REQUIRED', 'Escoja a qué socio pertenece esta cuenta', { member_id: 'Escoja el socio' });
  ctx.repo.member(memberId);
  if (extra.length) throw unprocessable('SOCIO_NO_EXTRAS', 'Una cuenta de socio no puede tener permisos adicionales', { extra_permissions: 'No permitido' });
  const taken = ctx.repo.users().find((u) => u.id !== selfId && u.active && u.role === 'SOCIO' && u.member_id === memberId);
  if (taken) throw conflict('MEMBER_ALREADY_LINKED', `Ese socio ya tiene la cuenta «${taken.username}»`);
  return memberId;
}

export function listUsers(ctx: ReadCtx) {
  return ctx.repo.users().sort((a, b) => a.username.localeCompare(b.username)).map(adminView);
}

/** Valida la contraseña y la cambia por su huella: la contraseña en claro no pasa al comando ni a la bitácora. */
export async function prepareUserCreate<T extends { password: string }>(a: T): Promise<Omit<T, 'password'> & { password_hash: string }> {
  const err = passwordPolicyError(a.password);
  if (err) throw unprocessable('WEAK_PASSWORD', err, { password: err });
  const { password, ...rest } = a;
  return { ...rest, password_hash: await hashPassword(password) };
}

/** Para qué sirve la cuenta, en una frase para el correo de bienvenida. */
export function accountPurpose(role: Role, scope?: readonly ProductCode[]): string {
  const areas = areasOfScope(scope);
  switch (role) {
    case 'OPERADOR': return areas.length
      ? `Registra y administra ${areas.map((x) => x.covers).join('; ')}: socios, solicitudes, aprobación y entrega de préstamos y cobros de ${areas.length > 1 ? 'esos productos' : 'ese producto'}.`
      : 'Registra socios, solicitudes de préstamo, aportaciones y cobros de todos los productos.';
    case 'GERENTE': return 'Administra la cooperativa: aprueba préstamos, configura los productos y revisa las cuentas.';
    case 'CONSULTA': return 'Consulta socios, préstamos, cuentas y reportes, y revisa la bitácora de movimientos. No registra operaciones.';
    case 'ADMIN_TECNICO': return 'Administra los usuarios y los respaldos del sistema.';
    case 'SOCIO': return 'Consulte sus aportaciones, sus ahorros, sus préstamos y su calendario de pagos, y reporte sus pagos con el comprobante.';
  }
}

type NewUser = { username: string; display_name: string; role: Role; extra_permissions: Permission[]; password_hash: string; member_id?: string | undefined; product_scope?: ProductCode[] | undefined };

/**
 * Crea una cuenta. Con `portal`, la misma persona es además socia: se le abre también su cuenta del portal (rol SOCIO,
 * vinculada a su afiliado) en la misma operación. Son dos cuentas porque la base exige que solo el rol SOCIO tenga afiliado
 * (restricción `socio_vinculado`): la de trabajo no ve el portal y la del portal no opera nada.
 */
export function createUser(ctx: CommandCtx, a: NewUser & { portal?: { username: string; member_id: string; password_hash: string } | undefined; welcome_email?: boolean | undefined }): HandlerOutput<ReturnType<typeof adminView> & { portal?: ReturnType<typeof adminView> }> {
  if (a.portal && a.role === 'SOCIO') throw unprocessable('PORTAL_ONLY_FOR_STAFF', 'La cuenta del portal se agrega a una cuenta de trabajo', { portal_member_id: 'No permitido' });
  if (a.portal && a.portal.username.trim().toLowerCase() === a.username.trim().toLowerCase()) throw conflict('DUPLICATE_USER', 'La cuenta del portal necesita un nombre de usuario distinto del de la cuenta de trabajo');
  const make = (n: NewUser): UserRecord => {
    if (ctx.repo.userByName(n.username)) throw conflict('DUPLICATE_USER', `El nombre de usuario «${n.username.trim()}» ya existe`);
    const scope = productScope(n.role, n.product_scope);
    assertGrantable(ctx, n.role, n.extra_permissions, scope);
    const member_id = socioLink(ctx, n.role, n.member_id, n.extra_permissions);
    return {
      id: ctx.newId(), username: n.username.trim(), display_name: n.display_name, role: n.role, extra_permissions: n.extra_permissions,
      password_hash: n.password_hash, active: true, must_change_password: true, created_at: ctx.now, member_id, ...(scope ? { product_scope: scope } : {})};
  };
  const users = [make(a), ...(a.portal ? [make({ username: a.portal.username, display_name: a.display_name, role: 'SOCIO', extra_permissions: [], password_hash: a.portal.password_hash, member_id: a.portal.member_id })] : [])];
  for (const u of users) ctx.repo.saveUser(u);
  const [main, portal] = users as [UserRecord, UserRecord | undefined];
  return {
    data: { ...adminView(main), ...(portal ? { portal: adminView(portal) } : {}) }, type: 'user.created',
    audit: users.map((u) => ({
      action: 'user.create', entity: 'user', entity_id: u.id,
      detail: { username: u.username, role: u.role, extra_permissions: u.extra_permissions, ...(u.member_id ? { member_id: u.member_id } : {}), ...(u.product_scope ? { product_scope: u.product_scope } : {}), ...(a.welcome_email ? { welcome_email: true } : {}) }}))};
}

/** `product_scope: []` quita el alcance (la cuenta pasa a operar todos los productos). */
export function updateUser(ctx: CommandCtx, a: { id: string; display_name?: string | undefined; role?: Role | undefined; extra_permissions?: Permission[] | undefined; active?: boolean | undefined; password_hash?: string | undefined; member_id?: string | undefined; product_scope?: ProductCode[] | undefined }): HandlerOutput<ReturnType<typeof adminView>> {
  const cur = ctx.repo.user(a.id);
  if (!cur) throw notFound('Usuario');
  const isSelf = cur.id === ctx.actor.id;
  if (isSelf && (a.role !== undefined || a.extra_permissions !== undefined || a.product_scope !== undefined || a.active === false)) throw forbidden('No puede modificar su propio rol, permisos ni desactivarse');
  const role = a.role ?? cur.role;
  const extra = a.extra_permissions ?? cur.extra_permissions;
  const scope = productScope(role, a.product_scope ?? cur.product_scope);
  if (a.role !== undefined || a.extra_permissions !== undefined || a.product_scope !== undefined) assertGrantable(ctx, role, extra, scope);
  const active = a.active ?? cur.active;
  // Al reactivar o cambiar el vínculo se vuelve a comprobar que el socio no tenga otra cuenta activa.
  const member_id = active ? socioLink(ctx, role, a.member_id ?? cur.member_id, extra, cur.id) : (role === 'SOCIO' ? cur.member_id ?? null : null);
  const { product_scope: _old, ...base } = cur;
  const next: UserRecord = {
    ...base, role, extra_permissions: extra, display_name: a.display_name ?? cur.display_name, active, member_id, ...(scope ? { product_scope: scope } : {}),
    ...(a.password_hash ? { password_hash: a.password_hash, must_change_password: true } : {})};
  ctx.repo.saveUser(next);
  return {
    data: adminView(next), type: 'user.updated',
    audit: [{ action: a.password_hash ? 'user.password_reset' : 'user.update', entity: 'user', entity_id: cur.id, detail: { username: cur.username, role, extra_permissions: extra, active: next.active, product_scope: scope ?? [], ...(member_id ? { member_id } : {}) } }]};
}

export function setOwnPassword(ctx: CommandCtx, a: { password_hash: string }): HandlerOutput<{ changed: true }> {
  ctx.repo.saveUser({ ...ctx.actor, password_hash: a.password_hash, must_change_password: false });
  return { data: { changed: true }, type: 'user.password_changed', audit: [{ action: 'user.password_change', entity: 'user', entity_id: ctx.actor.id }] };
}
