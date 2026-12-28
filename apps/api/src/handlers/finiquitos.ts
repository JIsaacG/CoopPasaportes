/**
 * Certificado de finiquito: constancia de que un préstamo quedó cancelado por completo.
 *
 * Existe solo mientras el préstamo siga cancelado (`isSettled`): si se anula el recibo que lo canceló, el préstamo se reabre y el
 * certificado deja de emitirse y de verificarse. Lleva el sello de seguridad de la etapa FINIQUITO (core/seal.ts).
 * El socio o cliente lo descarga desde su portal; el personal, desde el detalle del préstamo.
 */
import type { ProductCode } from '@coopasaportes/contracts';
import type { ReadCtx } from '../core/executor.js';
import { deliveredOf } from '../core/coop.js';
import { isSettled, sealLoan, type LoanSeal } from '../core/seal.js';
import type { LoanRec } from '../core/types.js';
import { conflict } from '../errors.js';
import { add, gt, m2, ZERO } from '../util/money.js';

export type FiniquitoSummary = {
  loan_id: string; number: string; product_code: ProductCode; principal: string;
  disbursement_date: string | null; closed_at: string; closed_reason: string | null; refinanced_by_number: string | null;
};

export type FiniquitoDoc = FiniquitoSummary & {
  issued_on: string;
  product_name: string; installments: number; purpose: string;
  member: { code: string; name: string; kind: 'SOCIO' | 'CLIENTE'; doc_number: string };
  paid: { capital: string; interest: string; fees: string; late: string; total: string };
  seal: LoanSeal;
};

function refinancedByNumber(ctx: ReadCtx, loan: LoanRec): string | null {
  if (!loan.refinanced_by) return null;
  return ctx.repo.loans().find((l) => l.id === loan.refinanced_by)?.number ?? null;
}

export function finiquitoSummary(ctx: ReadCtx, loan: LoanRec): FiniquitoSummary {
  return {
    loan_id: loan.id, number: loan.number, product_code: loan.product_code, principal: deliveredOf(loan),
    disbursement_date: loan.disbursement_date, closed_at: loan.closed_at!, closed_reason: loan.closed_reason ?? null,
    refinanced_by_number: refinancedByNumber(ctx, loan)};
}

/** Préstamos cancelados de un afiliado, del más reciente al más antiguo. */
export function settledLoans(ctx: ReadCtx, memberId: string): LoanRec[] {
  return ctx.repo.loans().filter((l) => l.member_id === memberId && isSettled(l))
    .sort((a, b) => (b.closed_at ?? '').localeCompare(a.closed_at ?? ''));
}

/** Datos del certificado; el préstamo ya pasó el control de acceso de quien lo pide. */
export function finiquitoDoc(ctx: ReadCtx, secret: string, loan: LoanRec): FiniquitoDoc {
  if (!isSettled(loan)) throw conflict('LOAN_NOT_SETTLED', `El préstamo ${loan.number} no está cancelado: el certificado de finiquito se emite cuando queda pagado por completo.`);
  const m = ctx.repo.member(loan.member_id);
  const p = loan.paid;
  const nz = (v: string | undefined) => (v && gt(v, ZERO) ? m2(v) : ZERO);
  const paid = { capital: nz(p.capital), interest: nz(p.interest), fees: nz(p.fees), late: nz(p.late) };
  let productName: string = loan.product_code;
  try { productName = ctx.repo.product(loan.product_id).name; } catch { /* producto retirado o ausente: se usa el código */ }
  return {
    ...finiquitoSummary(ctx, loan),
    issued_on: ctx.today,
    product_name: productName, installments: loan.installments, purpose: loan.purpose,
    member: { code: m.code, name: `${m.first_names} ${m.last_names}`, kind: m.kind ?? 'SOCIO', doc_number: m.doc_number },
    paid: { ...paid, total: add(paid.capital, paid.interest, paid.fees, paid.late) },
    seal: sealLoan(secret, loan, 'FINIQUITO')};
}
