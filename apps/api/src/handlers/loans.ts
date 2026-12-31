import type { HistoricalLoanInput, LoanContract, LoanDraw, ProductVersion, Simulation, SimulateInput } from '@coopasaportes/contracts';
import { cmApplyDraw, cmApplyPayment, cmBalance, cmRemoveDraw, cmSchedule, payoffQuote, simulate } from '@coopasaportes/domain';
import { accrueLoanThrough, loanDues } from '../core/accrual.js';
import { assertProductAccount, assertProductScope, inProductScope } from '../auth/scope.js';
import { cmOf, coopPayoff, coopSchedule, deliveredOf, drawRef, graceDays, isCoop, isPartial, liveDraws, monthlyRateOf, pendingDeliveryOf, rulesOf, withLedger } from '../core/coop.js';
import type { CommandCtx, HandlerOutput, ReadCtx } from '../core/executor.js';
import { ACC, cr, dr, reverseLines } from '../core/ledger.js';
import { loanView, type LoanView } from '../core/loanView.js';
import type { Repo } from '../core/repo.js';
import type { LoanRec } from '../core/types.js';
import { conflict, forbidden, notFound, unprocessable } from '../errors.js';
import { requestBehind } from './loanRequests.js';
import { ZERO, add, gte, gt, m2, mul, sub } from '../util/money.js';

type SimInput = Pick<SimulateInput, 'principal' | 'installments' | 'disbursement_date' | 'first_due_date' | 'rate_override'>;

export function runSimulation(product: ProductVersion, i: SimInput): Simulation {
  const firstDue = i.first_due_date ?? (product.repayment_frequency === 'SINGLE' ? product.campaign?.final_due_date : undefined);
  return simulate(product, {
    principal: i.principal, disbursementDate: i.disbursement_date,
    ...(i.installments !== undefined ? { installments: i.installments } : {}),
    ...(firstDue ? { firstDueDate: firstDue } : {}),
    ...(i.rate_override !== undefined ? { rateOverride: i.rate_override } : {})});
}

export function simulateLoan(ctx: ReadCtx, i: SimInput & { product_id: string }): Simulation {
  const product = ctx.repo.product(i.product_id);
  const canPreview = ctx.permissions.includes('products.write');
  if (product.status !== 'ACTIVE' && !canPreview) throw conflict('PRODUCT_NOT_ACTIVE', 'El producto no está activo');
  if (i.rate_override !== undefined && !canPreview) throw forbidden('Solo quien configura productos puede simular con otra tasa');
  return runSimulation(product, i);
}

/** Garantía libre = aportaciones confirmadas - garantías reservadas por otros préstamos vigentes. */
function freeGuarantee(repo: Repo, memberId: string, excludeLoanId?: string): string {
  const reserved = add(...repo.loans()
    .filter((l) => l.member_id === memberId && l.id !== excludeLoanId && (l.status === 'APROBADO' || l.status === 'DESEMBOLSADO'))
    .map((l) => l.guarantee_reserved));
  return sub(repo.contributionBalance(memberId), reserved);
}

export function requiredGuarantee(product: ProductVersion, principal: string): string {
  return product.guarantee_pct_of_contributions ? mul(principal, product.guarantee_pct_of_contributions) : ZERO;
}

/**
 * Reglas de la asamblea (acta No. 5): quien no es socio puede pedir hasta el máximo para no socios, con un socio aval
 * activo, y el préstamo no puede pasar del porcentaje del ahorro del aval. Desde cierto monto, solo socios.
 */
function assertCoopRules(ctx: CommandCtx, a: { memberId: string; principal: string; guarantorId?: string | null | undefined; newCash: string }): void {
  const { repo } = ctx;
  const settings = repo.settings();
  if (!settings.coop_rules) return;
  const r = rulesOf(repo);
  const member = repo.member(a.memberId);
  if (member.kind === 'CLIENTE') {
    if (gte(a.principal, r.member_only_from)) {
      throw unprocessable('MEMBERS_ONLY_AMOUNT', `Los préstamos desde ${r.member_only_from} son solo para socios`, { principal: `Solo socios desde ${r.member_only_from}` });
    }
    if (gt(a.newCash, r.non_member_max_principal)) {
      throw unprocessable('NON_MEMBER_LIMIT', `Quien no es socio puede recibir hasta ${r.non_member_max_principal}`, { principal: `Máximo ${r.non_member_max_principal} para no socios` });
    }
    if (!a.guarantorId) throw unprocessable('GUARANTOR_REQUIRED', 'Quien no es socio necesita un socio aval que firme', { guarantor_member_id: 'Escoja el socio aval' });
    const g = repo.member(a.guarantorId);
    if (g.kind === 'CLIENTE' || g.status !== 'ACTIVO') throw unprocessable('GUARANTOR_NOT_MEMBER', 'El aval debe ser un socio activo', { guarantor_member_id: 'Debe ser socio activo' });
    const limit = mul(repo.contributionBalance(g.id), r.guarantor_savings_pct);
    if (gt(a.newCash, limit)) {
      throw unprocessable('GUARANTOR_SAVINGS', `El préstamo no puede pasar del ${Number(r.guarantor_savings_pct) * 100} % de los ahorros del aval (${limit})`, { principal: `Máximo ${limit} según los ahorros del aval` });
    }
  }
}

/** Revalida elegibilidad (solicitud, aprobación y desembolso). */
export function assertEligible(ctx: CommandCtx, a: { memberId: string; product: ProductVersion; principal: string; loanId?: string; stage: 'apply' | 'approve' | 'disburse' }): string {
  const { repo } = ctx;
  const member = repo.member(a.memberId);
  if (member.status !== 'ACTIVO') throw unprocessable('MEMBER_NOT_ACTIVE', `El afiliado no está activo (${member.status})`);
  const max = a.product.max_active_loans_per_member;
  if (max !== null && a.stage !== 'disburse') {
    const statuses = a.stage === 'apply' ? ['SOLICITADO', 'EN_REVISION', 'APROBADO', 'DESEMBOLSADO'] : ['APROBADO', 'DESEMBOLSADO'];
    const others = repo.loans().filter((l) => l.member_id === a.memberId && l.product_code === a.product.product_code && l.id !== a.loanId && statuses.includes(l.status));
    if (others.length >= max) throw unprocessable('MAX_LOANS_REACHED', `El afiliado ya tiene ${others.length} préstamo(s) vigentes de este producto (máximo ${max})`);
  }
  const need = requiredGuarantee(a.product, a.principal);
  if (gt(need, ZERO)) {
    const free = freeGuarantee(repo, a.memberId, a.stage === 'apply' ? undefined : a.loanId);
    if (!gte(free, need)) {
      throw unprocessable('INSUFFICIENT_GUARANTEE', `Aportaciones libres insuficientes como garantía: requiere ${need}, disponibles ${free}`, { principal: `Garantía requerida ${need}; libre ${free}` });
    }
  }
  return need;
}

export interface ApplyInput extends SimInput { product_id: string; member_id: string; purpose: string; guarantor_member_id?: string | undefined; refinance_loan_ids?: string[] | undefined; loan_request_id?: string | undefined }

/** Préstamos vigentes que se cancelan con el nuevo: deben ser del mismo deudor y método coopasaportes. */
function refinanceTargets(ctx: CommandCtx | ReadCtx, memberId: string, ids: string[] | undefined): LoanRec[] {
  return (ids ?? []).map((id) => {
    const old = ctx.repo.loan(id);
    if (old.member_id !== memberId) throw unprocessable('REFINANCE_OTHER_MEMBER', `El préstamo ${old.number} es de otra persona`);
    if (old.status !== 'DESEMBOLSADO' || !isCoop(old)) throw unprocessable('REFINANCE_NOT_ALLOWED', `El préstamo ${old.number} no está vigente o no se puede refinanciar`);
    return old;
  });
}

export function applyLoan(ctx: CommandCtx, i: ApplyInput): HandlerOutput<LoanRec> {
  const { repo } = ctx;
  if (i.rate_override !== undefined) throw unprocessable('RATE_OVERRIDE_NOT_ALLOWED', 'No se admite sobrescribir la tasa en una solicitud', { rate_override: 'No permitido' });
  const product = repo.product(i.product_id);
  assertProductScope(ctx.actor, product.product_code, 'registrar solicitudes');
  if (product.status !== 'ACTIVE') throw conflict('PRODUCT_NOT_ACTIVE', 'El producto no está activo');
  const c = product.campaign;
  if (c && (ctx.today < c.applications_open || ctx.today > c.applications_close)) {
    throw unprocessable('CAMPAIGN_CLOSED', `Campaña ${c.year} fuera de ventana de solicitud (${c.applications_open} a ${c.applications_close})`);
  }
  // Petición del portal: el socio queda como solicitante (lo que se registra no pasa de lo que pidió).
  const portal = i.loan_request_id ? requestBehind(ctx, i.loan_request_id, { member_id: i.member_id, product_code: product.product_code, principal: i.principal }) : null;
  assertEligible(ctx, { memberId: i.member_id, product, principal: i.principal, stage: 'apply' });
  const targets = refinanceTargets(ctx, i.member_id, i.refinance_loan_ids);
  const payoffTotal = add(...targets.map((t) => coopPayoff(t, i.disbursement_date, graceDays(repo)).total));
  if (gt(payoffTotal, i.principal)) throw unprocessable('REFINANCE_EXCEEDS', `El monto (${i.principal}) no alcanza para cancelar los préstamos anteriores (${payoffTotal})`, { principal: `Al menos ${payoffTotal}` });
  assertCoopRules(ctx, { memberId: i.member_id, principal: i.principal, guarantorId: i.guarantor_member_id, newCash: sub(i.principal, payoffTotal) });
  const sim = runSimulation(product, i);
  const id = ctx.newId();
  const number = `PR-${ctx.today.slice(0, 4)}-${String(repo.nextCounter('loan')).padStart(4, '0')}`;
  const loan: LoanRec = {
    id, number, member_id: i.member_id, product_id: product.id, product_code: product.product_code, status: 'SOLICITADO',
    principal: sim.principal, installments: sim.installments, purpose: i.purpose, requested_at: ctx.now,
    approved_by: null, approved_at: null, disbursed_at: null, disbursement_date: null, disbursement_account_id: null,
    contract: null, schedule: sim.rows, paid: { capital: ZERO, interest: ZERO, fees: ZERO, late: ZERO }, guarantee_reserved: ZERO,
    exceptions: [], revision: 1,
    accrual: { through: null, interest_accrued: ZERO, late_accrued: ZERO }, approvals: [], requested_by: portal?.requested_by ?? ctx.actor.id, closed_at: null, decision_reason: null,
    request: { disbursement_date: i.disbursement_date, first_due_date: i.first_due_date ?? null },
    origin: 'SISTEMA', guarantor_member_id: i.guarantor_member_id ?? null,
    refinances: targets.map((t) => ({ loan_id: t.id, number: t.number, amount: coopPayoff(t, i.disbursement_date, graceDays(repo)).total }))};
  repo.saveLoan(loan);
  const detail = { member_id: i.member_id, number, principal: sim.principal, product: product.product_code, version: product.version };
  if (!portal) return { data: loan, type: 'loan.requested', audit: [{ action: 'loan.request', entity: 'loan', entity_id: id, detail }] };
  repo.saveLoanRequest({ ...portal, decision: { status: 'REGISTRADA', reason: '', loan_id: id, by: ctx.actor.id, at: ctx.now } });
  return {
    data: loan, type: 'loan.requested',
    audit: [
      { action: 'loan.request', entity: 'loan', entity_id: id, detail: { ...detail, loan_request_id: portal.id, requested_by: portal.requested_by, registered_by: ctx.actor.id } },
      { action: 'loan_request.register', entity: 'loan_request', entity_id: portal.id, detail: { member_id: i.member_id, loan_id: id, number, requested: portal.amount, principal: sim.principal } }]};
}

function assertDecidable(loan: LoanRec): void {
  if (loan.status !== 'SOLICITADO' && loan.status !== 'EN_REVISION') throw conflict('INVALID_TRANSITION', `La solicitud está ${loan.status}`);
}

export function approveLoan(ctx: CommandCtx, a: { id: string }): HandlerOutput<LoanRec> {
  const { repo } = ctx;
  const loan = repo.loan(a.id);
  assertProductScope(ctx.actor, loan.product_code, 'aprobar créditos');
  assertDecidable(loan);
  const product = repo.product(loan.product_id);
  if (product.status !== 'ACTIVE') throw conflict('PRODUCT_NOT_ACTIVE', 'La versión del producto ya no está activa; genere una nueva solicitud');
  // Separación de funciones: nadie aprueba lo que él mismo solicitó (la base lo impide también: no_autoaprobacion).
  if (loan.origin !== 'IMPORTADO' && loan.requested_by === ctx.actor.id) throw forbidden('Quien solicitó el crédito no puede aprobarlo: debe hacerlo otra persona');
  if (loan.approvals.includes(ctx.actor.id)) throw conflict('DUAL_APPROVAL_SAME_PERSON', 'La segunda aprobación debe ser de otra persona');
  const guarantee = assertEligible(ctx, { memberId: loan.member_id, product, principal: loan.principal, loanId: loan.id, stage: 'approve' });
  const threshold = repo.settings().require_dual_approval_above;
  const approvals = [...loan.approvals, ctx.actor.id];
  const needsSecond = threshold !== null && gt(loan.principal, threshold) && approvals.length < 2;
  if (needsSecond) {
    const pending: LoanRec = { ...loan, status: 'EN_REVISION', approvals, revision: loan.revision + 1 };
    repo.saveLoan(pending);
    return { data: pending, type: 'loan.first_approval', audit: [{ action: 'loan.approve.first', entity: 'loan', entity_id: loan.id, detail: { member_id: loan.member_id, number: loan.number } }] };
  }
  const sim = runSimulation(product, { principal: loan.principal, installments: loan.installments, disbursement_date: loan.request.disbursement_date, ...(loan.request.first_due_date ? { first_due_date: loan.request.first_due_date } : {}) });
  const contract: LoanContract = {
    product_id: product.id, product_code: product.product_code, product_version: product.version, rate: sim.annual_nominal_rate,
    basis: sim.basis, method: sim.method, frequency: sim.frequency, late_interest: structuredClone(product.late_interest),
    fees: structuredClone(product.fees), simulation: sim};
  const next: LoanRec = {
    ...loan, status: 'APROBADO', approvals, approved_by: ctx.actor.id, approved_at: ctx.now, contract, schedule: sim.rows,
    installments: sim.installments, guarantee_reserved: guarantee, revision: loan.revision + 1};
  repo.saveLoan(next);
  return { data: next, type: 'loan.approved', audit: [{ action: 'loan.approve', entity: 'loan', entity_id: loan.id, detail: { member_id: loan.member_id, number: loan.number, principal: loan.principal, rate: contract.rate, product_version: product.version, schedule_hash: sim.schedule_hash, guarantee_reserved: guarantee } }] };
}

export function rejectLoan(ctx: CommandCtx, a: { id: string; reason: string }): HandlerOutput<LoanRec> {
  const loan = ctx.repo.loan(a.id);
  assertProductScope(ctx.actor, loan.product_code, 'rechazar créditos');
  if (!(['SOLICITADO', 'EN_REVISION', 'APROBADO'] as string[]).includes(loan.status)) throw conflict('INVALID_TRANSITION', `No se puede rechazar una solicitud ${loan.status}`);
  const next: LoanRec = { ...loan, status: 'RECHAZADO', guarantee_reserved: ZERO, decision_reason: a.reason, revision: loan.revision + 1 };
  ctx.repo.saveLoan(next);
  return { data: next, type: 'loan.rejected', audit: [{ action: 'loan.reject', entity: 'loan', entity_id: loan.id, detail: { member_id: loan.member_id, number: loan.number, reason: a.reason } }] };
}

/**
 * Entrega el dinero de un préstamo aprobado. Con `amount` menor que lo aprobado (solo método coopasaportes) se entrega una parte
 * y el resto después (drawLoan), por falta de capital (decisión del 4-dic-2026): el plazo queda fijo desde hoy y todo se
 * calcula sobre lo entregado (el pagaré, sobre esta primera parte; la cuota se recalcula con cada entrega).
 */
export function disburseLoan(ctx: CommandCtx, a: { id: string; account_id: string; amount?: string | undefined }): HandlerOutput<LoanRec> {
  const { repo } = ctx;
  const loan = repo.loan(a.id);
  assertProductScope(ctx.actor, loan.product_code, 'desembolsar créditos');
  if (loan.status !== 'APROBADO' || !loan.contract) throw conflict('INVALID_TRANSITION', `Solo un préstamo APROBADO se desembolsa (estado ${loan.status})`);
  if (loan.disbursed_at) throw conflict('ALREADY_DISBURSED', 'El préstamo ya fue desembolsado');
  const sim = loan.contract.simulation;
  if (sim.disbursement_date !== ctx.today) {
    throw unprocessable('DISBURSEMENT_DATE_MISMATCH', `La fecha aprobada del desembolso (${sim.disbursement_date}) no coincide con la fecha de negocio (${ctx.today}); genere una nueva simulación`);
  }
  const member = repo.member(loan.member_id);
  if (member.status !== 'ACTIVO') throw unprocessable('MEMBER_NOT_ACTIVE', `El afiliado no está activo (${member.status})`);
  if (!gte(repo.contributionBalance(member.id), add(...repo.loans().filter((l) => l.member_id === member.id && (l.status === 'APROBADO' || l.status === 'DESEMBOLSADO')).map((l) => l.guarantee_reserved)))) {
    throw unprocessable('INSUFFICIENT_GUARANTEE', 'La garantía comprometida supera las aportaciones confirmadas');
  }
  const account = repo.account(a.account_id);
  assertProductAccount(ctx.actor, repo.settings(), [loan.product_code], account.id, 'desembolsar este préstamo');
  if (!account.active) throw unprocessable('ACCOUNT_INACTIVE', 'La cuenta de caja/banco está inactiva');
  const fees = add(...sim.fees_at_disbursement.map((f) => f.amount));
  if (add(sim.net_disbursed, fees) !== m2(loan.principal)) throw new Error(`Inconsistencia en desembolso ${loan.number}: neto + gastos != principal`);
  // Entrega por partes: solo método coopasaportes (sin gastos descontados), con más de un mes de plazo y por menos de lo aprobado.
  const partial = a.amount !== undefined && m2(a.amount) !== m2(loan.principal);
  if (partial) {
    if (!isCoop(loan) || gt(fees, ZERO)) throw unprocessable('PARTIAL_NOT_ALLOWED', 'Solo los préstamos con el método coopasaportes se entregan por partes', { amount: 'Entregue el monto completo' });
    if (gt(a.amount!, loan.principal)) throw unprocessable('AMOUNT_EXCEEDS_APPROVED', `No se puede entregar más de lo aprobado (${loan.principal})`, { amount: `Máximo ${loan.principal}` });
    if (loan.installments < 2) throw unprocessable('PARTIAL_NEEDS_TERM', 'Un préstamo de un solo pago no se entrega por partes', { amount: 'Entregue el monto completo' });
  }
  const first = partial ? m2(a.amount!) : m2(loan.principal);
  const schedule = partial ? cmSchedule({ principal: first, monthlyRate: monthlyRateOf(loan), installments: loan.installments, firstDueDate: sim.first_due_date }) : sim.rows;

  // Refinanciamiento: el préstamo nuevo cancela los anteriores (saldo + interés completo del mes en curso).
  const grace = graceDays(repo);
  const refinanced: { loan_id: string; number: string; amount: string }[] = [];
  let refiInterest = ZERO;
  for (const t of refinanceTargets(ctx, loan.member_id, (loan.refinances ?? []).map((r) => r.loan_id))) {
    const q = coopPayoff(t, ctx.today, grace);
    const r = cmApplyPayment(cmOf(t), { date: ctx.today, amount: q.total, ref: `REFI:${loan.number}`, graceDays: grace, schedule: coopSchedule(t) });
    refiInterest = add(refiInterest, r.newInterest);
    const closedLoan = withLedger(t, r.loan);
    repo.saveLoan({
      ...closedLoan, status: 'CANCELADO_POR_PAGO', closed_at: ctx.now, closed_reason: `Liquidado con refinanciamiento (${loan.number})`,
      refinanced_by: loan.id, paid: { ...t.paid, capital: add(t.paid.capital, r.capital), interest: add(t.paid.interest, r.interest) }, revision: t.revision + 1} as LoanRec);
    refinanced.push({ loan_id: t.id, number: t.number, amount: q.total });
  }
  const payoffTotal = add(...refinanced.map((r) => r.amount));
  const given = partial ? first : sim.net_disbursed;
  if (gt(payoffTotal, given)) throw unprocessable('REFINANCE_EXCEEDS', `${partial ? 'Lo que se entrega' : 'El préstamo'} no alcanza para cancelar los anteriores (${payoffTotal})`, partial ? { amount: `Al menos ${payoffTotal}` } : undefined);
  const net = sub(given, payoffTotal);
  if (!gte(account.balance, net)) throw unprocessable('INSUFFICIENT_FUNDS', `Fondos insuficientes en ${account.name}: disponible ${account.balance}, requerido ${net}`, partial ? { amount: `Disponible ${account.balance}` } : undefined);

  if (gt(refiInterest, ZERO)) ctx.entry(ctx.today, `Interés del período al refinanciar (${loan.number})`, [dr(ACC.CARTERA, refiInterest), cr(ACC.INGRESO_INT, refiInterest)]);
  // Interés que deja de causarse (con la regla del mes en curso ya no ocurre: solo si quedaran filas guardadas después del pago).
  if (gt(ZERO, refiInterest)) { const back = sub(ZERO, refiInterest); ctx.entry(ctx.today, `Interés recalculado al refinanciar (${loan.number})`, [dr(ACC.INGRESO_INT, back), cr(ACC.CARTERA, back)]); }
  const entry = ctx.entry(ctx.today, `Desembolso ${loan.number}${partial ? ' (primera entrega)' : ''}`, [
    dr(ACC.CARTERA, first, loan.number),
    cr(ACC.CARTERA, payoffTotal, `Cancela ${refinanced.map((r) => r.number).join(', ')}`),
    cr(ACC.treasury(account.code), net, loan.number),
    cr(ACC.INGRESO_GASTOS, fees, `Gastos administrativos ${loan.number}`)]);
  repo.saveAccount({ ...account, balance: sub(account.balance, net) });
  const draws: LoanDraw[] | null = partial ? [{ id: ctx.newId(), seq: 1, date: ctx.today, amount: first, account_id: account.id, period: 0, entry_id: entry!.id, by: ctx.actor.id, at: ctx.now }] : null;
  const next: LoanRec = {
    ...loan, status: 'DESEMBOLSADO', disbursed_at: ctx.now, disbursement_date: ctx.today, disbursement_account_id: account.id,
    schedule, accrual: { through: ctx.today, interest_accrued: ZERO, late_accrued: ZERO }, revision: loan.revision + 1,
    ...(isCoop(loan) ? { ledger: [], refinances: refinanced } : {}), ...(draws ? { draws } : {})};
  repo.saveLoan(next);
  const delivery = partial ? { delivered: first, pending: sub(loan.principal, first) } : {};
  return { data: next, type: 'loan.disbursed', audit: [{ action: 'loan.disburse', entity: 'loan', entity_id: loan.id, detail: { member_id: loan.member_id, number: loan.number, principal: loan.principal, ...delivery, fees, net, refinanced, account: account.code } }] };
}

/** Préstamo entregado por partes, vigente, que la cuenta opera (para entregar, anular o cerrar lo pendiente). */
function partialLoan(ctx: CommandCtx, id: string, action: string): LoanRec {
  const loan = ctx.repo.loan(id);
  assertProductScope(ctx.actor, loan.product_code, action);
  if (loan.status !== 'DESEMBOLSADO') throw conflict('LOAN_NOT_ACTIVE', `${loan.number} está ${loan.status}: solo un préstamo vigente`);
  if (!isPartial(loan) || !isCoop(loan)) throw unprocessable('NOT_PARTIAL', `${loan.number} se entregó completo`);
  return loan;
}

/**
 * Otra entrega de un préstamo entregado por partes (cuando hay dinero). Sale de la cuenta indicada en la fecha de negocio y
 * suma al saldo desde hoy: este mes paga su interés por días y desde el siguiente el mes completo; la cuota de los meses que
 * faltan se recalcula sin mover la fecha final. No pasa de lo aprobado ni de lo que hay en la cuenta.
 */
export function drawLoan(ctx: CommandCtx, a: { id: string; account_id: string; amount: string }): HandlerOutput<LoanRec> {
  const { repo } = ctx;
  const loan = partialLoan(ctx, a.id, 'entregar créditos');
  if (loan.draws_closed) throw conflict('DRAWS_CLOSED', `Ya no se entrega lo que faltaba de ${loan.number}: ${loan.draws_closed.reason}`);
  const amount = m2(a.amount);
  const pending = pendingDeliveryOf(loan);
  if (!gt(pending, ZERO)) throw conflict('NOTHING_PENDING', `Ya se entregó todo lo aprobado de ${loan.number}`);
  if (gt(amount, pending)) throw unprocessable('AMOUNT_EXCEEDS_PENDING', `Solo falta entregar ${pending} de ${loan.number}`, { amount: `Máximo ${pending}` });
  const member = repo.member(loan.member_id);
  if (member.status !== 'ACTIVO') throw unprocessable('MEMBER_NOT_ACTIVE', `El afiliado no está activo (${member.status})`);
  const account = repo.account(a.account_id);
  assertProductAccount(ctx.actor, repo.settings(), [loan.product_code], account.id, 'entregar este préstamo');
  if (!account.active) throw unprocessable('ACCOUNT_INACTIVE', 'La cuenta de caja/banco está inactiva');
  if (!gte(account.balance, amount)) throw unprocessable('INSUFFICIENT_FUNDS', `Fondos insuficientes en ${account.name}: disponible ${account.balance}, requerido ${amount}`, { amount: `Disponible ${account.balance}` });

  const seq = (loan.draws ?? []).reduce((m, d) => Math.max(m, d.seq), 0) + 1;
  const r = cmApplyDraw(cmOf(loan), { date: ctx.today, amount, ref: drawRef({ seq }) });
  // Interés que entra a la tabla real: los meses hasta la entrega y los días de lo entregado (se suma a la cartera).
  if (gt(r.newInterest, ZERO)) ctx.entry(ctx.today, `Interés del período al entregar (${loan.number})`, [dr(ACC.CARTERA, r.newInterest, loan.number), cr(ACC.INGRESO_INT, r.newInterest, loan.number)]);
  if (gt(ZERO, r.newInterest)) { const back = sub(ZERO, r.newInterest); ctx.entry(ctx.today, `Interés recalculado al entregar (${loan.number})`, [dr(ACC.INGRESO_INT, back, loan.number), cr(ACC.CARTERA, back, loan.number)]); }
  const entry = ctx.entry(ctx.today, `Entrega ${seq} ${loan.number}`, [dr(ACC.CARTERA, amount, loan.number), cr(ACC.treasury(account.code), amount, loan.number)]);
  repo.saveAccount({ ...account, balance: sub(account.balance, amount) });
  const draw: LoanDraw = { id: ctx.newId(), seq, date: ctx.today, amount, account_id: account.id, period: r.period, entry_id: entry!.id, by: ctx.actor.id, at: ctx.now, interest: r.interest };
  const next: LoanRec = { ...withLedger(loan, r.loan), draws: [...(loan.draws ?? []), draw], revision: loan.revision + 1 };
  repo.saveLoan(next);
  return {
    data: next, type: 'loan.drawn',
    audit: [{ action: 'loan.draw', entity: 'loan', entity_id: loan.id, detail: { member_id: loan.member_id, number: loan.number, seq, amount, period: r.period, days: r.days, interest: r.interest, delivered: deliveredOf(next), pending: pendingDeliveryOf(next), account: account.code } }]};
}

/**
 * Anula la última entrega posterior (solo gerencia, con motivo), p. ej. registrada por error: su asiento se revierte con el
 * espejo, el dinero vuelve a la cuenta, el interés que causó deja de ser ingreso y la tabla real se recalcula sin ella.
 * Solo si no hay pagos desde ese día. La primera entrega es el desembolso: no se anula desde aquí.
 */
export function reverseDraw(ctx: CommandCtx, a: { id: string; reason: string }): HandlerOutput<LoanRec> {
  const { repo } = ctx;
  if (ctx.actor.role !== 'GERENTE') throw forbidden('Solo gerencia anula una entrega');
  const loan = partialLoan(ctx, a.id, 'anular entregas');
  const live = liveDraws(loan);
  const last = live[live.length - 1];
  if (!last || last.seq === 1) throw conflict('NO_DRAW_TO_REVERSE', `${loan.number} no tiene entregas posteriores que anular (la primera es el desembolso)`);
  const r = cmRemoveDraw(cmOf(loan), drawRef(last));
  const original = repo.journalEntries().find((e) => e.id === last.entry_id);
  if (!original) throw conflict('ENTRY_NOT_FOUND', `No se encontró el asiento de la entrega ${last.seq} de ${loan.number}`);
  const account = repo.account(last.account_id);
  const rev = ctx.entry(ctx.today, `Anulación de la entrega ${last.seq} ${loan.number}: ${a.reason}`, reverseLines(original.lines), { id: original.id, reason: a.reason });
  if (gt(ZERO, r.newInterest)) { const back = sub(ZERO, r.newInterest); ctx.entry(ctx.today, `Anulación de la entrega ${last.seq} ${loan.number}: interés que deja de causarse`, [dr(ACC.INGRESO_INT, back, loan.number), cr(ACC.CARTERA, back, loan.number)]); }
  if (gt(r.newInterest, ZERO)) ctx.entry(ctx.today, `Anulación de la entrega ${last.seq} ${loan.number}: interés recalculado`, [dr(ACC.CARTERA, r.newInterest, loan.number), cr(ACC.INGRESO_INT, r.newInterest, loan.number)]);
  repo.saveAccount({ ...account, balance: add(account.balance, last.amount) });
  const draws = (loan.draws ?? []).map((d) => (d.seq === last.seq ? { ...d, reversal: { reason: a.reason, by: ctx.actor.id, at: ctx.now, entry_id: rev!.id } } : d));
  const next: LoanRec = { ...withLedger(loan, r.loan), draws, revision: loan.revision + 1 };
  repo.saveLoan(next);
  return {
    data: next, type: 'loan.draw_reversed',
    audit: [{ action: 'loan.draw_reverse', entity: 'loan', entity_id: loan.id, detail: { member_id: loan.member_id, number: loan.number, seq: last.seq, amount: last.amount, reason: a.reason, interest_reversed: sub(ZERO, r.newInterest), account: account.code } }]};
}

/**
 * Deja de entregar lo que falta (con motivo): el préstamo queda por lo entregado, sale de los compromisos y la garantía
 * reservada baja a la de lo entregado. No se puede deshacer.
 */
export function closeDraws(ctx: CommandCtx, a: { id: string; reason: string }): HandlerOutput<LoanRec> {
  const { repo } = ctx;
  const loan = partialLoan(ctx, a.id, 'cerrar entregas');
  if (loan.draws_closed) throw conflict('DRAWS_CLOSED', `Ya no se entregaba lo que faltaba de ${loan.number}`);
  const pending = pendingDeliveryOf(loan);
  if (!gt(pending, ZERO)) throw conflict('NOTHING_PENDING', `Ya se entregó todo lo aprobado de ${loan.number}`);
  const delivered = deliveredOf(loan);
  const guarantee = requiredGuarantee(repo.product(loan.product_id), delivered);
  const next: LoanRec = {
    ...loan, draws_closed: { reason: a.reason, by: ctx.actor.id, at: ctx.now },
    guarantee_reserved: gt(loan.guarantee_reserved, guarantee) ? guarantee : loan.guarantee_reserved, revision: loan.revision + 1};
  repo.saveLoan(next);
  return {
    data: next, type: 'loan.draws_closed',
    audit: [{ action: 'loan.draws_close', entity: 'loan', entity_id: loan.id, detail: { member_id: loan.member_id, number: loan.number, approved: loan.principal, delivered, not_delivered: pending, reason: a.reason } }]};
}

/**
 * Carga histórica de un préstamo ya entregado (solo gerencia): queda DESEMBOLSADO en su fecha real, con el pagaré que
 * calcula el sistema y el asiento de ese día; el dinero sale de la cuenta indicada. Solo método coopasaportes (tabla real),
 * sin refinanciamiento. Los pagos se registran después con recibos de su fecha. Queda marcado como IMPORTADO y la
 * bitácora guarda quién lo cargó y cuándo.
 */
export function registerHistoricalLoan(ctx: CommandCtx, i: Omit<HistoricalLoanInput, 'idempotency_key'>): HandlerOutput<LoanRec> {
  const { repo } = ctx;
  if (ctx.actor.role !== 'GERENTE') throw forbidden('Solo gerencia carga préstamos históricos');
  if (i.disbursement_date > ctx.today) throw unprocessable('FUTURE_DATE', 'La fecha del desembolso no puede ser futura', { disbursement_date: 'Fecha futura' });
  const product = repo.product(i.product_id);
  assertProductScope(ctx.actor, product.product_code, 'cargar préstamos');
  if (product.status !== 'ACTIVE') throw conflict('PRODUCT_NOT_ACTIVE', 'El producto no está activo');
  if (product.interest_basis !== 'MENSUAL_SALDO') throw unprocessable('HISTORICAL_COOP_ONLY', 'La carga histórica es solo para préstamos con el método coopasaportes (interés mensual sobre saldo)');
  const member = repo.member(i.member_id);
  if (member.status !== 'ACTIVO') throw unprocessable('MEMBER_NOT_ACTIVE', `El afiliado no está activo (${member.status})`);
  let guarantor: { id: string } | null = null;
  if (i.guarantor_member_id) {
    const g = repo.member(i.guarantor_member_id);
    if (g.status !== 'ACTIVO') throw unprocessable('GUARANTOR_NOT_ACTIVE', `El aval no está activo (${g.status})`);
    if (g.id === member.id) throw unprocessable('SELF_GUARANTEE', 'El aval no puede ser el mismo prestatario');
    guarantor = g;
  }
  const account = repo.account(i.account_id);
  if (!account.active) throw unprocessable('ACCOUNT_INACTIVE', 'La cuenta de caja/banco está inactiva');
  const same = repo.loans().find((l) => l.status !== 'ANULADO' && l.member_id === member.id && l.product_code === product.product_code && l.disbursement_date === i.disbursement_date && m2(l.principal) === m2(i.principal));
  if (same) throw conflict('HISTORICAL_DUPLICATE', `${member.code} ya tiene el préstamo ${same.number} por ${same.principal} del ${i.disbursement_date}`);

  const sim = runSimulation(product, { principal: i.principal, installments: i.installments, disbursement_date: i.disbursement_date, ...(i.first_due_date ? { first_due_date: i.first_due_date } : {}) });
  const fees = add(...sim.fees_at_disbursement.map((f) => f.amount));
  if (!gte(account.balance, sim.net_disbursed)) throw unprocessable('INSUFFICIENT_FUNDS', `Fondos insuficientes en ${account.name}: disponible ${account.balance}, requerido ${sim.net_disbursed}`);
  const contract: LoanContract = {
    product_id: product.id, product_code: product.product_code, product_version: product.version, rate: sim.annual_nominal_rate,
    basis: sim.basis, method: sim.method, frequency: sim.frequency, late_interest: structuredClone(product.late_interest),
    fees: structuredClone(product.fees), simulation: sim};
  const id = ctx.newId();
  const number = `PR-${i.disbursement_date.slice(0, 4)}-${String(repo.nextCounter('loan')).padStart(4, '0')}`;
  const at = `${i.disbursement_date}T12:00:00.000Z`;
  const loan: LoanRec = {
    id, number, member_id: member.id, product_id: product.id, product_code: product.product_code, status: 'DESEMBOLSADO',
    principal: sim.principal, installments: sim.installments, purpose: i.purpose, requested_at: at,
    approved_by: ctx.actor.id, approved_at: at, disbursed_at: at, disbursement_date: i.disbursement_date, disbursement_account_id: account.id,
    contract, schedule: sim.rows, paid: { capital: ZERO, interest: ZERO, fees: ZERO, late: ZERO }, guarantee_reserved: ZERO,
    exceptions: [], revision: 1,
    accrual: { through: i.disbursement_date, interest_accrued: ZERO, late_accrued: ZERO }, approvals: [], requested_by: ctx.actor.id, closed_at: null, decision_reason: null,
    request: { disbursement_date: i.disbursement_date, first_due_date: sim.first_due_date },
    origin: 'IMPORTADO', guarantor_member_id: guarantor?.id ?? null, refinances: [], ledger: []};
  ctx.entry(i.disbursement_date, `Desembolso ${number} (carga histórica)`, [
    dr(ACC.CARTERA, loan.principal, number),
    cr(ACC.treasury(account.code), sim.net_disbursed, number),
    cr(ACC.INGRESO_GASTOS, fees, `Gastos administrativos ${number}`)]);
  repo.saveAccount({ ...account, balance: sub(account.balance, sim.net_disbursed) });
  repo.saveLoan(loan);
  return {
    data: loan, type: 'loan.disbursed',
    audit: [{ action: 'loan.historical_load', entity: 'loan', entity_id: id, detail: { member_id: member.id, number, principal: loan.principal, installments: loan.installments, rate: contract.rate, product: product.product_code, product_version: product.version, disbursement_date: i.disbursement_date, first_due_date: sim.first_due_date, net: sim.net_disbursed, fees, account: account.code } }]};
}

/**
 * Anota un excedente en un préstamo anterior al sistema (solo gerencia): lo que la persona pagó de más según la tabla de la
 * cooperativa, que se llevaba a mano. El sistema no admite saldo a favor, así que ese dinero no se aplica al préstamo; queda
 * a la vista bajo su tabla hasta que se decida si se devuelve o a dónde va. No mueve dinero ni asientos.
 */
export function addLoanSurplus(ctx: CommandCtx, a: { id: string; date: string; amount: string; note: string }): HandlerOutput<LoanRec> {
  const { repo } = ctx;
  if (ctx.actor.role !== 'GERENTE') throw forbidden('Solo gerencia anota excedentes de préstamos anteriores al sistema');
  const loan = repo.loan(a.id);
  assertProductScope(ctx.actor, loan.product_code, 'anotar excedentes');
  if (loan.origin !== 'IMPORTADO' || !isCoop(loan)) throw unprocessable('SURPLUS_HISTORICAL_ONLY', `${loan.number} se colocó por el sistema: el sistema no admite pagos de más`);
  if (loan.status !== 'DESEMBOLSADO' && loan.status !== 'CANCELADO_POR_PAGO') throw conflict('LOAN_NOT_ACTIVE', `${loan.number} está ${loan.status}`);
  if (a.date > ctx.today) throw unprocessable('FUTURE_DATE', 'La fecha no puede ser futura', { date: 'Fecha futura' });
  if (loan.disbursement_date && a.date < loan.disbursement_date) throw unprocessable('BEFORE_DISBURSEMENT', 'La fecha es anterior a la entrega del préstamo', { date: 'Antes de la entrega' });
  const prev = loan.import_meta ?? {};
  const surplus = { date: a.date, amount: m2(a.amount), note: a.note, by: ctx.actor.username, at: ctx.now };
  if ((prev.surpluses ?? []).some((x) => x.date === surplus.date && x.amount === surplus.amount)) throw conflict('SURPLUS_DUPLICATE', `${loan.number} ya tiene anotado un excedente de ${surplus.amount} del ${surplus.date}`);
  const next: LoanRec = { ...loan, import_meta: { ...prev, surpluses: [...(prev.surpluses ?? []), surplus] }, revision: loan.revision + 1 };
  repo.saveLoan(next);
  return {
    data: next, type: 'loan.surplus_noted',
    audit: [{ action: 'loan.surplus', entity: 'loan', entity_id: loan.id, detail: { member_id: loan.member_id, number: loan.number, date: surplus.date, amount: surplus.amount, note: a.note } }]};
}

/**
 * Anula un préstamo de carga histórica que se cargó con un error (fecha, plazo o monto) para volver a cargarlo bien
 * (solo gerencia). Antes hay que anular sus recibos, del último al primero. No se borra nada: el desembolso se revierte con
 * su asiento espejo, el interés que se capitalizó en la tabla real se reversa del ingreso, el dinero vuelve a la cuenta de
 * la que salió y el préstamo queda ANULADO con el motivo, fuera de la cartera y de los reportes.
 */
export function voidHistoricalLoan(ctx: CommandCtx, a: { id: string; reason: string }): HandlerOutput<LoanRec> {
  const { repo } = ctx;
  if (ctx.actor.role !== 'GERENTE') throw forbidden('Solo gerencia anula un préstamo de carga histórica');
  const loan = repo.loan(a.id);
  assertProductScope(ctx.actor, loan.product_code, 'anular préstamos');
  if (loan.origin !== 'IMPORTADO' || !isCoop(loan)) throw unprocessable('VOID_HISTORICAL_ONLY', `${loan.number} no es de carga histórica: solo esos se anulan`);
  if (loan.status !== 'DESEMBOLSADO') throw conflict('LOAN_NOT_VOIDABLE', `${loan.number} está ${loan.status}: solo se anula un préstamo vigente sin pagos`);
  if ((loan.ledger ?? []).some((x) => x.source !== 'SISTEMA')) throw unprocessable('VOID_IMPORTED_LEDGER', `${loan.number} trae su tabla del archivo anterior; no se anula desde aquí`);
  const active = repo.receipts().filter((r) => !r.reversed_by && r.allocations.some((x) => x.loan_id === loan.id));
  if (active.length) throw conflict('LOAN_HAS_PAYMENTS', `Anule primero los recibos de ${loan.number}, del último al primero: ${active.map((r) => r.folio).sort().reverse().join(', ')}`);
  if (loan.refinanced_by || (loan.refinances ?? []).length || repo.loans().some((l) => (l.refinances ?? []).some((x) => x.loan_id === loan.id))) {
    throw conflict('LOAN_REFINANCED', `${loan.number} forma parte de un refinanciamiento; no se anula`);
  }
  const entries = repo.journalEntries();
  const disbursement = entries.find((e) => e.description === `Desembolso ${loan.number} (carga histórica)` && !e.reverses);
  if (!disbursement) throw conflict('DISBURSEMENT_NOT_FOUND', `No se encontró el asiento del desembolso de ${loan.number}`);
  if (entries.some((e) => e.reverses === disbursement.id)) throw conflict('ALREADY_VOIDED', `El desembolso de ${loan.number} ya fue revertido`);
  const account = repo.account(loan.disbursement_account_id!);
  const treasury = ACC.treasury(account.code);
  const net = add(...disbursement.lines.filter((x) => x.account === treasury).map((x) => sub(x.credit, x.debit)));
  const capitalized = add(...(loan.ledger ?? []).map((x) => x.interest));

  ctx.entry(ctx.today, `Anulación ${loan.number}: ${a.reason}`, reverseLines(disbursement.lines), { id: disbursement.id, reason: a.reason });
  // El interés de los meses que se registraron en la tabla real (sumado a la cartera) deja de ser ingreso.
  ctx.entry(ctx.today, `Anulación ${loan.number}: interés capitalizado`, [dr(ACC.INGRESO_INT, capitalized, loan.number), cr(ACC.CARTERA, capitalized, loan.number)]);
  repo.saveAccount({ ...account, balance: add(account.balance, net) });
  const next: LoanRec = { ...loan, status: 'ANULADO', closed_at: ctx.now, closed_reason: `Anulado: ${a.reason}`, guarantee_reserved: ZERO, revision: loan.revision + 1 };
  repo.saveLoan(next);
  return {
    data: next, type: 'loan.voided',
    audit: [{ action: 'loan.void', entity: 'loan', entity_id: loan.id, detail: { member_id: loan.member_id, number: loan.number, reason: a.reason, principal: loan.principal, disbursement_date: loan.disbursement_date, returned: net, account: account.code, interest_reversed: capitalized } }]};
}

/**
 * Un préstamo que la cuenta puede consultar: el administrador de un producto solo ve los de su producto. Uno de otro producto
 * se responde como inexistente (no se revela su número ni su deudor).
 */
export function scopedLoan(ctx: ReadCtx, id: string): LoanRec {
  const loan = ctx.repo.loan(id);
  if (!inProductScope(ctx.actor, loan.product_code)) throw notFound('Préstamo');
  return loan;
}

export function listLoans(ctx: ReadCtx, q: { status?: string | undefined; member_id?: string | undefined }): (LoanView & { member_name: string; member_code: string })[] {
  const grace = graceDays(ctx.repo);
  const members = new Map(ctx.repo.members().map((m) => [m.id, m]));
  return ctx.repo.loans()
    .filter((l) => inProductScope(ctx.actor, l.product_code))
    .filter((l) => (!q.status || l.status === q.status) && (!q.member_id || l.member_id === q.member_id))
    .sort((a, b) => (b.disbursement_date ?? b.requested_at).localeCompare(a.disbursement_date ?? a.requested_at))
    .map((l) => {
      const m = members.get(l.member_id);
      const { ledger: _omit, ...v } = loanView(l, ctx.today, grace);
      return { ...v, member_name: m ? `${m.first_names} ${m.last_names}` : '', member_code: m?.code ?? '' } as LoanView & { member_name: string; member_code: string };
    });
}

export function getLoan(ctx: ReadCtx, id: string): LoanView & { member_name: string; member_code: string; guarantor_name: string | null } {
  const loan = scopedLoan(ctx, id);
  const m = ctx.repo.member(loan.member_id);
  const g = loan.guarantor_member_id ? ctx.repo.member(loan.guarantor_member_id) : null;
  return { ...loanView(loan, ctx.today, graceDays(ctx.repo)), member_name: `${m.first_names} ${m.last_names}`, member_code: m.code, guarantor_name: g ? `${g.first_names} ${g.last_names}` : null };
}

export function quotePayoff(ctx: ReadCtx, id: string, date?: string) {
  const loan = scopedLoan(ctx, id);
  if (loan.status !== 'DESEMBOLSADO') throw conflict('INVALID_STATE', 'Solo un préstamo desembolsado tiene liquidación');
  const asOf = date ?? ctx.today;
  if (isCoop(loan)) {
    // coopasaportes: saldo + interés completo del período en curso, sin importar el día (las cuotas vencidas, en orden).
    const q = coopPayoff(loan, asOf, graceDays(ctx.repo));
    const parts = { principal: sub(q.total, q.interest), interest: q.interest, fees: ZERO, late: ZERO };
    return { loan_id: id, number: loan.number, as_of: asOf, total: q.total, parts, period: q.period, balance: cmBalance(cmOf(loan)) };
  }
  if (loan.accrual.through && asOf < loan.accrual.through) throw unprocessable('DATE_BEFORE_ACCRUAL', `La fecha es anterior al último devengo (${loan.accrual.through})`);
  const { loan: l } = accrueLoanThrough(loan, asOf);
  const d = loanDues(l, asOf);
  const quote = payoffQuote({ principalOutstanding: d.outstanding, accruedInterest: d.interest, dueFees: d.fees, lateDue: d.late });
  return { loan_id: id, number: loan.number, as_of: asOf, ...quote, dues: d };
}
