import type { InterestBasis } from '@coopasaportes/contracts';
import { DomainError } from './errors.js';
import { daysBetween } from './dates.js';
import { D, money, round2, type Dec } from './money.js';

type AccrueArgs = { outstandingPrincipal: string; from: string; to: string; annualRate: string; basis: InterestBasis; periodDays?: number };

/** Interés exacto (sin redondear) del tramo [from, to). PERIODIC_PRORATA asume período mensual: tasa/12 × días/periodDays (def. 30). */
export function accrueInterestExact(a: AccrueArgs): Dec {
  const days = daysBetween(a.from, a.to);
  if (days < 0) throw new DomainError('INVALID_RANGE', 'La fecha final es anterior a la inicial');
  const base = money(a.outstandingPrincipal).mul(money(a.annualRate));
  return a.basis === 'ACT_365_FIXED' ? base.mul(days).div(365) : base.div(12).mul(days).div(a.periodDays ?? 30);
}

export function accrueInterest(a: AccrueArgs): string {
  return round2(accrueInterestExact(a)).toFixed(2);
}

/** Mora simple ACT/365 sobre capital vencido; la gracia no se recupera retroactivamente. */
export function lateInterest(a: { overduePrincipal: string; dueDate: string; asOf: string; graceDays: number; annualRate: string }): string {
  const days = Math.max(0, daysBetween(a.dueDate, a.asOf) - a.graceDays);
  const principal = money(a.overduePrincipal);
  if (days === 0 || principal.lte(0)) return '0.00';
  return round2(principal.mul(money(a.annualRate)).mul(days).div(365)).toFixed(2);
}

type Parts = { fees: string; late: string; interest: string; capital: string };

/** Orden de imputación: gastos → mora → interés → capital. El sobrante se devuelve como `excess`. */
export function allocatePayment(a: { amount: string; due: Parts }): Parts & { excess: string } {
  let rest = money(a.amount);
  if (rest.lt(0)) throw new DomainError('INVALID_AMOUNT', 'El monto no puede ser negativo');
  const out = {} as Parts;
  for (const k of ['fees', 'late', 'interest', 'capital'] as const) {
    const due = money(a.due[k]);
    if (due.lt(0)) throw new DomainError('INVALID_AMOUNT', `Importe exigible negativo: ${k}`);
    const applied = D.min(rest, due);
    out[k] = round2(applied).toFixed(2);
    rest = rest.minus(applied);
  }
  return { ...out, excess: round2(rest).toFixed(2) };
}

const fmt2 = (v: string): string => round2(money(v)).toFixed(2);

/** Liquidación anticipada: capital + lo devengado + gastos + mora. No incluye intereses futuros. */
export function payoffQuote(a: { principalOutstanding: string; accruedInterest: string; dueFees: string; lateDue: string }): { total: string; parts: Record<string, string> } {
  const parts = {
    principal: fmt2(a.principalOutstanding),
    interest: fmt2(a.accruedInterest),
    fees: fmt2(a.dueFees),
    late: fmt2(a.lateDue)};
  const total = Object.values(parts).reduce((s, v) => s.plus(v), money(0));
  return { total: total.toFixed(2), parts };
}
