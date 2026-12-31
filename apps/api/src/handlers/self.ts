/**
 * Portal del socio (rol SOCIO): el usuario solo ve la cuenta del afiliado al que está vinculado.
 * Nada aquí recibe un id de afiliado desde fuera: siempre sale de `ctx.actor.member_id`.
 */
import type { ContributionObligation, Member, MonthlyContribution, SelfAlert, SelfLoanDetail, SelfLoanSummary } from '@coopasaportes/contracts';
import { coopPlan, coopStatus, deliveredOf, graceDays, isCoop, isPartial, liveDraws, pendingDeliveryOf } from '../core/coop.js';
import type { CommandCtx, HandlerOutput, ReadCtx } from '../core/executor.js';
import { paymentCalendar, summarize } from '../core/loanView.js';
import type { LoanRec } from '../core/types.js';
import { forbidden, notFound, unprocessable } from '../errors.js';
import { addDays, daysBetween } from '../util/dates.js';
import { add, sub, ZERO } from '../util/money.js';
import { getSavings } from './savings.js';

/* ───────── Expediente completo ───────── */

const EXPEDIENTE_FIELDS: { key: keyof Member; label: string }[] = [
  { key: 'phone', label: 'Teléfono' },
  { key: 'email', label: 'Correo electrónico' },
  { key: 'address', label: 'Dirección' },
  { key: 'birth_date', label: 'Fecha de nacimiento' },
];

const PLACEHOLDER = /^pendiente|^sin\s|^por\s|^n\/?a$/i;
function isBlank(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  const s = String(v).trim();
  return s === '' || s === '—' || PLACEHOLDER.test(s);
}

export function expedientePending(m: Member): string[] {
  return EXPEDIENTE_FIELDS.filter((f) => isBlank(m[f.key])).map((f) => f.label);
}

/** Campos que el socio puede actualizar desde su portal. */
const SELF_EDITABLE = new Set<keyof Member>([
  'phone', 'phone_alt', 'email', 'address', 'department', 'municipality',
  'birth_date', 'nationality', 'occupation', 'workplace', 'declared_income',
  'reference_name', 'reference_phone', 'reference_relation',
]);

export function updateSelfProfile(ctx: CommandCtx, patch: Partial<Member>): HandlerOutput<{ expediente_complete: boolean }> {
  const id = ctx.actor.member_id;
  if (!id) throw forbidden('Su usuario no está vinculado a ningún socio.');
  const cur = ctx.repo.member(id);
  const clean: Partial<Member> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (!SELF_EDITABLE.has(k as keyof Member)) continue;
    (clean as Record<string, unknown>)[k] = v;
  }
  if (Object.keys(clean).length === 0) throw unprocessable('NO_FIELDS', 'No se recibieron campos válidos para actualizar.');
  const next: Member = { ...cur, ...clean, updated_at: ctx.now, revision: cur.revision + 1 };
  ctx.repo.saveMember(next);
  const complete = expedientePending(next).length === 0;
  return {
    data: { expediente_complete: complete },
    type: 'self.profile_updated',
    audit: [{ action: 'self.profile_update', entity: 'member', entity_id: id, detail: { member_id: id, fields: Object.keys(clean) } }],
  };
}

/** Estados que el socio ve: lo que pidió, lo vigente y lo ya pagado. Rechazos y desistimientos no. */
const VISIBLE = new Set(['SOLICITADO', 'EN_REVISION', 'APROBADO', 'DESEMBOLSADO', 'CANCELADO_POR_PAGO']);
const UPCOMING_DAYS = 7;

export function selfMemberId(ctx: ReadCtx): string {
  const id = ctx.actor.member_id;
  if (!id) throw forbidden('Su usuario no está vinculado a ningún socio. Pida a la administración que lo vincule.');
  return id;
}

export function ownLoan(ctx: ReadCtx, loanId: string): LoanRec {
  const memberId = selfMemberId(ctx);
  const loan = ctx.repo.loans().find((l) => l.id === loanId);
  // Un préstamo ajeno se responde igual que uno inexistente: no se revela que existe.
  if (!loan || loan.member_id !== memberId || !VISIBLE.has(loan.status)) throw notFound('Préstamo');
  return loan;
}

/** Días de gracia que aplican a las cuotas de este préstamo. */
function loanGrace(ctx: ReadCtx, loan: LoanRec): number {
  if (isCoop(loan)) return graceDays(ctx.repo);
  const late = loan.contract?.late_interest;
  return late?.enabled ? (late.grace_days ?? 0) : 0;
}

function loanSummary(ctx: ReadCtx, loan: LoanRec): SelfLoanSummary {
  const s = summarize(loan, ctx.today, graceDays(ctx.repo));
  return {
    id: loan.id, number: loan.number, product_code: loan.product_code, status: loan.status, principal: loan.principal, installments: loan.installments,
    disbursement_date: loan.disbursement_date, closed_reason: loan.closed_reason ?? null,
    outstanding: s?.outstanding ?? null, overdue_days: s?.overdue_days ?? 0,
    arrears: s ? (s.coop?.arrears ?? s.total_due) : null, payoff: s?.coop?.payoff ?? null,
    next_due: s?.next_due ?? null, oldest_due: s?.coop?.oldest_due ?? null,
    delivery: isPartial(loan) ? { delivered: deliveredOf(loan), pending: pendingDeliveryOf(loan), draws: liveDraws(loan).map((d) => ({ date: d.date, amount: d.amount })) } : null};
}

/** Aportaciones mes a mes: movimientos del «Registro de cuenta» agrupados por mes, con la obligación del mes si existe. */
function monthly(rows: ReturnType<typeof getSavings>['rows'], obligations: ContributionObligation[]): MonthlyContribution[] {
  const byPeriod = new Map<string, MonthlyContribution>();
  const get = (period: string): MonthlyContribution => {
    let m = byPeriod.get(period);
    if (!m) { m = { period, aportes: ZERO, retiros: ZERO, dividendos: ZERO, balance: ZERO, expected: null, obligation_status: null }; byPeriod.set(period, m); }
    return m;
  };
  for (const r of rows) {
    const m = get(r.date.slice(0, 7));
    if (r.kind === 'APORTE') m.aportes = add(m.aportes, r.amount);
    else if (r.kind === 'RETIRO') m.retiros = add(m.retiros, r.amount);
    else if (r.kind === 'DIVIDENDO') m.dividendos = add(m.dividendos, r.amount);
    m.balance = r.balance;
  }
  for (const o of obligations) {
    const m = get(o.period);
    m.expected = o.expected;
    m.obligation_status = o.status;
  }
  // Meses que solo tienen obligación heredan el saldo del mes anterior.
  const list = [...byPeriod.values()].sort((a, b) => a.period.localeCompare(b.period));
  let last = ZERO;
  for (const m of list) {
    if (rows.some((r) => r.date.startsWith(m.period))) last = m.balance;
    else m.balance = last;
  }
  return list;
}

function alertsFor(ctx: ReadCtx, loans: LoanRec[], obligations: ContributionObligation[]): SelfAlert[] {
  const out: SelfAlert[] = [];
  const money = (v: string) => `L ${Number(v).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  for (const loan of loans.filter((l) => l.status === 'DESEMBOLSADO')) {
    const grace = loanGrace(ctx, loan);
    const s = loanSummary(ctx, loan);
    const cal = paymentCalendar(loan, ctx.today, grace);
    const late = cal.filter((r) => r.status === 'VENCIDA');
    if (s.overdue_days > 0 || late.length) {
      const n = late.length;
      out.push({
        level: 'danger', code: 'LOAN_OVERDUE', loan_id: loan.id,
        message: `Su préstamo ${loan.number} tiene ${n > 0 ? `${n} ${n === 1 ? 'cuota vencida' : 'cuotas vencidas'}` : 'pagos atrasados'} (${s.overdue_days} días de atraso). Monto atrasado: ${money(s.arrears ?? ZERO)}. Póngase al día para evitar más intereses.`});
      continue;
    }
    const inGrace = cal.find((r) => r.status === 'EN_GRACIA');
    if (inGrace) {
      out.push({
        level: 'warning', code: 'LOAN_GRACE', loan_id: loan.id,
        message: `La cuota ${inGrace.n} de su préstamo ${loan.number} (${money(inGrace.payment)}) venció el ${inGrace.due_date}. Tiene hasta el ${addDays(inGrace.due_date, grace)} para pagarla sin atraso.`});
      continue;
    }
    const next = cal.find((r) => r.status === 'PROXIMA');
    if (next && daysBetween(ctx.today, next.due_date) <= UPCOMING_DAYS) {
      out.push({ level: 'info', code: 'LOAN_UPCOMING', loan_id: loan.id, message: `Su próxima cuota del préstamo ${loan.number} es de ${money(next.payment)} y vence el ${next.due_date}.` });
    }
  }
  const pending = obligations.filter((o) => o.status !== 'PAGADA' && o.due_date < ctx.today);
  if (pending.length) {
    const owed = add(...pending.map((o) => sub(o.expected, o.paid)));
    out.push({ level: 'warning', code: 'CONTRIBUTION_PENDING', message: `Tiene ${pending.length} ${pending.length === 1 ? 'aportación mensual pendiente' : 'aportaciones mensuales pendientes'} por ${money(owed)} (${pending.map((o) => o.period).join(', ')}).` });
  }
  return out;
}

/** Datos del expediente del socio para que los complete desde el portal. */
export function selfProfile(ctx: ReadCtx) {
  const id = selfMemberId(ctx);
  const m = ctx.repo.member(id);
  const pending = expedientePending(m);
  return {
    expediente_complete: pending.length === 0,
    expediente_pending: pending,
    phone: m.phone ?? '', phone_alt: m.phone_alt ?? '', email: m.email ?? '',
    address: m.address ?? '', department: m.department ?? '', municipality: m.municipality ?? '',
    birth_date: m.birth_date ?? null, nationality: m.nationality ?? '',
    occupation: m.occupation ?? '', workplace: m.workplace ?? '', declared_income: m.declared_income ?? null,
    reference_name: m.reference_name ?? '', reference_phone: m.reference_phone ?? '', reference_relation: m.reference_relation ?? '',
  };
}

/** Todo lo que el socio puede consultar de su cuenta, en una sola respuesta. */
export function selfAccount(ctx: ReadCtx) {
  const id = selfMemberId(ctx);
  const m = ctx.repo.member(id);
  const savings = getSavings(ctx, id);
  const obligations = ctx.repo.allObligations().filter((o) => o.member_id === id).sort((a, b) => a.period.localeCompare(b.period));
  const loans = ctx.repo.loans().filter((l) => l.member_id === id && VISIBLE.has(l.status))
    .sort((a, b) => (b.disbursement_date ?? b.requested_at).localeCompare(a.disbursement_date ?? a.requested_at));
  const pending = expedientePending(m);
  return {
    as_of: ctx.today,
    member: { code: m.code, name: `${m.first_names} ${m.last_names}`, kind: m.kind ?? 'SOCIO', status: m.status, join_date: m.join_date },
    expediente_complete: pending.length === 0,
    expediente_pending: pending,
    savings: { balances: savings.balances, rows: savings.rows, open_period: savings.open_period, closings: savings.closings },
    monthly: monthly(savings.rows, obligations),
    loans: loans.map((l) => loanSummary(ctx, l)),
    alerts: alertsFor(ctx, loans, obligations)};
}

/** Detalle de un préstamo propio: tabla de amortización, calendario de pagos y tabla real. */
export function selfLoan(ctx: ReadCtx, loanId: string): SelfLoanDetail {
  const loan = ownLoan(ctx, loanId);
  const grace = loanGrace(ctx, loan);
  const c = loan.contract;
  const sim = c?.simulation;
  const live = loan.status === 'DESEMBOLSADO';
  const g = loan.guarantor_member_id ? ctx.repo.members().find((x) => x.id === loan.guarantor_member_id) : undefined;
  // coopasaportes: la tabla vigente, con las cuotas recalculadas tras pagos mayores o menores.
  const schedule = isCoop(loan) ? coopPlan(loan, ctx.today).rows : loan.schedule.length ? loan.schedule : sim?.rows ?? [];
  const ledger = isCoop(loan) ? (live ? coopStatus(loan, ctx.today, graceDays(ctx.repo)).ledger : loan.ledger ?? []) : [];
  return {
    ...loanSummary(ctx, loan),
    purpose: loan.purpose, rate: c?.rate ?? null, basis: c?.basis ?? null, method: c?.method ?? null, frequency: c?.frequency ?? null,
    total_interest: sim?.total_interest ?? null, total_to_pay: sim?.total_to_pay ?? null, net_disbursed: sim?.net_disbursed ?? null,
    schedule, ledger, calendar: paymentCalendar(loan, ctx.today, grace),
    paid: loan.paid, guarantor_name: g ? `${g.first_names} ${g.last_names}` : null,
    refinances: (loan.refinances ?? []).map((r) => ({ number: r.number, amount: r.amount }))};
}
