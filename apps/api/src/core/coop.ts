/**
 * Puente entre los registros guardados y el motor coopasaportes del dominio:
 * préstamos con tabla real (MENSUAL_SALDO) y cuentas de ahorro de los socios.
 */
import type { CoopSettings, LoanDraw, LoanLedgerLine, SavingsMove } from '@coopasaportes/contracts';
import { cmBalance, cmDrawPeriod, cmEnsureThrough, cmPayoff, cmPlan, cmSchedule, cmStatus, type CmLoan, type CmPlanEvent, type CmPlanRow, type CmStatus } from '@coopasaportes/domain';
import { add, dec, m2, sub, ZERO } from '../util/money.js';
import type { Repo } from './repo.js';
import type { LoanRec } from './types.js';

export const DEFAULT_RULES: NonNullable<CoopSettings['coop_rules']> = {
  non_member_max_principal: '50000.00', guarantor_savings_pct: '0.60', member_only_from: '100000.00', payment_grace_days: 10, dividend_monthly_rate: '0.0125', income_basis: 'COBRADO'};
export const rulesOf = (repo: Repo): NonNullable<CoopSettings['coop_rules']> => repo.settings().coop_rules ?? DEFAULT_RULES;
export const graceDays = (repo: Repo): number => rulesOf(repo).payment_grace_days;

export const isCoop = (l: Pick<LoanRec, 'contract'>): boolean => l.contract?.basis === 'MENSUAL_SALDO';
export const monthlyRateOf = (l: LoanRec): string => dec(l.contract?.rate ?? '0').div(12).toFixed();

/* ───────── Préstamo entregado por partes (decisión del 4-dic-2026) ───────── */
/** Se entregó por partes: tiene entregas registradas (la primera es la del desembolso). Sin ellas se entregó completo. */
export const isPartial = (l: Pick<LoanRec, 'draws'>): boolean => Boolean(l.draws?.length);
/** Entregas vigentes (sin las anuladas), en orden. */
export const liveDraws = (l: Pick<LoanRec, 'draws'>): LoanDraw[] => (l.draws ?? []).filter((d) => !d.reversal).sort((a, b) => a.seq - b.seq);
/** Referencia de una entrega en la tabla real. */
export const drawRef = (d: Pick<LoanDraw, 'seq'>): string => `ENT-${d.seq}`;
/** Lo entregado: la suma de las entregas vigentes; si se entregó completo, el monto del préstamo. */
export const deliveredOf = (l: LoanRec): string => (isPartial(l) ? add(...liveDraws(l).map((d) => d.amount)) : m2(l.principal));
/** Lo que falta entregar (cero si se entregó completo, si se dejó de entregar o si el préstamo ya no está vigente). */
export function pendingDeliveryOf(l: LoanRec): string {
  if (!isPartial(l) || l.draws_closed || l.status !== 'DESEMBOLSADO') return ZERO;
  const p = sub(l.principal, deliveredOf(l));
  return dec(p).isNegative() ? ZERO : p;
}
/** Cada salida de dinero del préstamo (para los reportes de colocación): una por entrega, o el desembolso completo. */
export function placementsOf(l: LoanRec): { date: string; amount: string; seq: number }[] {
  if (!l.disbursement_date) return [];
  return isPartial(l) ? liveDraws(l).map((d) => ({ date: d.date, amount: m2(d.amount), seq: d.seq })) : [{ date: l.disbursement_date, amount: m2(l.principal), seq: 1 }];
}

export function cmOf(l: LoanRec): CmLoan {
  const sim = l.contract?.simulation;
  const draws = liveDraws(l);
  return {
    principal: draws[0]?.amount ?? l.principal, monthly_rate: monthlyRateOf(l), installments: l.installments,
    first_due_date: sim?.first_due_date ?? l.schedule[0]?.due_date ?? (l.disbursement_date as string), lines: (l.ledger ?? []) as CmLoan['lines'],
    ...(draws.length > 1 ? { draws: draws.slice(1).map((d) => ({ date: d.date, amount: d.amount, ref: drawRef(d) })) } : {})};
}
export const withLedger = (l: LoanRec, cm: CmLoan): LoanRec => ({ ...l, ledger: cm.lines as LoanLedgerLine[] });

export function coopSchedule(l: LoanRec) {
  const cm = cmOf(l);
  return l.schedule.length ? l.schedule : cmSchedule({ principal: cm.principal, monthlyRate: cm.monthly_rate, installments: cm.installments, firstDueDate: cm.first_due_date });
}

/** Plan de cuotas vigente (recalculado tras pagos mayores o menores) e historial de pagos hasta `asOf`. */
export function coopPlan(l: LoanRec, asOf: string): { rows: CmPlanRow[]; events: CmPlanEvent[] } {
  return cmPlan(cmOf(l), coopSchedule(l), asOf);
}

/** Resumen del préstamo a una fecha (las filas vencidas sin pago se calculan pero no se guardan). */
export function coopStatus(l: LoanRec, asOf: string, grace: number): CmStatus & { ledger: LoanLedgerLine[] } {
  const cm = cmOf(l);
  return { ...cmStatus(cm, coopSchedule(l), asOf, grace), ledger: cmEnsureThrough(cm, asOf).lines as LoanLedgerLine[] };
}

/** Lo que cancela el préstamo en `date` (cuotas vencidas en orden, ver cmPayoff). */
export function coopPayoff(l: LoanRec, date: string, grace: number) {
  return cmPayoff(cmOf(l), date, grace, coopSchedule(l));
}

/** Saldo de la tabla real a una fecha, tal como lo cuenta la directiva (filas aplicadas hasta esa fecha). */
export function coopBalanceAt(l: LoanRec, date: string): string {
  if (!l.disbursement_date || l.disbursement_date > date) return ZERO;
  const cm = cmOf(l);
  const lines = cmEnsureThrough(cm, date).lines;
  let bal = dec(cm.principal);
  let counted = 0;
  for (const line of lines) {
    // Una fila cuenta en la fecha de su último pago; sin pago, en su vencimiento (interés capitalizado).
    const eff = line.payments[line.payments.length - 1]?.date ?? line.due_date;
    if (eff > date) break;
    bal = dec(line.closing);
    counted = line.n;
  }
  // Entregas ya hechas en filas que todavía no cuentan: el dinero ya está en manos de la persona.
  for (const d of cm.draws ?? []) if (d.date <= date && cmDrawPeriod(cm, d.date) > counted) bal = bal.plus(d.amount);
  return bal.isNegative() ? ZERO : m2(bal);
}

/** Interés causado en (from, to]: filas cuya fecha de vencimiento cae en el rango. */
export function coopInterestBetween(l: LoanRec, from: string, to: string): string {
  if (!l.disbursement_date) return ZERO;
  return add(...cmEnsureThrough(cmOf(l), to).lines.filter((x) => x.due_date > from && x.due_date <= to).map((x) => x.interest));
}

/**
 * Interés COBRADO en (from, to]: de cada pago, la parte que cubrió interés de su período (en la fecha del pago).
 * Es el criterio de los informes de la directiva («interés pagado» por cliente).
 */
export function coopInterestCollected(l: LoanRec, from: string, to: string): string {
  if (!l.disbursement_date) return ZERO;
  let total = dec(0);
  for (const line of cmEnsureThrough(cmOf(l), to).lines) {
    let interestLeft = dec(line.interest);
    for (const p of [...line.payments].sort((a, b) => a.date.localeCompare(b.date))) {
      const toInterest = dec(p.amount).lt(interestLeft) ? dec(p.amount) : interestLeft;
      interestLeft = interestLeft.minus(toInterest);
      if (p.date > from && p.date <= to && toInterest.gt(0)) total = total.plus(toInterest);
    }
  }
  return m2(total);
}

export function coopBalanceNow(l: LoanRec): string {
  return cmBalance(cmOf(l));
}

/* ───────────────────────── Ahorro de los socios ───────────────────────── */

const SIGN: Record<SavingsMove['kind'], 1 | -1> = { APORTE: 1, DIVIDENDO: 1, aportaciones: 1, RETIRO: -1, RETIRO_aportaciones: -1 };
const REGULAR = new Set<SavingsMove['kind']>(['APORTE', 'DIVIDENDO', 'RETIRO']);
const signed = (m: SavingsMove): string => (SIGN[m.kind] > 0 ? m2(m.amount) : m2(dec(m.amount).neg()));

export interface SavingsBalances { regular: string; aportes: string; dividendos: string; retiros: string; aportaciones: string }

export function savingsBalances(moves: SavingsMove[], upTo?: string): SavingsBalances {
  const list = upTo ? moves.filter((m) => m.date <= upTo) : moves;
  const sum = (k: SavingsMove['kind'][]) => add(...list.filter((m) => k.includes(m.kind)).map((m) => m.amount));
  return {
    regular: add(...list.filter((m) => REGULAR.has(m.kind)).map(signed)),
    aportes: sum(['APORTE']), dividendos: sum(['DIVIDENDO']), retiros: sum(['RETIRO']),
    aportaciones: add(...list.filter((m) => !REGULAR.has(m.kind)).map(signed))};
}

/** Movimientos del ahorro regular con signo, para el dividendo diario. */
export function regularFlows(moves: SavingsMove[]): { date: string; amount: string; label: string }[] {
  return moves.filter((m) => REGULAR.has(m.kind)).map((m) => ({ date: m.date, amount: signed(m), label: m.kind === 'APORTE' ? 'Aporte' : m.kind === 'RETIRO' ? 'Retiro' : 'Dividendo capitalizado' }));
}

export function sortMoves(moves: SavingsMove[]): SavingsMove[] {
  return [...moves].sort((a, b) => a.date.localeCompare(b.date) || (a.kind === 'DIVIDENDO' ? 1 : 0) - (b.kind === 'DIVIDENDO' ? 1 : 0));
}
