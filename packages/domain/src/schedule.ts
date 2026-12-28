import type { FeeLine, FeeRule, Frequency, InterestBasis, AmortMethod, ProductVersion, ScheduleRow, Simulation } from '@coopasaportes/contracts';
import { addMonthsKeepAnchor, daysBetween, lastDayOfMonth, parseDate, toIso } from './dates.js';
import { DomainError } from './errors.js';
import { computeFees } from './fees.js';
import { D, money, round2, type Dec } from './money.js';
import { sha256Hex } from './sha256.js';
import { cmSchedule } from './coopasaportes.js';

export const ALGORITHM_VERSION = 'coopasaportes-engine/1.0.0';

export type BuildParams = {
  principal: string; annualRate: string; basis: InterestBasis; method: AmortMethod; frequency: Frequency;
  installments: number; disbursementDate: string; firstDueDate: string; fees: FeeRule[];
};

const isEndOfMonthAnchor = (date: string): boolean => {
  const { y, m, d } = parseDate(date);
  return d >= 29 && d === lastDayOfMonth(y, m);
};

/** Fecha de vencimiento de la cuota con índice k (0 = primera; k negativo = ventanas anteriores, solo para prorrateo). */
function makeCalendar(frequency: Frequency, firstDue: string): (k: number) => string {
  const { y, m, d } = parseDate(firstDue);
  if (frequency === 'SINGLE') return () => firstDue;
  if (frequency === 'MONTHLY') {
    const eom = isEndOfMonthAnchor(firstDue);
    return (k) => addMonthsKeepAnchor(firstDue, k, d, eom);
  }
  if (d !== 15 && d !== lastDayOfMonth(y, m)) {
    throw new DomainError('INVALID_FIRST_DUE_DATE', 'En pago quincenal la primera fecha debe ser el día 15 o el último día del mes', { first_due_date: 'Debe ser día 15 o fin de mes' });
  }
  const pos0 = (y * 12 + m - 1) * 2 + (d === 15 ? 0 : 1);
  return (k) => {
    const pos = pos0 + k;
    const month = Math.floor(pos / 2);
    const ny = Math.floor(month / 12);
    const nm = (month % 12) + 1;
    return toIso(ny, nm, pos % 2 === 0 ? 15 : lastDayOfMonth(ny, nm));
  };
}

/** Factor de interés de cada cuota (SDD 8.3). */
function interestFactors(p: BuildParams, rate: Dec, dueAt: (k: number) => string): Dec[] {
  const n = p.installments;
  if (p.basis === 'ACT_365_FIXED') {
    return Array.from({ length: n }, (_, k) => {
      const start = k === 0 ? p.disbursementDate : dueAt(k - 1);
      return rate.mul(daysBetween(start, dueAt(k))).div(365);
    });
  }
  if (p.frequency === 'SINGLE') {
    throw new DomainError('BASIS_MISMATCH', 'El pago único requiere base ACT_365_FIXED');
  }
  const q = rate.div(p.frequency === 'MONTHLY' ? 12 : 24);
  let first = money(0);
  let end = dueAt(0);
  for (let j = 0; j > -1000; j--) {
    const start = dueAt(j - 1);
    if (daysBetween(start, p.disbursementDate) >= 0) {
      first = first.plus(q.mul(daysBetween(p.disbursementDate, end)).div(daysBetween(start, end)));
      break;
    }
    first = first.plus(q);
    end = start;
  }
  return [first, ...Array.from({ length: n - 1 }, () => q)];
}

export function buildSchedule(p: BuildParams): Simulation {
  const principal = money(p.principal);
  const rate = money(p.annualRate);
  const n = p.installments;
  if (principal.lte(0)) throw new DomainError('INVALID_PRINCIPAL', 'El monto debe ser mayor que cero', { principal: 'Debe ser mayor que cero' });
  if (rate.lt(0)) throw new DomainError('INVALID_RATE', 'La tasa no puede ser negativa');
  if (!Number.isInteger(n) || n < 1) throw new DomainError('INVALID_INSTALLMENTS', 'Número de cuotas inválido', { installments: 'Debe ser entero positivo' });
  if ((p.frequency === 'SINGLE' || p.method === 'BULLET') && n !== 1) {
    throw new DomainError('INVALID_INSTALLMENTS', 'El pago único admite exactamente una cuota', { installments: 'Debe ser 1' });
  }
  if (daysBetween(p.disbursementDate, p.firstDueDate) <= 0) {
    throw new DomainError('INVALID_FIRST_DUE_DATE', 'La primera fecha de pago debe ser posterior al desembolso', { first_due_date: 'Debe ser posterior al desembolso' });
  }

  if (p.basis === 'MENSUAL_SALDO') return buildCoopSimulation(p, principal, rate);
  const dueAt = makeCalendar(p.frequency, p.firstDueDate);
  const factors = interestFactors(p, rate, dueAt);

  let levelPayment = money(0);
  if (p.method === 'LEVEL_PAYMENT') {
    let disc = money(1);
    let sumInv = money(0);
    for (const f of factors) {
      disc = disc.mul(money(1).plus(f));
      sumInv = sumInv.plus(money(1).div(disc));
    }
    levelPayment = round2(principal.div(sumInv));
  }
  const baseCapital = round2(principal.div(n));

  const rows: ScheduleRow[] = [];
  let balance = principal;
  let totalInterest = money(0);
  let totalFees = money(0);
  let totalPay = money(0);

  for (let k = 0; k < n; k++) {
    const last = k === n - 1;
    const interest = round2(balance.mul(factors[k]!));
    let capital: Dec;
    if (last) capital = balance;
    else capital = p.method === 'LEVEL_PAYMENT' ? levelPayment.minus(interest) : baseCapital;
    if (capital.lte(0) || capital.gt(balance)) {
      throw new DomainError('INVALID_SCHEDULE', 'La combinación de monto, tasa y plazo genera un cronograma inválido (amortización no positiva)');
    }
    const rowFees = computeFees(p.fees, principal.toFixed(), balance.toFixed())
      .filter((f) => f.timing === 'PER_INSTALLMENT' || (last && f.timing === 'AT_MATURITY'))
      .reduce((s, f) => s.plus(f.amount), money(0));
    const payment = capital.plus(interest).plus(rowFees);
    const closing = balance.minus(capital);
    rows.push({
      n: k + 1, due_date: dueAt(k), opening_balance: balance.toFixed(2), capital: capital.toFixed(2),
      interest: interest.toFixed(2), fees: rowFees.toFixed(2), payment: payment.toFixed(2), closing_balance: closing.toFixed(2)});
    totalInterest = totalInterest.plus(interest);
    totalFees = totalFees.plus(rowFees);
    totalPay = totalPay.plus(payment);
    balance = closing;
  }

  const upfront: FeeLine[] = computeFees(p.fees, principal.toFixed()).filter((f) => f.timing === 'DEDUCTED_AT_DISBURSEMENT');
  const upfrontTotal = upfront.reduce((s, f) => s.plus(f.amount), money(0));
  const net = principal.minus(upfrontTotal);
  if (net.lte(0)) throw new DomainError('FEES_EXCEED_PRINCIPAL', 'Los gastos deducidos superan o igualan el monto del préstamo');

  const sim: Simulation = {
    principal: principal.toFixed(2), annual_nominal_rate: rate.toFixed(), basis: p.basis, method: p.method, frequency: p.frequency,
    installments: n, first_due_date: p.firstDueDate, disbursement_date: p.disbursementDate, rows,
    total_interest: totalInterest.toFixed(2),
    // total_fees incluye los deducidos al desembolso; total_to_pay es la suma de las cuotas (sin esos gastos, ya retenidos).
    total_fees: totalFees.plus(upfrontTotal).toFixed(2),
    total_to_pay: totalPay.toFixed(2),
    fees_at_disbursement: upfront, net_disbursed: net.toFixed(2),
    schedule_hash: '', algorithm_version: ALGORITHM_VERSION};
  sim.schedule_hash = scheduleHash(sim);
  return sim;
}

/** Método coopasaportes: tabla del pagaré con cuota nivelada a tasa mensual = anual / 12, sin gastos deducidos. */
function buildCoopSimulation(p: BuildParams, principal: ReturnType<typeof money>, rate: ReturnType<typeof money>): Simulation {
  const rows = cmSchedule({ principal: principal.toFixed(2), monthlyRate: rate.div(12).toFixed(), installments: p.installments, firstDueDate: p.firstDueDate });
  const sum = (k: 'interest' | 'payment') => rows.reduce((s, r) => s.plus(r[k]), money(0)).toFixed(2);
  const sim: Simulation = {
    principal: principal.toFixed(2), annual_nominal_rate: rate.toFixed(), basis: p.basis, method: p.method, frequency: p.frequency,
    installments: p.installments, first_due_date: p.firstDueDate, disbursement_date: p.disbursementDate, rows,
    total_interest: sum('interest'), total_fees: '0.00', total_to_pay: sum('payment'), fees_at_disbursement: [], net_disbursed: principal.toFixed(2),
    schedule_hash: '', algorithm_version: ALGORITHM_VERSION};
  sim.schedule_hash = scheduleHash(sim);
  return sim;
}

/** Hash determinista del cronograma y sus condiciones (SHA-256 hex). */
export function scheduleHash(s: Simulation): string {
  const head = [s.algorithm_version, s.principal, s.annual_nominal_rate, s.basis, s.method, s.frequency, s.installments, s.disbursement_date, s.first_due_date, s.net_disbursed];
  const fees = s.fees_at_disbursement.map((f) => `${f.code}=${f.amount}`);
  const rows = s.rows.map((r) => [r.n, r.due_date, r.opening_balance, r.capital, r.interest, r.fees, r.payment, r.closing_balance].join(','));
  return sha256Hex([head.join('|'), fees.join(';'), rows.join('\n')].join('\n'));
}

function defaultFirstDue(product: ProductVersion, disbursementDate: string): string {
  if (product.repayment_frequency === 'SINGLE') {
    if (!product.campaign) throw new DomainError('FIRST_DUE_REQUIRED', 'Indique la fecha de vencimiento', { first_due_date: 'Requerida' });
    return product.campaign.final_due_date;
  }
  if (product.repayment_frequency === 'MONTHLY') {
    return addMonthsKeepAnchor(disbursementDate, 1, parseDate(disbursementDate).d, isEndOfMonthAnchor(disbursementDate));
  }
  const { y, m, d } = parseDate(disbursementDate);
  if (d < 15) return toIso(y, m, 15);
  if (d < lastDayOfMonth(y, m)) return toIso(y, m, lastDayOfMonth(y, m));
  return toIso(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 15);
}

export function simulate(
  product: ProductVersion,
  i: { principal: string; installments?: number; disbursementDate: string; firstDueDate?: string; rateOverride?: string },
): Simulation {
  const rate = i.rateOverride ?? product.annual_nominal_rate;
  if (rate == null) throw new DomainError('PRODUCT_RATE_MISSING', 'Tasa de interés pendiente de configurar');
  const { minimum_principal: minP, maximum_principal: maxP, minimum_installments: minN, maximum_installments: maxN } = product;
  if (minP == null || maxP == null || minN == null || maxN == null) {
    throw new DomainError('PRODUCT_LIMITS_MISSING', 'El producto no tiene límites de monto o plazo configurados');
  }
  const principal = money(i.principal);
  if (principal.lt(minP) || principal.gt(maxP)) {
    throw new DomainError('PRINCIPAL_OUT_OF_RANGE', `El monto debe estar entre ${minP} y ${maxP}`, { principal: `Entre ${minP} y ${maxP}` });
  }
  const n = product.repayment_frequency === 'SINGLE' ? 1 : (i.installments ?? minN);
  if (!Number.isInteger(n) || n < minN || n > maxN) {
    if (product.repayment_frequency !== 'SINGLE' || n !== 1) {
      throw new DomainError('INSTALLMENTS_OUT_OF_RANGE', `El plazo debe estar entre ${minN} y ${maxN} cuotas`, { installments: `Entre ${minN} y ${maxN}` });
    }
  }
  return buildSchedule({
    principal: i.principal, annualRate: rate, basis: product.interest_basis, method: product.amortization_method,
    frequency: product.repayment_frequency, installments: n, disbursementDate: i.disbursementDate,
    firstDueDate: i.firstDueDate ?? defaultFirstDue(product, i.disbursementDate), fees: product.fees});
}
