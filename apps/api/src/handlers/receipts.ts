import { MOVEMENT_PRODUCT, SURPLUS_LIMIT, proofIsPending, proofPlace, type JournalEntry, type JournalLine, type MemberDocMeta, type ReceiptAllocation, type ReceiptInput, type SavingsMove } from '@coopasaportes/contracts';
import { assertProductAccount, assertProductScope, receiptInScope } from '../auth/scope.js';
import { allocatePayment, cmApplyPayment, cmBalance, cmRemovePayment } from '@coopasaportes/domain';
import { cmOf, coopSchedule, deliveredOf, graceDays, isCoop, withLedger } from '../core/coop.js';
import { accrueLoanThrough, loanDues } from '../core/accrual.js';
import type { CommandCtx, HandlerOutput, ReadCtx } from '../core/executor.js';
import { ACC, cr, dr, reverseLines } from '../core/ledger.js';
import { D, P } from '../core/repo.js';
import type { LoanRec, ReceiptRec } from '../core/types.js';
import { conflict, forbidden, notFound, unprocessable } from '../errors.js';
import { requiredGuarantee } from './loans.js';
import { myPaymentReports } from './paymentReports.js';
import { selfMemberId } from './self.js';
import { decodeProofDataUrl } from '../util/image.js';
import { ZERO, add, dec, gt, isZero, m2, max0, sub } from '../util/money.js';

/**
 * Comprobante del cobro (imagen o PDF); se verifica que el contenido sea realmente el archivo declarado. Depósitos y
 * transferencias lo exigen (es la prueba de que el dinero entró al banco). En efectivo es opcional: el comprobante es el
 * recibo que emite el sistema, que se imprime y queda registrado en la bitácora (decisión del 17-nov-2026).
 */
function proofMeta(ctx: CommandCtx, dataUrl: string | undefined): MemberDocMeta {
  if (!dataUrl) throw unprocessable('PROOF_REQUIRED', 'Adjunte el comprobante de pago', { proof_data_url: 'Adjunte el comprobante de pago' });
  const file = decodeProofDataUrl(dataUrl);
  if (!file) throw unprocessable('INVALID_PROOF', 'El comprobante no es una imagen ni un PDF válido', { proof_data_url: 'El archivo no es una imagen (PNG, JPG) ni un PDF válido' });
  return { content_type: file.contentType, size: file.bytes.length, uploaded_at: ctx.now, uploaded_by: ctx.actor.username };
}

/** ¿El socio ya tiene la aportación general de ese mes sin obligación generada? (recibo vigente o movimiento importado). */
export function hasGeneralContribution(repo: CommandCtx['repo'], memberId: string, period: string): boolean {
  const byReceipt = repo.receipts().some((r) => r.member_id === memberId && !r.reversed_by && r.business_date.startsWith(period)
    && r.allocations.some((a) => a.component === 'CONTRIBUTION' && !a.obligation_id));
  return byReceipt || repo.savings(memberId).moves.some((m) => m.kind === 'APORTE' && m.source === 'IMPORTADO' && m.date.startsWith(period));
}

/** `uploader`: quién subió el comprobante y cuándo, si no fue quien registra el cobro (el socio, en un pago reportado desde su portal). */
export function createReceipt(ctx: CommandCtx, i: Omit<ReceiptInput, 'idempotency_key'>, uploader?: { by: string; at: string }): HandlerOutput<ReceiptRec> {
  const { repo } = ctx;
  // Sin comprobante a mano (carga histórica), gerencia registra el cobro marcado como pendiente de subsanar y con el motivo.
  if (i.proof_data_url && i.proof_pending_reason) throw unprocessable('PROOF_AND_PENDING', 'Adjunte el comprobante o márquelo como pendiente, no las dos cosas', { proof_pending_reason: 'Ya adjuntó el comprobante' });
  if (!i.proof_data_url && i.proof_pending_reason && ctx.actor.role !== 'GERENTE') throw forbidden('Solo gerencia registra un cobro sin comprobante; caja siempre adjunta el comprobante');
  const pending = !i.proof_data_url && i.proof_pending_reason ? { reason: i.proof_pending_reason, by: ctx.actor.username, at: ctx.now } : null;
  const cashOnly = i.method === 'EFECTIVO' && !i.proof_data_url && !pending;
  const meta = pending || cashOnly ? null : proofMeta(ctx, i.proof_data_url);
  const proof = meta && uploader ? { ...meta, uploaded_by: uploader.by, uploaded_at: uploader.at } : meta;
  const member = repo.member(i.member_id);
  if (member.status === 'BORRADOR') throw unprocessable('MEMBER_NOT_ACTIVE', 'El expediente aún está en borrador');
  const account = repo.account(i.account_id);
  if (!account.active) throw unprocessable('ACCOUNT_INACTIVE', 'La cuenta de caja/banco está inactiva');
  if (i.business_date > ctx.today) throw unprocessable('FUTURE_DATE', 'La fecha de negocio no puede ser futura', { business_date: 'Fecha futura' });
  // Un recibo cobra un solo préstamo: cada pago se registra por separado, en la cuenta que corresponda.
  if (i.lines.filter((l) => l.type === 'LOAN').length > 1) throw unprocessable('ONE_LOAN_PER_RECEIPT', 'Registre el pago de un préstamo a la vez', { lines: 'Solo un préstamo por recibo' });

  const allocations: ReceiptAllocation[] = [];
  const touchedPeriods = new Map<string, ReturnType<typeof repo.obligations>>();
  const getPeriod = (p: string) => {
    let list = touchedPeriods.get(p);
    if (!list) {
      list = repo.obligations(p);
      touchedPeriods.set(p, list);
    }
    return list;
  };
  const loans = new Map<string, LoanRec>();
  const journal: JournalLine[] = [];
  const accrualEntries: { loan: LoanRec; interest: string; late: string }[] = [];
  let contributions = ZERO, aportaciones = ZERO, coopInterest = ZERO, coopPaid = ZERO;
  const forcedPeriods: { loan: string; period: number }[] = [];
  let capital = ZERO, interest = ZERO, late = ZERO, fees = ZERO, surplus = ZERO;
  const savingsMoves: { kind: SavingsMove['kind']; amount: string }[] = [];
  const refPending = `RCPT:${ctx.commandId}`;
  let generalTaken = false;

  // Una cuenta por producto recibe el dinero solo en la cuenta asignada a ese producto.
  const lineProducts = i.lines.map((line) => (line.type === 'CONTRIBUTION' ? MOVEMENT_PRODUCT.CONTRIBUTION : line.type === ? MOVEMENT_PRODUCT.aportaciones : repo.loan(line.loan_id).product_code));
  assertProductAccount(ctx.actor, repo.settings(), lineProducts, account.id, 'recibir el dinero de este cobro');
  i.lines.forEach((line, idx) => {
    const field = `lines.${idx}.amount`;
    if (line.type === 'CONTRIBUTION') assertProductScope(ctx.actor, MOVEMENT_PRODUCT.CONTRIBUTION, 'cobrar aportaciones');
    else if (line.type === ) assertProductScope(ctx.actor, MOVEMENT_PRODUCT.aportaciones, 'recibir depósitos');
    else assertProductScope(ctx.actor, (loans.get(line.loan_id) ?? repo.loan(line.loan_id)).product_code, 'cobrar préstamos');
    if (line.type === 'CONTRIBUTION') {
      // Cuenta general: una sola aportación por mes y sin aportes adicionales. Sin obligación indicada, es la del mes del recibo.
      const period = i.business_date.slice(0, 7);
      const ob = line.obligation_id
        ? repo.allObligations().find((o) => o.id === line.obligation_id && o.member_id === member.id)
        : repo.allObligations().find((o) => o.member_id === member.id && o.period === period);
      if (line.obligation_id && !ob) throw unprocessable('OBLIGATION_NOT_PENDING', 'La obligación no existe o es de otro afiliado', { [field]: 'Obligación no pendiente' });
      if (ob) {
        const live = getPeriod(ob.period).find((o) => o.id === ob.id) ?? ob;
        const room = sub(live.expected, live.paid);
        if (!gt(room, ZERO)) throw unprocessable('DUPLICATE_CONTRIBUTION', `La aportación de ${ob.period} ya está pagada`, { [field]: 'Ya está pagada' });
        if (gt(line.amount, room)) throw unprocessable('EXCESS_NOT_ALLOWED', `A la aportación de ${ob.period} solo le faltan ${room}`, { [field]: `Máximo ${room}` });
        live.paid = add(live.paid, line.amount);
        live.status = gt(live.expected, live.paid) ? 'PARCIAL' : 'PAGADA';
        allocations.push({ obligation_id: live.id, component: 'CONTRIBUTION', amount: m2(line.amount) });
      } else {
        if (generalTaken || hasGeneralContribution(repo, member.id, period)) throw unprocessable('DUPLICATE_CONTRIBUTION', `Ya hay una aportación general registrada en ${period}`, { [field]: 'Ya aportó este mes' });
        generalTaken = true;
        allocations.push({ component: 'CONTRIBUTION', amount: m2(line.amount) });
      }
      contributions = add(contributions, line.amount);
      savingsMoves.push({ kind: 'APORTE', amount: m2(line.amount) });
      return;
    }
    if (line.type === ) {
      allocations.push({ component: amount: m2(line.amount) });
      aportaciones = add(aportaciones, line.amount);
      savingsMoves.push({ kind: amount: m2(line.amount) });
      return;
    }
    let loan = loans.get(line.loan_id) ?? repo.loan(line.loan_id);
    if (loan.member_id !== member.id) throw unprocessable('LOAN_MEMBER_MISMATCH', 'El préstamo no pertenece al afiliado', { [`lines.${idx}.loan_id`]: 'Préstamo de otro afiliado' });
    if (loan.status !== 'DESEMBOLSADO') throw unprocessable('LOAN_NOT_COLLECTABLE', `El préstamo ${loan.number} no admite cobros (estado ${loan.status})`);
    if (line.period !== undefined) {
      // Cuota indicada a mano: solo gerencia y solo en préstamos de carga histórica (pagos hechos antes del sistema).
      if (ctx.actor.role !== 'GERENTE') throw forbidden('Solo gerencia indica la cuota de un pago histórico');
      if (loan.origin !== 'IMPORTADO' || !isCoop(loan)) throw unprocessable('PERIOD_NOT_ALLOWED', `La cuota solo se indica en préstamos de carga histórica con el método coopasaportes; ${loan.number} sigue la regla de la gracia`, { [`lines.${idx}.period`]: 'No se puede indicar la cuota' });
      forcedPeriods.push({ loan: loan.number, period: line.period });
    } else if (line.historical_surplus) throw unprocessable('SURPLUS_NEEDS_PERIOD', 'El excedente de un pago histórico se registra con la cuota a la que lo aplicó la cooperativa', { [`lines.${idx}.period`]: 'Indique la cuota' });
    if (isCoop(loan)) {
      // Método coopasaportes: el pago va a la fila del mes en curso (primero su interés, luego capital); los meses vencidos sin pago
      // se quedan con su interés capitalizado (no se recalculan). Lo pagado de más al cancelar (menos de L 1.00) queda a favor de
      // la cooperativa; más que eso se rechaza. Excepción: el pago histórico registrado tal cual se entregó (historical_surplus,
      // gerencia, préstamo anterior al sistema, con cuota): todo lo que pase de la deuda queda como sobrante en esa cuota.
      const surplusBelow = line.historical_surplus ? line.amount : SURPLUS_LIMIT;
      const r = cmApplyPayment(cmOf(loan), { date: i.business_date, amount: line.amount, ref: refPending, graceDays: graceDays(repo), period: line.period, surplusBelow, schedule: coopSchedule(loan) });
      coopInterest = add(coopInterest, r.newInterest);
      loan = withLedger(loan, r.loan);
      loan = { ...loan, paid: { ...loan.paid, capital: add(loan.paid.capital, r.capital), interest: add(loan.paid.interest, r.interest) } };
      for (const part of r.parts) {
        if (gt(part.interest, ZERO)) allocations.push({ loan_id: loan.id, component: 'INTEREST', amount: part.interest, period: part.period });
        if (gt(part.capital, ZERO)) allocations.push({ loan_id: loan.id, component: 'CAPITAL', amount: part.capital, period: part.period });
      }
      if (gt(r.surplus, ZERO)) allocations.push({ loan_id: loan.id, component: 'SURPLUS', amount: r.surplus, ...(line.historical_surplus ? { period: r.parts[r.parts.length - 1]?.period ?? line.period } : {}) });
      coopPaid = add(coopPaid, sub(line.amount, r.surplus));
      surplus = add(surplus, r.surplus);
      loans.set(loan.id, loan);
      return;
    }
    if (loan.accrual.through && i.business_date < loan.accrual.through) throw unprocessable('RETROACTIVE_DATE', `Fecha anterior al último devengo (${loan.accrual.through})`, { business_date: 'Fecha retroactiva' });
    const acc = accrueLoanThrough(loan, i.business_date);
    if (!isZero(acc.interest) || !isZero(acc.late)) accrualEntries.push(acc);
    loan = acc.loan;
    const dues = loanDues(loan, i.business_date);
    const part = allocatePayment({ amount: line.amount, due: { fees: dues.fees, late: dues.late, interest: dues.interest, capital: dues.capital } });
    // El sobrante reduce capital (abono extraordinario) hasta el saldo; más allá no hay saldo a favor.
    const room = sub(dues.outstanding, part.capital);
    const extra = dec(part.excess).lt(room) ? part.excess : room;
    const leftover = sub(part.excess, extra);
    // Lo pagado de más al cancelar (menos de L 1.00) queda a favor de la cooperativa; más que eso se rechaza.
    const kept = dec(leftover).lt(SURPLUS_LIMIT) ? leftover : ZERO;
    if (gt(sub(leftover, kept), ZERO)) throw unprocessable('EXCESS_NOT_ALLOWED', `El pago excede la deuda del préstamo ${loan.number} en ${leftover}; solo se acepta un sobrante menor de L ${SURPLUS_LIMIT} a favor de la cooperativa`, { [field]: `Excede en ${leftover}` });
    const capitalPaid = add(part.capital, extra);
    loan = { ...loan, paid: { capital: add(loan.paid.capital, capitalPaid), interest: add(loan.paid.interest, part.interest), fees: add(loan.paid.fees, part.fees), late: add(loan.paid.late, part.late) } };
    const comps: [ReceiptAllocation['component'], string][] = [['FEES', part.fees], ['LATE', part.late], ['INTEREST', part.interest], ['CAPITAL', capitalPaid]];
    if (gt(kept, ZERO)) comps.push(['SURPLUS', kept]);
    for (const [component, amount] of comps) if (gt(amount, ZERO)) allocations.push({ loan_id: loan.id, component, amount });
    capital = add(capital, capitalPaid); interest = add(interest, part.interest); late = add(late, part.late); fees = add(fees, part.fees); surplus = add(surplus, kept);
    loans.set(loan.id, loan);
  });

  for (const [period, list] of touchedPeriods) repo.saveObligations(period, list);

  for (const acc of accrualEntries) {
    ctx.entry(i.business_date, `Devengo ${acc.loan.number}`, [
      dr(ACC.INT_COBRAR, acc.interest, acc.loan.number), cr(ACC.INGRESO_INT, acc.interest, acc.loan.number),
      dr(ACC.MORA_COBRAR, acc.late, acc.loan.number), cr(ACC.INGRESO_MORA, acc.late, acc.loan.number)]);
  }
  // Interés coopasaportes causado al registrar el pago (períodos vencidos sin pago y el del período del pago): se suma a la cartera.
  if (gt(coopInterest, ZERO)) ctx.entry(i.business_date, 'Interés del período (préstamos coopasaportes)', [dr(ACC.CARTERA, coopInterest, 'Interés capitalizado'), cr(ACC.INGRESO_INT, coopInterest)]);
  // Interés que deja de causarse (con la regla del mes en curso ya no ocurre: solo si un pago cayera antes de filas guardadas).
  if (gt(ZERO, coopInterest)) { const back = sub(ZERO, coopInterest); ctx.entry(i.business_date, 'Interés recalculado (préstamos coopasaportes)', [dr(ACC.INGRESO_INT, back, 'Interés que ya no se causa'), cr(ACC.CARTERA, back, 'Interés capitalizado')]); }
  const total = add(contributions, aportaciones, capital, interest, late, fees, coopPaid, surplus);
  journal.push(dr(ACC.treasury(account.code), total, 'Cobro'));
  journal.push(cr(ACC.APORTACIONES, contributions, 'Aportaciones'), cr(ACC.aportaciones, aportaciones, 'aportaciones'), cr(ACC.CARTERA, add(capital, coopPaid), 'Pago a préstamo'), cr(ACC.INT_COBRAR, interest, 'Interés'), cr(ACC.MORA_COBRAR, late, ), cr(ACC.INGRESO_GASTOS, fees, 'Gastos administrativos'), cr(ACC.INGRESO_SOBRANTES, surplus, 'Sobrante de pago (a favor de la cooperativa)'));
  const year = ctx.today.slice(0, 4);
  const folio = `REC-${year}-${String(repo.nextFolio(year)).padStart(6, '0')}`;
  const entry = ctx.entry(i.business_date, `Recibo ${folio} - ${member.code}`, journal);

  const closed: string[] = [];
  for (const [id, raw] of loans) {
    // Ya hay folio: la referencia provisional del pago en la tabla real pasa a ser el folio del recibo.
    const l: LoanRec = raw.ledger ? { ...raw, ledger: raw.ledger.map((x) => ({ ...x, payments: x.payments.map((p) => (p.ref === refPending ? { ...p, ref: folio } : p)) })) } : raw;
    const settled = isCoop(l) ? !gt(cmBalance(cmOf(l)), '0.004') : (() => { const d = loanDues(l, i.business_date); return isZero(d.outstanding) && isZero(d.interest) && isZero(d.late) && isZero(d.fees); })();
    const final: LoanRec = settled ? { ...l, status: 'CANCELADO_POR_PAGO', closed_at: ctx.now, guarantee_reserved: ZERO, ...(isCoop(l) ? { closed_reason: 'Pagado' } : {}) } : l;
    if (settled) closed.push(id);
    repo.saveLoan({ ...final, revision: l.revision + 1 });
  }
  repo.saveAccount({ ...account, balance: add(account.balance, total) });

  // Carpeta del comprobante: la del préstamo al que abona (por tipo y número) o la del ahorro general o aportaciones.
  const place = proofPlace(allocations, (id) => loans.get(id) ?? repo.loan(id));
  const proofPath = proof ? D.receiptProof(member, place, i.business_date, folio, proof.content_type) : '';
  const receipt: ReceiptRec = {
    id: ctx.newId(), folio, member_id: member.id, business_date: i.business_date, account_id: account.id, method: i.method, external_ref: i.external_ref,
    total, allocations, created_by: ctx.actor.id, created_at: ctx.now, reversed_by: null, command_id: ctx.commandId,
    journal_entry_id: entry?.id ?? '', reversal: null, ...(proof ? { proof: { ...proof, path: proofPath } } : {}), ...(pending ? { proof_pending: pending } : {})};
  repo.saveReceipt(receipt);
  if (proof) repo.ws.writeBlob(proofPath, i.proof_data_url!);
  if (savingsMoves.length) {
    repo.addSavingsMoves(member.id, savingsMoves.map((m) => ({
      id: ctx.newId(), member_id: member.id, date: i.business_date, kind: m.kind, amount: m.amount, note: `Recibo ${folio}`, ref: folio,
      source: 'SISTEMA' as const, receipt_id: receipt.id, command_id: ctx.commandId})));
  }
  return {
    data: receipt, type: 'receipt.created',
    audit: [{ action: 'receipt.create', entity: 'receipt', entity_id: receipt.id, detail: { member_id: member.id, folio, total, closed_loans: closed, ...(forcedPeriods.length ? { historical_period: forcedPeriods } : {}), proof: proof ? { content_type: proof.content_type, size: proof.size } : pending ? { pending: pending.reason } : { cash: 'El recibo del sistema es el comprobante' } } }]};
}

/** Subsana un cobro registrado sin comprobante: adjunta el archivo en la carpeta que le corresponde. La marca de pendiente queda como constancia. */
export function attachReceiptProof(ctx: CommandCtx, a: { id: string; proof_data_url: string }): HandlerOutput<ReceiptRec> {
  const { repo } = ctx;
  const rec = repo.receipt(a.id);
  if (rec.proof) throw conflict('PROOF_EXISTS', `El recibo ${rec.folio} ya tiene comprobante`);
  if (rec.reversed_by) throw conflict('ALREADY_REVERSED', `El recibo ${rec.folio} está anulado`);
  const proof = proofMeta(ctx, a.proof_data_url);
  const path = D.receiptProof(repo.member(rec.member_id), proofPlace(rec.allocations, (id) => repo.loan(id)), rec.business_date, rec.folio, proof.content_type);
  const next: ReceiptRec = { ...rec, proof: { ...proof, path } };
  repo.saveReceipt(next);
  repo.ws.writeBlob(path, a.proof_data_url);
  return {
    data: next, type: 'receipt.proof_attached',
    audit: [{ action: 'receipt.proof.attach', entity: 'receipt', entity_id: rec.id, detail: { member_id: rec.member_id, folio: rec.folio, content_type: proof.content_type, size: proof.size, was_pending: Boolean(rec.proof_pending) } }]};
}

export function reverseReceipt(ctx: CommandCtx, a: { id: string; reason: string }): HandlerOutput<ReceiptRec> {
  const { repo } = ctx;
  const rec = repo.receipt(a.id);
  if (rec.reversed_by) throw conflict('ALREADY_REVERSED', 'El recibo ya fue reversado');
  const loanIds = new Set(rec.allocations.flatMap((x) => (x.loan_id ? [x.loan_id] : [])));
  const obIds = new Set(rec.allocations.flatMap((x) => (x.obligation_id ? [x.obligation_id] : [])));
  const later = repo.receipts().filter((r) => r.id !== rec.id && !r.reversed_by && r.folio > rec.folio
    && r.allocations.some((x) => (x.loan_id && loanIds.has(x.loan_id)) || (x.obligation_id && obIds.has(x.obligation_id))));
  if (later.length) {
    throw conflict('REVERSAL_BLOCKED', `Existen recibos posteriores que dependen de este (${later.map((r) => r.folio).join(', ')}); revierta primero esos o prepare un ajuste compensatorio`);
  }
  for (const id of loanIds) {
    const l = repo.loan(id);
    const hasCapital = rec.allocations.some((x) => x.loan_id === id && x.component === 'CAPITAL');
    if (!isCoop(l) && hasCapital && l.accrual.through && l.accrual.through > rec.business_date) {
      throw conflict('REVERSAL_BLOCKED', `El préstamo ${l.number} tiene devengos posteriores al cobro; requiere ajuste compensatorio revisado`);
    }
  }
  const account = repo.account(rec.account_id);
  if (!(dec(account.balance).gte(rec.total))) throw unprocessable('INSUFFICIENT_FUNDS', 'La cuenta no tiene fondos para revertir el cobro');

  for (const id of loanIds) {
    const l0 = repo.loan(id);
    const l = isCoop(l0) ? withLedger(l0, cmRemovePayment(cmOf(l0), rec.folio)) : l0;
    // Los meses posteriores al pago salen de la tabla real (o se recalculan, si tienen una entrega de un préstamo entregado
    // por partes); el interés que deja de causarse deja de ser ingreso.
    const dropped = sub(add(...(l0.ledger ?? []).map((x) => x.interest)), add(...(l.ledger ?? []).map((x) => x.interest)));
    if (gt(dropped, ZERO)) ctx.entry(ctx.today, `Reverso de ${rec.folio}: interés de los meses que salen de la tabla de ${l0.number}`, [dr(ACC.INGRESO_INT, dropped, l0.number), cr(ACC.CARTERA, dropped, l0.number)]);
    if (gt(ZERO, dropped)) { const more = sub(ZERO, dropped); ctx.entry(ctx.today, `Reverso de ${rec.folio}: interés recalculado en la tabla de ${l0.number}`, [dr(ACC.CARTERA, more, l0.number), cr(ACC.INGRESO_INT, more, l0.number)]); }
    const sum = (c: ReceiptAllocation['component']): string => add(...rec.allocations.filter((x) => x.loan_id === id && x.component === c).map((x) => x.amount));
    const reopened = l.status === 'CANCELADO_POR_PAGO';
    const restored: LoanRec = {
      ...l, status: reopened ? 'DESEMBOLSADO' : l.status, closed_at: reopened ? null : l.closed_at,
      guarantee_reserved: reopened ? requiredGuarantee(repo.product(l.product_id), l.draws_closed ? deliveredOf(l) : l.principal) : l.guarantee_reserved,
      paid: { capital: max0(sub(l.paid.capital, sum('CAPITAL'))), interest: max0(sub(l.paid.interest, sum('INTEREST'))), fees: max0(sub(l.paid.fees, sum('FEES'))), late: max0(sub(l.paid.late, sum('LATE'))) },
      revision: l.revision + 1};
    repo.saveLoan(restored);
  }
  const periods = new Map<string, ReturnType<typeof repo.obligations>>();
  for (const x of rec.allocations) {
    if (!x.obligation_id) continue;
    const period = repo.allObligations().find((o) => o.id === x.obligation_id)?.period;
    if (!period) throw notFound('Obligación');
    const list = periods.get(period) ?? repo.obligations(period);
    periods.set(period, list);
    const ob = list.find((o) => o.id === x.obligation_id);
    if (ob) {
      ob.paid = max0(sub(ob.paid, x.amount));
      ob.status = isZero(ob.paid) ? 'PENDIENTE' : 'PARCIAL';
    }
  }
  for (const [p, list] of periods) repo.saveObligations(p, list);
  const savings = repo.savings(rec.member_id);
  if (savings.moves.some((m) => m.receipt_id === rec.id)) {
    repo.ws.write(P.savings(rec.member_id), { ...savings, moves: savings.moves.filter((m) => m.receipt_id !== rec.id), revision: savings.revision + 1 });
  }

  const original: JournalEntry | undefined = repo.journalFor(rec.command_id).find((e) => e.id === rec.journal_entry_id);
  const mirror = original ? ctx.entry(ctx.today, `Reverso de ${rec.folio}: ${a.reason}`, reverseLines(original.lines), { id: original.id, reason: a.reason }) : null;
  repo.saveAccount({ ...account, balance: sub(account.balance, rec.total) });
  const next: ReceiptRec = { ...rec, reversed_by: ctx.actor.id, reversal: { reason: a.reason, by: ctx.actor.id, at: ctx.now, command_id: ctx.commandId, ...(mirror ? { journal_entry_id: mirror.id } : {}) } };
  repo.saveReceipt(next);
  return { data: next, type: 'receipt.reversed', audit: [{ action: 'receipt.reverse', entity: 'receipt', entity_id: rec.id, detail: { member_id: rec.member_id, folio: rec.folio, reason: a.reason, total: rec.total } }] };
}

/** Producto de cada préstamo, para saber qué productos toca un recibo. */
const loanProductOf = (repo: ReadCtx['repo']) => {
  const byId = new Map(repo.loans().map((l) => [l.id, l.product_code]));
  return (id: string) => byId.get(id);
};

/**
 * Un recibo que la cuenta puede consultar: el administrador de un producto ve los que tocan su producto (una cuota de sus
 * préstamos, una aportación o un depósito aportaciones según su área). Uno ajeno se responde como inexistente.
 */
export function scopedReceipt(ctx: ReadCtx, id: string): ReceiptRec {
  const r = ctx.repo.receipt(id);
  if (!receiptInScope(ctx.actor, r, loanProductOf(ctx.repo))) throw notFound('Recibo');
  return r;
}

export function listReceipts(ctx: ReadCtx, q: { member_id?: string | undefined; limit?: number | undefined; proof_pending?: boolean | undefined }): ReceiptRec[] {
  const product = loanProductOf(ctx.repo);
  return ctx.repo.receipts()
    .filter((r) => receiptInScope(ctx.actor, r, product))
    .filter((r) => !q.member_id || r.member_id === q.member_id)
    .filter((r) => !q.proof_pending || proofIsPending(r))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, q.limit ?? 200);
}

export interface ReceiptDocRow {
  kind: 'CONTRIBUTION' | | 'LOAN';
  amount: string;
  /** Aportación: el mes (AAAA-MM). */
  period?: string;
  /** `period`: la primera cuota; `periods`: todas las cuotas que cubrió el pago (una fila de la tabla real por cuota). */
  loan?: { id: string; number: string; product_code: string; period: number | null; periods: number[]; parts: { component: ReceiptAllocation['component']; amount: string }[]; cuotas: { paid: number; total: number; settled: boolean } | null };
}
export interface ReceiptPrint { at: string; by: string; copy: number }
export interface ReceiptDocument {
  receipt: ReceiptRec;
  member: { id: string; code: string; name: string };
  account: { code: string; name: string } | null;
  cashier: string;
  rows: ReceiptDocRow[];
  prints: ReceiptPrint[];
  /**
   * Recibo de la carga histórica (registrado con cargarRecibo.ts, clave de idempotencia `carga-…`): su recibo es el respaldo
   * que la cooperativa ya tenía (el comprobante guardado en Hostinger), no el formato del sistema (decisión del 19-nov-2026).
   */
  historical: boolean;
}

/**
 * ¿Lo registró la carga histórica? cargarRecibo.ts usa claves de idempotencia `carga-…`, y la clave queda en el evento del
 * comando, que todo el personal puede leer (la tabla de claves de idempotencia, en cambio, solo la ve quien la usó).
 */
const isHistorical = (repo: ReadCtx['repo'], r: ReceiptRec): boolean => /^carga-/.test(repo.event(r.command_id, r.created_at)?.idempotency_key ?? '');

const printsOf = (repo: ReadCtx['repo'], receiptId: string): ReceiptPrint[] => repo.auditEntries()
  .filter((a) => a.action === 'receipt.print' && a.entity_id === receiptId)
  .sort((a, b) => a.at.localeCompare(b.at))
  .map((a, i) => ({ at: a.at, by: a.actor, copy: i + 1 }));

/**
 * El recibo tal como se imprimió al cobrar, para volver a verlo o reimprimirlo en cualquier momento: persona, cuenta, quién
 * cobró, un renglón por concepto (en préstamos coopasaportes, cuántas cuotas tenían pago hasta ese recibo) y las impresiones.
 */
export function receiptDocument(ctx: ReadCtx, id: string): ReceiptDocument {
  const { repo } = ctx;
  const r = scopedReceipt(ctx, id);
  const acc = repo.accounts().find((a) => a.id === r.account_id);
  const u = repo.user(r.created_by);
  return {
    ...documentOf(repo, r), account: acc ? { code: acc.code, name: acc.name } : null, cashier: u?.display_name ?? u?.username ?? '', prints: printsOf(repo, r.id),
    historical: isHistorical(repo, r)};
}

/**
 * Portal del socio: el recibo de un pago que él reportó y la cooperativa aprobó, para verlo e imprimir su copia. Un recibo
 * ajeno, o uno que no salió de un pago reportado, se responde como inexistente. El socio no ve la cuenta de caja ni el nombre
 * de quien aprobó (la base no se los deja leer): el recibo dice que lo recibió la cooperativa. Sus impresiones no se anotan.
 */
export function selfReceiptDocument(ctx: ReadCtx, id: string): ReceiptDocument {
  const own = myPaymentReports(ctx).some((p) => p.status === 'APROBADO' && p.decision?.receipt_id === id);
  if (!own) throw notFound('Recibo');
  const r = ctx.repo.receipt(id);
  if (r.member_id !== selfMemberId(ctx)) throw notFound('Recibo');
  return { ...documentOf(ctx.repo, r), account: null, cashier: 'coopasaportes', prints: [], historical: false };
}

/** Persona y renglones del recibo (lo que ve tanto el personal como el socio). */
function documentOf(repo: ReadCtx['repo'], r: ReceiptRec): Pick<ReceiptDocument, 'receipt' | 'member' | 'rows'> {
  const m = repo.member(r.member_id);
  const rows: ReceiptDocRow[] = [];
  const obligations = r.allocations.some((a) => a.obligation_id) ? repo.allObligations() : [];
  for (const a of r.allocations) {
    if (a.component === 'CONTRIBUTION') rows.push({ kind: 'CONTRIBUTION', amount: a.amount, period: (a.obligation_id ? obligations.find((o) => o.id === a.obligation_id)?.period : undefined) ?? r.business_date.slice(0, 7) });
    else if (a.component === ) rows.push({ kind: amount: a.amount });
  }
  // Un pago es posterior a este recibo si su folio es mayor (los folios avanzan); los del libro anterior cuentan siempre.
  const later = (ref: string): boolean => /^REC-/.test(ref) && ref > r.folio;
  for (const loanId of new Set(r.allocations.flatMap((a) => (a.loan_id ? [a.loan_id] : [])))) {
    const loan = repo.loan(loanId);
    // Un pago puede cubrir varias cuotas (una fila por cuota): en el recibo se suma por concepto.
    const mine = r.allocations.filter((a) => a.loan_id === loanId);
    const parts = [...new Set(mine.map((a) => a.component))].map((component) => ({ component, amount: add(...mine.filter((a) => a.component === component).map((a) => a.amount)) }));
    const periods = [...new Set(mine.flatMap((a) => (a.period ? [a.period] : [])))].sort((a, b) => a - b);
    const lines = loan.ledger ?? [];
    const cuotas = isCoop(loan) ? {
      paid: lines.filter((l) => l.payments.some((p) => !later(p.ref))).length,
      total: loan.installments,
      settled: loan.status === 'CANCELADO_POR_PAGO' && !lines.some((l) => l.payments.some((p) => later(p.ref)))} : null;
    rows.push({ kind: 'LOAN', amount: add(...parts.map((p) => p.amount)), loan: { id: loan.id, number: loan.number, product_code: loan.product_code, period: periods[0] ?? null, periods, parts, cuotas } });
  }
  return { receipt: r, member: { id: m.id, code: m.code, name: `${m.first_names} ${m.last_names}` }, rows };
}

/** Registra en la bitácora que se imprimió el recibo: la primera vez es el original; las siguientes, reimpresiones numeradas. */
export function printReceipt(ctx: CommandCtx, a: { id: string }): HandlerOutput<ReceiptPrint> {
  const r = scopedReceipt(ctx, a.id);
  const copy = printsOf(ctx.repo, r.id).length + 1;
  return {
    data: { at: ctx.now, by: ctx.actor.username, copy }, type: 'receipt.printed',
    audit: [{ action: 'receipt.print', entity: 'receipt', entity_id: r.id, detail: { member_id: r.member_id, folio: r.folio, copy, kind: copy === 1 ? 'ORIGINAL' : 'REIMPRESION', reversed: Boolean(r.reversed_by) } }]};
}
