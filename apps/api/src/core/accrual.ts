import { accrueInterest, lateInterest } from '@coopasaportes/domain';
import type { ScheduleRow } from '@coopasaportes/contracts';
import type { LoanRec } from './types.js';
import { addDays, daysBetween } from '../util/dates.js';
import { add, dec, gt, m2, max0, sub, ZERO } from '../util/money.js';
import { isCoop } from './coop.js';

export interface AccrualResult { loan: LoanRec; interest: string; late: string }

/** Capital impago por cuota: los pagos de capital se aplican a las cuotas más antiguas primero. */
export function unpaidByInstallment(rows: ScheduleRow[], paidCapital: string): string[] {
  let remaining = dec(paidCapital);
  return rows.map((r) => {
    const applied = remaining.lt(r.capital) ? remaining : dec(r.capital);
    remaining = remaining.minus(applied);
    return m2(dec(r.capital).minus(applied));
  });
}

const periodsPerYear = (f: string): number | null => (f === 'MONTHLY' ? 12 : f === 'BIWEEKLY' ? 24 : null);

/**
 * Devengo idempotente hasta `date` (intervalos [desde, hasta)). Devuelve el préstamo actualizado (copia) y los deltas.
 * Si `date` <= `accrual.through`, no hace nada. El interés ordinario se detiene en el vencimiento final;
 * la mora (simple ACT/365 sobre capital vencido) continúa. Si la mora está activa y no hay concurrencia,
 * el capital vencido sale de la base del interés ordinario.
 */
export function accrueLoanThrough(loan: LoanRec, date: string): AccrualResult {
  const c = loan.contract;
  // Los préstamos coopasaportes causan interés por período en su tabla real (core/coop.ts), no por devengo diario.
  if (isCoop(loan)) return { loan, interest: ZERO, late: ZERO };
  const start = loan.accrual.through ?? loan.disbursement_date;
  if (loan.status !== 'DESEMBOLSADO' || !c || !start || date <= start) return { loan, interest: ZERO, late: ZERO };

  const rows = loan.schedule;
  const lastDue = rows[rows.length - 1]?.due_date ?? start;
  const late = c.late_interest;
  const lateOn = late.enabled && late.annual_nominal_rate !== null;
  const grace = late.grace_days ?? 0;
  const concurrent = late.allow_concurrent_ordinary_interest;
  const unpaid = unpaidByInstallment(rows, loan.paid.capital);
  const outstanding = sub(loan.principal, loan.paid.capital);

  const marks = new Set<string>([start, date]);
  for (const r of rows) {
    for (const d of [r.due_date, addDays(r.due_date, grace)]) if (d > start && d < date) marks.add(d);
  }
  const points = [...marks].sort();

  let interest = dec(0);
  let lateAcc = dec(0);
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i] as string;
    const b = points[i + 1] as string;
    let overdue = dec(0);
    rows.forEach((r, idx) => {
      const u = unpaid[idx] ?? ZERO;
      if (lateOn && gt(u, ZERO) && addDays(r.due_date, grace) <= a) {
        overdue = overdue.plus(u);
        lateAcc = lateAcc.plus(lateInterest({ overduePrincipal: u, dueDate: a, asOf: b, graceDays: 0, annualRate: late.annual_nominal_rate as string }));
      }
    });
    if (a >= lastDue) continue;
    const base = lateOn && !concurrent ? max0(sub(outstanding, overdue.toFixed(2))) : outstanding;
    if (!gt(base, ZERO)) continue;
    const ppy = periodsPerYear(c.frequency);
    if (c.basis === 'PERIODIC_PRORATA' && ppy) {
      const idx = rows.findIndex((r) => r.due_date >= b);
      const row = rows[idx < 0 ? rows.length - 1 : idx] as ScheduleRow;
      const prev = idx > 0 ? (rows[idx - 1] as ScheduleRow).due_date : (loan.disbursement_date as string);
      const periodDays = Math.max(1, daysBetween(prev, row.due_date));
      interest = interest.plus(dec(base).times(c.rate).div(ppy).times(daysBetween(a, b)).div(periodDays).toDecimalPlaces(2));
    } else {
      interest = interest.plus(accrueInterest({ outstandingPrincipal: base, from: a, to: b, annualRate: c.rate, basis: c.basis }));
    }
  }

  const di = m2(interest);
  const dl = m2(lateAcc);
  const next: LoanRec = {
    ...loan,
    accrual: { through: date, interest_accrued: add(loan.accrual.interest_accrued, di), late_accrued: add(loan.accrual.late_accrued, dl) }};
  return { loan: next, interest: di, late: dl };
}

export interface Dues { fees: string; late: string; interest: string; capital: string; outstanding: string }

/** Exigible a `date` (el préstamo debe estar devengado hasta esa fecha). */
export function loanDues(loan: LoanRec, date: string): Dues {
  const due = (pick: (r: ScheduleRow) => string): string => add(...loan.schedule.filter((r) => r.due_date <= date).map(pick));
  const outstanding = sub(loan.principal, loan.paid.capital);
  const capitalDue = max0(sub(due((r) => r.capital), loan.paid.capital));
  return {
    fees: max0(sub(due((r) => r.fees), loan.paid.fees)),
    late: max0(sub(loan.accrual.late_accrued, loan.paid.late)),
    interest: max0(sub(loan.accrual.interest_accrued, loan.paid.interest)),
    capital: dec(capitalDue).gt(outstanding) ? outstanding : capitalDue,
    outstanding};
}

export function overdueDays(loan: LoanRec, date: string): number {
  const grace = loan.contract?.late_interest.enabled ? (loan.contract.late_interest.grace_days ?? 0) : 0;
  const unpaid = unpaidByInstallment(loan.schedule, loan.paid.capital);
  let worst = 0;
  loan.schedule.forEach((r, i) => {
    if (gt(unpaid[i] ?? ZERO, ZERO) && r.due_date < date) worst = Math.max(worst, Math.max(0, daysBetween(r.due_date, date) - grace));
  });
  return worst;
}

export function nextDue(loan: LoanRec, date: string): { due_date: string; payment: string } | null {
  const unpaid = unpaidByInstallment(loan.schedule, loan.paid.capital);
  const i = loan.schedule.findIndex((r, idx) => r.due_date >= date && gt(unpaid[idx] ?? ZERO, ZERO));
  const r = loan.schedule[i];
  return r ? { due_date: r.due_date, payment: r.payment } : null;
}
