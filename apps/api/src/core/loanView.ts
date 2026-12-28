import type { CalendarRow, LoanLedgerLine, ScheduleRow } from '@coopasaportes/contracts';
import type { CmPlanEvent, CmPlanRow } from '@coopasaportes/domain';
import type { LoanRec } from './types.js';
import { accrueLoanThrough, loanDues, nextDue, overdueDays, unpaidByInstallment, type Dues } from './accrual.js';
import { coopBalanceNow, coopPlan, coopStatus, DEFAULT_RULES, deliveredOf, isCoop, isPartial, pendingDeliveryOf } from './coop.js';
import { daysBetween } from '../util/dates.js';
import { add, dec, gt, m2, ZERO } from '../util/money.js';

export interface LoanSummary extends Dues {
  as_of: string;
  total_due: string;
  overdue_days: number;
  next_due: { due_date: string; payment: string } | null;
  /** Cuotas del calendario: cuántas quedan por pagar de cuántas (p. ej. 3 de 10). */
  installments: { remaining: number; total: number };
  /** Solo préstamos coopasaportes: lo necesario para cancelar hoy y cuotas atrasadas. */
  coop?: { payoff: string; arrears: string; overdue_installments: number; paid_total: string; interest_total: string; oldest_due: { n: number; due_date: string; amount: string } | null };
}
/** coopasaportes: `plan` es la tabla de amortización vigente (marcada y recalculada con los pagos); `payments`, el historial de pagos. */
/** `delivery`: préstamo entregado por partes, lo aprobado, lo entregado y lo que falta entregar. */
export type LoanView = LoanRec & { summary: LoanSummary | null; plan?: CmPlanRow[]; payments?: CmPlanEvent[]; delivery?: { approved: string; delivered: string; pending: string } };

/** Devengo transitorio (no persistido) hasta `asOf` para consultas. */
export function summarize(loan: LoanRec, asOf: string, grace = DEFAULT_RULES.payment_grace_days): LoanSummary | null {
  if (loan.status !== 'DESEMBOLSADO') return null;
  const cal = paymentCalendar(loan, asOf, grace);
  const installments = { remaining: cal.filter((r) => r.status !== 'PAGADA').length, total: cal.length };
  if (isCoop(loan)) {
    const s = coopStatus(loan, asOf, grace);
    return {
      as_of: asOf, fees: ZERO, late: ZERO, interest: ZERO, capital: s.arrears, outstanding: s.balance, total_due: s.arrears,
      overdue_days: s.overdue_days, installments, next_due: s.next_due ? { due_date: s.next_due.due_date, payment: s.next_due.payment } : null,
      coop: { payoff: s.payoff, arrears: s.arrears, overdue_installments: s.overdue_installments, paid_total: s.paid_total, interest_total: s.interest_total, oldest_due: s.oldest_due }};
  }
  const { loan: l } = accrueLoanThrough(loan, asOf);
  const d = loanDues(l, asOf);
  return {
    as_of: asOf, ...d,
    total_due: add(d.fees, d.late, d.interest, d.capital),
    overdue_days: overdueDays(l, asOf),
    next_due: nextDue(l, asOf),
    installments};
}

/** Vista de consulta: en préstamos coopasaportes incluye las filas vencidas sin pago (interés capitalizado) hasta `asOf`. */
export function loanView(loan: LoanRec, asOf: string, grace = DEFAULT_RULES.payment_grace_days): LoanView {
  if (isCoop(loan) && loan.schedule.length) {
    const { rows, events } = coopPlan(loan, asOf);
    const ledger = loan.status === 'DESEMBOLSADO' ? coopStatus(loan, asOf, grace).ledger as LoanLedgerLine[] : loan.ledger;
    const delivery = isPartial(loan) ? { delivery: { approved: m2(loan.principal), delivered: deliveredOf(loan), pending: pendingDeliveryOf(loan) } } : {};
    return { ...loan, ...(ledger ? { ledger } : {}), plan: rows, payments: events, summary: summarize(loan, asOf, grace), ...delivery };
  }
  return { ...loan, summary: summarize(loan, asOf, grace) };
}

export const isActiveStatus = (s: string): boolean => ['SOLICITADO', 'EN_REVISION', 'APROBADO', 'DESEMBOLSADO'].includes(s);
export const exposure = (loans: LoanRec[]): string => add(...loans.filter((l) => l.status === 'DESEMBOLSADO').map((l) => (isCoop(l) ? coopBalanceNow(l) : dec(l.principal).minus(l.paid.capital))));
/**
 * Calendario de pagos con el estado de cada cuota a `asOf`.
 * coopasaportes: según el plan vigente (cuotas atendidas y recalculadas tras pagos mayores o menores, ver cmPlan).
 * Otros: una cuota está pagada cuando su abono a capital quedó cubierto (mismo criterio que los días de atraso).
 */
export function paymentCalendar(loan: LoanRec, asOf: string, grace: number): CalendarRow[] {
  if (loan.status !== 'DESEMBOLSADO') return [];
  let rows: ScheduleRow[] = loan.schedule;
  let covered: { paid: boolean; partial: boolean }[];
  if (isCoop(loan)) {
    const settled = coopStatus(loan, asOf, grace).settled;
    const plan = coopPlan(loan, asOf).rows;
    rows = plan;
    covered = plan.map((r) => ({ paid: settled || r.closed, partial: !r.closed && gt(r.credited, ZERO) }));
  } else {
    const unpaid = unpaidByInstallment(rows, loan.paid.capital);
    covered = rows.map((r, i) => {
      const u = unpaid[i] ?? ZERO;
      return { paid: !gt(u, ZERO), partial: gt(u, ZERO) && gt(r.capital, u) };
    });
  }
  let nextMarked = false;
  return rows.map((r, i) => {
    const c = covered[i] ?? { paid: false, partial: false };
    const base = { n: r.n, due_date: r.due_date, payment: r.payment, partial: c.partial, days_late: 0 };
    if (c.paid) return { ...base, status: 'PAGADA' as const };
    const d = daysBetween(r.due_date, asOf);
    // Los días de atraso se cuentan igual que en el resumen del préstamo: coopasaportes desde el vencimiento; los demás, después de la gracia.
    if (d > grace) return { ...base, status: 'VENCIDA' as const, days_late: isCoop(loan) ? d : d - grace };
    if (d > 0) return { ...base, status: 'EN_GRACIA' as const, days_late: d };
    if (!nextMarked) { nextMarked = true; return { ...base, status: 'PROXIMA' as const }; }
    return { ...base, status: c.partial ? 'PARCIAL' as const : 'PENDIENTE' as const };
  });
}
