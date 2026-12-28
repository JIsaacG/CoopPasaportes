/**
 * Pagos reportados desde el portal del socio (decisión del 11-nov-2026).
 * El socio o cliente sube el comprobante de un pago que ya hizo; eso NO es un cobro y no mueve dinero ni saldos. Lo verifica la
 * cuenta del personal que opera el producto (o una sin alcance, como gerencia): al aprobarlo se registra el recibo oficial con
 * ese mismo comprobante en la cuenta fija del producto (Configuración general); al rechazarlo, el socio ve el motivo.
 */
import {
  areaOf, PRODUCT_AREAS, paymentReportGroup, paymentReportStatus, type PaymentReport, type PaymentReportDecisionInput, type PaymentReportGroup, type PaymentReportInput,
  type PaymentReportStatus, type PaymentReportView, type ProofPlace, type ReceiptInput} from '@coopasaportes/contracts';
import { assertProductScope, inProductScope } from '../auth/scope.js';
import type { CommandCtx, HandlerOutput, ReadCtx } from '../core/executor.js';
import { D } from '../core/repo.js';
import type { LoanRec } from '../core/types.js';
import { createHash } from 'node:crypto';
import { conflict, forbidden, notFound, unprocessable } from '../errors.js';
import { daysBetween } from '../util/dates.js';
import { decodeProofDataUrl } from '../util/image.js';
import { dec, gt, m2, sub } from '../util/money.js';
import { createReceipt } from './receipts.js';
import { selfMemberId } from './self.js';

/** Un socio no acumula más reportes sin verificar que estos (evita que se llene la bandeja o el almacén de adjuntos). */
export const MAX_PENDING_REPORTS = 10;
/** Antigüedad máxima del depósito que se reporta. */
const MAX_AGE_DAYS = 365;
const CLOSED_STATUSES = new Set(['RETIRADO', 'FALLECIDO', 'BORRADOR']);

/** Arma la vista de cada reporte con lo que la sesión puede leer (número de préstamo, folio y nombres). */
function viewer(ctx: ReadCtx) {
  const { repo } = ctx;
  const members = new Map(repo.members().map((m) => [m.id, m]));
  const loans = new Map(repo.loans().map((l) => [l.id, l]));
  const receipts = new Map(repo.receipts().map((r) => [r.id, r]));
  // El socio no ve las cuentas del personal: solo sabe que lo decidió la cooperativa.
  const names = ctx.actor.role === 'SOCIO' ? new Map<string, string>() : new Map(repo.users().map((u) => [u.id, u.display_name]));
  return (r: PaymentReport): PaymentReportView => {
    const m = members.get(r.member_id);
    const rec = r.decision?.receipt_id ? receipts.get(r.decision.receipt_id) : undefined;
    return {
      ...r, status: paymentReportStatus(r), member_code: m?.code ?? '', member_name: m ? `${m.first_names} ${m.last_names}` : '',
      loan_number: r.loan_id ? loans.get(r.loan_id)?.number ?? null : null, area: areaOf(r.product_code),
      folio: rec?.folio ?? null, receipt_total: rec?.total ?? null, receipt_date: rec?.business_date ?? null,
      decided_by_name: r.decision ? names.get(r.decision.by) ?? null : null};
  };
}

/* ───────── Portal del socio ───────── */

export function reportPayment(ctx: CommandCtx, i: Omit<PaymentReportInput, 'idempotency_key'>): HandlerOutput<PaymentReportView> {
  const { repo } = ctx;
  if (ctx.actor.role !== 'SOCIO') throw forbidden('Solo el socio reporta sus pagos desde su portal; el personal registra el cobro directamente');
  const memberId = selfMemberId(ctx);
  const member = repo.member(memberId);
  if (CLOSED_STATUSES.has(member.status)) throw unprocessable('MEMBER_NOT_ACTIVE', 'Su cuenta no está activa: comuníquese con la cooperativa');
  if (i.deposit_date > ctx.today) throw unprocessable('FUTURE_DATE', 'La fecha del depósito no puede ser posterior a hoy', { deposit_date: 'Fecha futura' });
  if (daysBetween(i.deposit_date, ctx.today) > MAX_AGE_DAYS) throw unprocessable('DATE_TOO_OLD', 'Ese depósito tiene más de un año: comuníquese con la cooperativa', { deposit_date: 'Más de un año' });
  const amount = m2(i.amount);

  let loan: LoanRec | null = null;
  let obligationId: string | null = null;
  let place: ProofPlace;
  if (i.kind === 'CUOTA' || i.kind === 'ABONO') {
    if (!i.loan_id) throw unprocessable('LOAN_REQUIRED', 'Escoja el préstamo al que corresponde el pago', { loan_id: 'Escoja el préstamo' });
    // Un préstamo ajeno se responde igual que uno inexistente.
    loan = repo.loans().find((l) => l.id === i.loan_id && l.member_id === memberId) ?? null;
    if (!loan) throw notFound('Préstamo');
    if (loan.status !== 'DESEMBOLSADO') throw unprocessable('LOAN_NOT_COLLECTABLE', `El préstamo ${loan.number} no está vigente: no admite pagos`, { loan_id: 'No está vigente' });
    if (loan.disbursement_date && i.deposit_date < loan.disbursement_date) throw unprocessable('BEFORE_DISBURSEMENT', 'La fecha del depósito es anterior a la entrega del préstamo', { deposit_date: 'Anterior a la entrega' });
    place = { area: 'prestamos', product: loan.product_code, loan: loan.number };
  } else {
    if ((member.kind ?? 'SOCIO') !== 'SOCIO') throw unprocessable('NOT_A_MEMBER', 'Los clientes no hacen aportaciones ni aportaciones: solo pagan sus préstamos', { kind: 'Solo socios' });
    if (i.kind === 'APORTACION' && i.obligation_id) {
      const ob = repo.allObligations().find((o) => o.id === i.obligation_id && o.member_id === memberId);
      if (!ob) throw notFound('Aportación');
      const room = sub(ob.expected, ob.paid);
      if (!gt(room, '0')) throw unprocessable('DUPLICATE_CONTRIBUTION', `La aportación de ${ob.period} ya está pagada`, { obligation_id: 'Ya está pagada' });
      if (gt(amount, room)) throw unprocessable('EXCESS_NOT_ALLOWED', `A la aportación de ${ob.period} solo le faltan L ${room}`, { amount: `Máximo ${room}` });
      obligationId = ob.id;
    }
    place = { area: 'ahorro', type: i.kind === ? : 'general' };
  }
  const product = loan ? loan.product_code : i.kind === ? : 'NORMAL';

  const mine = repo.paymentReports().filter((r) => r.member_id === memberId && !r.decision);
  if (mine.length >= MAX_PENDING_REPORTS) throw conflict('TOO_MANY_PENDING', `Ya tiene ${mine.length} pagos esperando verificación: espere a que la cooperativa los revise`);
  const twin = mine.find((r) => r.kind === i.kind && r.loan_id === (loan?.id ?? null) && r.obligation_id === obligationId && dec(r.amount).eq(amount) && r.deposit_date === i.deposit_date);
  if (twin) throw conflict('DUPLICATE_REPORT', 'Ya reportó ese mismo pago y está esperando verificación');

  const file = decodeProofDataUrl(i.proof_data_url);
  if (!file) throw unprocessable('INVALID_PROOF', 'El comprobante no es una imagen ni un PDF válido', { proof_data_url: 'El archivo no es una imagen (PNG, JPG) ni un PDF válido' });
  const id = ctx.newId();
  const path = D.reportProof(member, place, i.deposit_date, id, file.contentType);
  const report: PaymentReport = {
    id, member_id: memberId, kind: i.kind, product_code: product, loan_id: loan?.id ?? null, obligation_id: obligationId, amount,
    deposit_date: i.deposit_date, reference: i.reference, note: i.note,
    proof: { path, content_type: file.contentType, size: file.bytes.length, sha256: createHash('sha256').update(file.bytes).digest('hex') },
    reported_by: ctx.actor.id, reported_at: ctx.now, decision: null};
  repo.ws.writeBlob(path, i.proof_data_url);
  repo.savePaymentReport(report);
  return {
    data: viewer(ctx)(report), type: 'payment_report.created',
    audit: [{ action: 'payment_report.create', entity: 'payment_report', entity_id: id, detail: { member_id: memberId, kind: i.kind, product_code: product, amount, deposit_date: i.deposit_date, ...(loan ? { loan_id: loan.id } : {}) } }]};
}

export function myPaymentReports(ctx: ReadCtx): PaymentReportView[] {
  const memberId = selfMemberId(ctx);
  const view = viewer(ctx);
  return ctx.repo.paymentReports().filter((r) => r.member_id === memberId).sort((a, b) => b.reported_at.localeCompare(a.reported_at)).map(view);
}

/** El reporte propio del socio (para ver su comprobante). Uno ajeno se responde como inexistente. */
export function myPaymentReport(ctx: ReadCtx, id: string): PaymentReport {
  const r = ctx.repo.paymentReports().find((x) => x.id === id);
  if (!r || r.member_id !== selfMemberId(ctx)) throw notFound('Pago reportado');
  return r;
}

/* ───────── Personal: bandeja de verificación ───────── */

/** Lo que ve cada cuenta: solo los pagos de los productos que opera (sin alcance, todos). Pendientes primero el más antiguo. */
export function listPaymentReports(ctx: ReadCtx, q: { status?: PaymentReportStatus | 'TODOS' | undefined; member_id?: string | undefined; group?: PaymentReportGroup | undefined }): PaymentReportView[] {
  const status = q.status ?? 'PENDIENTE';
  const view = viewer(ctx);
  return ctx.repo.paymentReports()
    .filter((r) => inProductScope(ctx.actor, r.product_code))
    .filter((r) => !q.member_id || r.member_id === q.member_id)
    .filter((r) => !q.group || paymentReportGroup(r.kind) === q.group)
    .filter((r) => status === 'TODOS' || paymentReportStatus(r) === status)
    .sort((a, b) => (status === 'PENDIENTE' ? a.reported_at.localeCompare(b.reported_at) : b.reported_at.localeCompare(a.reported_at)))
    .map(view);
}

/** Dónde está hoy el comprobante de un reporte (en pendientes, o donde quedó al decidirlo) y sus datos para mostrarlo. */
export const reportPaymentProof = (r: PaymentReport) => ({
  path: r.decision?.path ?? r.proof.path, content_type: r.proof.content_type, size: r.proof.size, uploaded_at: r.reported_at});

/** Un reporte de un producto que la cuenta opera (fuera de su alcance se responde como inexistente). */
export function staffPaymentReport(ctx: ReadCtx, id: string): PaymentReport {
  const r = ctx.repo.paymentReports().find((x) => x.id === id);
  if (!r || !inProductScope(ctx.actor, r.product_code)) throw notFound('Pago reportado');
  return r;
}

/**
 * `proof_data_url`: el comprobante tal como está en la carpeta de pendientes (lo lee la ruta antes del comando). Se comprueba que
 * sea el mismo archivo que subió el socio y se mueve: a la carpeta oficial del producto (aprobado) o a pagos_rechazados.
 */
export function decidePaymentReport(ctx: CommandCtx, a: { id: string; proof_data_url: string } & PaymentReportDecisionInput): HandlerOutput<PaymentReportView> {
  const { repo } = ctx;
  const r = repo.paymentReport(a.id);
  assertProductScope(ctx.actor, r.product_code, 'verificar pagos');
  if (r.decision) throw conflict('ALREADY_DECIDED', `Este pago ya fue ${r.decision.status === 'APROBADO' ? 'aprobado' : 'rechazado'}`);
  const file = decodeProofDataUrl(a.proof_data_url);
  if (!file || createHash('sha256').update(file.bytes).digest('hex') !== r.proof.sha256) {
    throw conflict('PROOF_MISMATCH', 'El comprobante guardado no coincide con el que subió el socio: no se puede verificar este pago');
  }

  if (a.decision === 'RECHAZAR') {
    const path = D.rejectedProof(repo.member(r.member_id), r.proof.path);
    repo.ws.writeBlob(path, a.proof_data_url);
    repo.ws.remove(r.proof.path);
    const next: PaymentReport = { ...r, decision: { status: 'RECHAZADO', reason: a.reason, receipt_id: null, path, by: ctx.actor.id, at: ctx.now } };
    repo.savePaymentReport(next);
    return {
      data: viewer(ctx)(next), type: 'payment_report.rejected',
      audit: [{ action: 'payment_report.reject', entity: 'payment_report', entity_id: r.id, detail: { member_id: r.member_id, product_code: r.product_code, amount: r.amount, reason: a.reason } }]};
  }

  const amount = a.amount ? m2(a.amount) : r.amount;
  const date = a.deposit_date ?? r.deposit_date;
  const corrected = !dec(amount).eq(r.amount) || date !== r.deposit_date;
  if (corrected && a.reason.length < 3) throw unprocessable('CORRECTION_REASON_REQUIRED', 'Corrigió el monto o la fecha: escriba el motivo (el socio lo verá)', { reason: 'Escriba el motivo de la corrección' });
  const area = areaOf(r.product_code);
  const accountId = repo.settings().portal_accounts?.[area];
  if (!accountId) {
    const label = PRODUCT_AREAS.find((x) => x.id === area)!.label;
    throw unprocessable('PORTAL_ACCOUNT_MISSING', `Falta indicar en qué cuenta entran los pagos del portal de ${label}: gerencia lo configura en Configuración general`);
  }
  const line: ReceiptInput['lines'][number] = r.loan_id ? { type: 'LOAN', loan_id: r.loan_id, amount }
    : r.kind === ? { type: amount }
      : { type: 'CONTRIBUTION', amount, ...(r.obligation_id ? { obligation_id: r.obligation_id } : {}) };
  const socio = repo.user(r.reported_by);
  // El recibo guarda el comprobante en la carpeta oficial del producto (con su folio); se quita de la carpeta de pendientes.
  const receipt = createReceipt(ctx, {
    member_id: r.member_id, business_date: date, account_id: accountId, method: 'DEPOSITO', external_ref: r.reference, lines: [line], proof_data_url: a.proof_data_url}, { by: socio?.username ?? 'portal del socio', at: r.reported_at });
  repo.ws.remove(r.proof.path);
  const next: PaymentReport = { ...r, decision: { status: 'APROBADO', reason: a.reason, receipt_id: receipt.data.id, path: receipt.data.proof!.path!, by: ctx.actor.id, at: ctx.now } };
  repo.savePaymentReport(next);
  return {
    data: viewer(ctx)(next), type: 'payment_report.approved',
    audit: [...receipt.audit, { action: 'payment_report.approve', entity: 'payment_report', entity_id: r.id, detail: {
      member_id: r.member_id, product_code: r.product_code, folio: receipt.data.folio, amount, deposit_date: date,
      ...(corrected ? { corrected: { amount: { from: r.amount, to: amount }, deposit_date: { from: r.deposit_date, to: date } }, reason: a.reason } : {})} }]};
}
