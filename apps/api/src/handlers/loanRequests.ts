/**
 * Peticiones de préstamo desde el portal del socio (decisión del 19-nov-2026).
 * El socio pide un préstamo (producto, monto, plazo y para qué). La petición no es la solicitud formal y no reserva garantía ni
 * dinero: la revisa la cuenta del personal que opera ese producto (o una sin alcance, como gerencia). Al registrarla como
 * solicitud (`applyLoan` con `loan_request_id`) el préstamo queda a nombre del socio que lo pidió, así la administración del
 * producto lo puede aprobar sin aprobar algo que ella misma solicitó. Al rechazarla, el socio ve el motivo.
 */
import {
  areaOf, loanRequestStatus, type LoanRequest, type LoanRequestInput, type LoanRequestStatus, type LoanRequestView, type ProductVersion,
  type SelfLoanProduct, type Simulation} from '@coopasaportes/contracts';
import { assertProductScope, inProductScope } from '../auth/scope.js';
import type { CommandCtx, HandlerOutput, ReadCtx } from '../core/executor.js';
import { conflict, forbidden, notFound, unprocessable } from '../errors.js';
import { gt, m2 } from '../util/money.js';
import { assertEligible, runSimulation } from './loans.js';
import { selfMemberId } from './self.js';

/** Un socio no acumula más peticiones sin decidir que estas (y una sola por producto). */
export const MAX_PENDING_REQUESTS = 3;

/** Productos que el socio puede pedir hoy: activos y, si son de campaña, con la ventana de solicitud abierta. */
function requestable(ctx: ReadCtx): ProductVersion[] {
  return ctx.repo.products()
    .filter((p) => p.status === 'ACTIVE')
    .filter((p) => !p.campaign || (ctx.today >= p.campaign.applications_open && ctx.today <= p.campaign.applications_close));
}

function productFor(ctx: ReadCtx, productId: string): ProductVersion {
  const p = requestable(ctx).find((x) => x.id === productId);
  if (!p) throw unprocessable('PRODUCT_NOT_AVAILABLE', 'Ese préstamo no está disponible ahora: escoja otro', { product_id: 'No disponible' });
  return p;
}

function viewer(ctx: ReadCtx) {
  const { repo } = ctx;
  const members = new Map(repo.members().map((m) => [m.id, m]));
  const loans = new Map(repo.loans().map((l) => [l.id, l]));
  const products = new Map(repo.products().map((p) => [p.id, p]));
  // El socio no ve las cuentas del personal: solo sabe que lo decidió la cooperativa.
  const names = ctx.actor.role === 'SOCIO' ? new Map<string, string>() : new Map(repo.users().map((u) => [u.id, u.display_name]));
  return (r: LoanRequest): LoanRequestView => {
    const m = members.get(r.member_id);
    const loan = r.decision?.loan_id ? loans.get(r.decision.loan_id) : undefined;
    return {
      ...r, status: loanRequestStatus(r), member_code: m?.code ?? '', member_name: m ? `${m.first_names} ${m.last_names}` : '',
      product_name: products.get(r.product_id)?.name ?? r.product_code, area: areaOf(r.product_code),
      loan_number: loan?.number ?? null, loan_status: loan?.status ?? null, decided_by_name: r.decision ? names.get(r.decision.by) ?? null : null};
  };
}

/* ───────── Portal del socio ───────── */

export function selfLoanProducts(ctx: ReadCtx): SelfLoanProduct[] {
  selfMemberId(ctx);
  return requestable(ctx).map((p) => ({
    id: p.id, product_code: p.product_code, name: p.name, minimum_principal: p.minimum_principal, maximum_principal: p.maximum_principal,
    minimum_installments: p.minimum_installments, maximum_installments: p.maximum_installments, single_payment: p.repayment_frequency === 'SINGLE',
    annual_rate: p.annual_nominal_rate}));
}

/** Cuánto pagaría (cálculo con la fecha de hoy; la tabla definitiva queda fija cuando se aprueba). */
export function selfSimulate(ctx: ReadCtx, i: { product_id: string; amount: string; installments?: number | undefined }): Simulation {
  selfMemberId(ctx);
  const product = productFor(ctx, i.product_id);
  return runSimulation(product, { principal: i.amount, disbursement_date: ctx.today, ...(i.installments !== undefined ? { installments: i.installments } : {}) });
}

export function createLoanRequest(ctx: CommandCtx, i: Omit<LoanRequestInput, 'idempotency_key'>): HandlerOutput<LoanRequestView> {
  const { repo } = ctx;
  if (ctx.actor.role !== 'SOCIO') throw forbidden('Solo el socio pide desde su portal; el personal registra la solicitud directamente');
  const memberId = selfMemberId(ctx);
  const member = repo.member(memberId);
  if (member.status !== 'ACTIVO') throw unprocessable('MEMBER_NOT_ACTIVE', 'Su cuenta no está activa: comuníquese con la cooperativa');
  const product = productFor(ctx, i.product_id);
  const amount = m2(i.amount);
  // Las mismas reglas del producto y de garantía que la solicitud formal: así el socio sabe de una vez si no aplica.
  const sim = runSimulation(product, { principal: amount, disbursement_date: ctx.today, ...(i.installments !== undefined ? { installments: i.installments } : {}) });
  assertEligible(ctx, { memberId, product, principal: amount, stage: 'apply' });

  const mine = repo.loanRequests().filter((r) => r.member_id === memberId && !r.decision);
  if (mine.some((r) => r.product_code === product.product_code)) throw conflict('DUPLICATE_REQUEST', 'Ya pidió un préstamo de este tipo y la cooperativa lo está revisando');
  if (mine.length >= MAX_PENDING_REQUESTS) throw conflict('TOO_MANY_PENDING', `Ya tiene ${mine.length} peticiones esperando respuesta: espere a que la cooperativa las revise`);

  const id = ctx.newId();
  const req: LoanRequest = {
    id, member_id: memberId, product_id: product.id, product_code: product.product_code, amount, installments: sim.installments,
    purpose: i.purpose, note: i.note, requested_by: ctx.actor.id, requested_at: ctx.now, decision: null};
  repo.saveLoanRequest(req);
  return {
    data: viewer(ctx)(req), type: 'loan_request.created',
    audit: [{ action: 'loan_request.create', entity: 'loan_request', entity_id: id, detail: { member_id: memberId, product_code: product.product_code, amount, installments: sim.installments } }]};
}

export function myLoanRequests(ctx: ReadCtx): LoanRequestView[] {
  const memberId = selfMemberId(ctx);
  const view = viewer(ctx);
  return ctx.repo.loanRequests().filter((r) => r.member_id === memberId).sort((a, b) => b.requested_at.localeCompare(a.requested_at)).map(view);
}

/* ───────── Personal: bandeja de peticiones ───────── */

/** Lo que ve cada cuenta: solo las peticiones de los productos que opera (sin alcance, todas). Pendientes primero la más antigua. */
export function listLoanRequests(ctx: ReadCtx, q: { status?: LoanRequestStatus | 'TODAS' | undefined; member_id?: string | undefined }): LoanRequestView[] {
  const status = q.status ?? 'PENDIENTE';
  const view = viewer(ctx);
  return ctx.repo.loanRequests()
    .filter((r) => inProductScope(ctx.actor, r.product_code))
    .filter((r) => !q.member_id || r.member_id === q.member_id)
    .filter((r) => status === 'TODAS' || loanRequestStatus(r) === status)
    .sort((a, b) => (status === 'PENDIENTE' ? a.requested_at.localeCompare(b.requested_at) : b.requested_at.localeCompare(a.requested_at)))
    .map(view);
}

/** Una petición de un producto que la cuenta opera (fuera de su alcance se responde como inexistente). */
export function getLoanRequest(ctx: ReadCtx, id: string): LoanRequestView {
  const r = ctx.repo.loanRequests().find((x) => x.id === id);
  if (!r || !inProductScope(ctx.actor, r.product_code)) throw notFound('Petición de préstamo');
  return viewer(ctx)(r);
}

export function rejectLoanRequest(ctx: CommandCtx, a: { id: string; reason: string }): HandlerOutput<LoanRequestView> {
  const r = ctx.repo.loanRequests().find((x) => x.id === a.id);
  if (!r || !inProductScope(ctx.actor, r.product_code)) throw notFound('Petición de préstamo');
  assertProductScope(ctx.actor, r.product_code, 'responder peticiones');
  if (r.decision) throw conflict('ALREADY_DECIDED', r.decision.status === 'REGISTRADA' ? 'Esta petición ya se registró como solicitud' : 'Esta petición ya fue rechazada');
  const next: LoanRequest = { ...r, decision: { status: 'RECHAZADA', reason: a.reason, loan_id: null, by: ctx.actor.id, at: ctx.now } };
  ctx.repo.saveLoanRequest(next);
  return {
    data: viewer(ctx)(next), type: 'loan_request.rejected',
    audit: [{ action: 'loan_request.reject', entity: 'loan_request', entity_id: r.id, detail: { member_id: r.member_id, product_code: r.product_code, amount: r.amount, reason: a.reason } }]};
}

/**
 * Comprueba que la solicitud formal corresponde a la petición: el mismo afiliado, el mismo tipo de préstamo y un monto que no
 * pase de lo pedido. Devuelve el usuario del socio, que queda como solicitante. Lo usa `applyLoan`.
 */
export function requestBehind(ctx: CommandCtx, id: string, loan: { member_id: string; product_code: string; principal: string }): LoanRequest {
  const r = ctx.repo.loanRequests().find((x) => x.id === id);
  if (!r || !inProductScope(ctx.actor, r.product_code)) throw notFound('Petición de préstamo');
  if (r.decision) throw conflict('ALREADY_DECIDED', r.decision.status === 'REGISTRADA' ? 'Esta petición ya se registró como solicitud' : 'Esta petición fue rechazada');
  if (r.member_id !== loan.member_id) throw unprocessable('REQUEST_OTHER_MEMBER', 'La petición es de otra persona', { member_id: 'No coincide con la petición' });
  if (r.product_code !== loan.product_code) throw unprocessable('REQUEST_OTHER_PRODUCT', 'La petición es de otro tipo de préstamo', { product_id: 'No coincide con la petición' });
  if (gt(m2(loan.principal), r.amount)) {
    throw unprocessable('REQUEST_AMOUNT_EXCEEDED', `El socio pidió ${r.amount}: la solicitud no puede ser por más`, { principal: `Máximo ${r.amount}` });
  }
  return r;
}
