/**
 * Motor de coopasaportes (reglas del reglamento en la práctica, ver docs/ANALISIS_coopasaportes.md).
 *
 * Préstamo — «saldo vivo mensual»:
 *   - Cada período (mes) causa interés = saldo al inicio del período × tasa mensual, sin importar el día en que se pague.
 *   - Lo pagado en el período va primero al interés y lo demás a capital; si se paga menos que el interés, la diferencia
 *     se suma al saldo (interés capitalizado). saldo_final = saldo_inicial + interés − pagado.
 *   - Un pago se asigna al mes en curso: el primer período cuyo vencimiento (más los días de gracia) no ha pasado; con el
 *     pagaré ya vencido, el último mes que venció. Los meses vencidos sin pago se quedan con su interés capitalizado: un pago
 *     tardío no los vuelve a calcular (decisión del 2-dic-2026: no se pierde el interés de los días sin pagar). Ver cmPeriodFor.
 *   - Para cancelar el préstamo se cobra lo que se debe al mes en curso: el saldo vivo más el interés completo de ese mes
 *     (con el pagaré vencido, el saldo vivo del último mes vencido; cada vencimiento sin pago agrega su mes).
 *   - La tabla teórica (la del pagaré) es de cuota nivelada; sirve para medir el atraso.
 *   - Préstamo entregado por partes (decisión del 4-dic-2026, falta de capital): se aprueba el monto completo, se entrega
 *     una parte y el resto cuando haya dinero. El plazo se fija al principio y todo se calcula sobre lo entregado: `principal`
 *     es la primera entrega y cada entrega posterior (`draws`) suma al saldo desde su día. En el mes de la entrega se cobra
 *     su interés por días (monto × tasa/30 × días hasta el vencimiento, como mucho un mes) y desde el mes siguiente el mes
 *     completo; en el pagaré, la cuota de los meses que faltan se recalcula con el saldo nuevo (la fecha final no cambia).
 *
 * Dividendos — interés simple diario sobre lo aportado, ajustado a la utilidad real del período:
 *   teórico = saldo_inicial × (tasa/30) × días_del_período + Σ aporte × (tasa/30) × días_hasta_el_cierre
 *   real    = teórico × (utilidad / Σ teóricos)   solo si la suma teórica supera la utilidad.
 */
import type { ScheduleRow } from '@coopasaportes/contracts';
import { addMonthsKeepAnchor, daysBetween, parseDate } from './dates.js';
import { DomainError } from './errors.js';
import { money, round2, type Dec } from './money.js';

export type CmSource = 'IMPORTADO' | 'SISTEMA';
export interface CmPayment { date: string; amount: string; ref: string }
/** Una fila de la tabla real del préstamo (lo que de verdad pasó en ese período). */
export interface CmLine {
  n: number;
  due_date: string;
  opening: string;
  interest: string;
  paid: string;
  /** Abono a capital del período; negativo cuando el interés no pagado se capitalizó. */
  capital: string;
  closing: string;
  payments: CmPayment[];
  note: string;
  source: CmSource;
  /** Lo entregado en este período (préstamo entregado por partes); sin la clave, nada. Ya está sumado en `closing`. */
  drawn?: string;
}
/** Una entrega posterior a la primera (préstamo entregado por partes). */
export interface CmDraw { date: string; amount: string; ref: string }
export interface CmLoan {
  /** Lo que se entregó al desembolsar (en un préstamo entregado por partes, solo la primera entrega). */
  principal: string;
  /** Tasa mensual como fracción ("0.0125" = 1.25 %). */
  monthly_rate: string;
  installments: number;
  first_due_date: string;
  lines: CmLine[];
  /** Entregas posteriores a la primera, en orden de fecha. */
  draws?: CmDraw[];
}

const f2 = (d: Dec): string => round2(d).toFixed(2);
const anchorOf = (firstDue: string): number => parseDate(firstDue).d;

export function cmDueDate(firstDue: string, index: number): string {
  return addMonthsKeepAnchor(firstDue, index, anchorOf(firstDue), false);
}

/** Cuota nivelada: P / ((1 − (1 + i)^−n) / i). Con tasa 0, P / n. */
export function cmCuota(principal: string, monthlyRate: string, n: number): string {
  const p = money(principal);
  const i = money(monthlyRate);
  if (n < 1) throw new DomainError('INVALID_INSTALLMENTS', 'Número de cuotas inválido');
  if (i.isZero()) return f2(p.div(n));
  const factor = money(1).minus(money(1).plus(i).pow(-n)).div(i);
  return f2(p.div(factor));
}

/** Tabla teórica del pagaré (cuota nivelada, interés = saldo × tasa, la última cuota cierra en cero). */
export function cmSchedule(a: { principal: string; monthlyRate: string; installments: number; firstDueDate: string }): ScheduleRow[] {
  const cuota = money(cmCuota(a.principal, a.monthlyRate, a.installments));
  const i = money(a.monthlyRate);
  let bal = money(a.principal);
  const rows: ScheduleRow[] = [];
  for (let k = 0; k < a.installments; k++) {
    const last = k === a.installments - 1;
    const interest = round2(bal.mul(i));
    const capital = last ? bal : cuota.minus(interest);
    const closing = bal.minus(capital);
    rows.push({
      n: k + 1, due_date: cmDueDate(a.firstDueDate, k), opening_balance: f2(bal), capital: f2(capital), interest: f2(interest), fees: '0.00',
      payment: f2(capital.plus(interest)), closing_balance: f2(closing)});
    bal = closing;
  }
  return rows;
}

export function cmBalance(loan: CmLoan): string {
  const last = loan.lines[loan.lines.length - 1];
  return last ? last.closing : money(loan.principal).toFixed(2);
}

/**
 * Período de una entrega hecha en `date`: el primero cuyo vencimiento no ha pasado. La entrega del mismo día del vencimiento
 * queda en ese período sin días de interés (empieza a pagar interés completo el mes siguiente).
 */
export function cmDrawPeriod(loan: Pick<CmLoan, 'first_due_date'>, date: string): number {
  let n = 1;
  while (cmDueDate(loan.first_due_date, n - 1) < date) n++;
  return n;
}

/** Entregas del período `n` con su interés: monto × tasa/30 × días que la persona tuvo el dinero en ese período (hasta 30). */
function drawsOf(loan: CmLoan, n: number): { date: string; amount: Dec; interest: Dec }[] {
  const daily = money(loan.monthly_rate).div(30);
  const due = cmDueDate(loan.first_due_date, n - 1);
  return (loan.draws ?? []).filter((d) => cmDrawPeriod(loan, d.date) === n).map((d) => {
    const days = Math.min(30, Math.max(0, daysBetween(d.date, due)));
    return { date: d.date, amount: money(d.amount), interest: round2(money(d.amount).mul(daily).mul(days)) };
  });
}
function drawTotals(loan: CmLoan, n: number): { drawn: Dec; interest: Dec } {
  return drawsOf(loan, n).reduce((s, d) => ({ drawn: s.drawn.plus(d.amount), interest: s.interest.plus(d.interest) }), { drawn: money(0), interest: money(0) });
}
/** La fila con las entregas de su período: su interés propio más el de las entregas, y lo entregado. */
function withDraws(line: CmLine, base: Dec, t: { drawn: Dec; interest: Dec }): CmLine {
  const { drawn: _old, ...rest } = line;
  return settle({ ...rest, interest: f2(base.plus(t.interest)), ...(t.drawn.gt(0) ? { drawn: f2(t.drawn) } : {}) });
}

function newLine(loan: CmLoan, n: number, opening: Dec): CmLine {
  const extra = drawTotals(loan, n);
  const interest = round2(opening.mul(money(loan.monthly_rate))).plus(extra.interest);
  return {
    n, due_date: cmDueDate(loan.first_due_date, n - 1), opening: f2(opening), interest: f2(interest), paid: '0.00',
    capital: f2(interest.neg()), closing: f2(opening.plus(interest).plus(extra.drawn)), payments: [], note: '', source: 'SISTEMA',
    ...(extra.drawn.gt(0) ? { drawn: f2(extra.drawn) } : {})};
}

/** Recalcula los totales de una fila a partir de su saldo inicial, interés, entregas y pagos. */
function settle(line: CmLine): CmLine {
  const paid = line.payments.reduce((s, p) => s.plus(p.amount), money(0));
  const interest = money(line.interest);
  return { ...line, paid: f2(paid), capital: f2(paid.minus(interest)), closing: f2(money(line.opening).plus(interest).plus(line.drawn ?? 0).minus(paid)) };
}

/**
 * Agrega las filas de los períodos vencidos hasta `asOf` (sin pago: el interés se capitaliza) y las de los períodos con
 * entregas hechas hasta `asOf` (el saldo sube desde ese día). No modifica la entrada.
 */
export function cmEnsureThrough(loan: CmLoan, asOf: string, uptoPeriod = 0): CmLoan {
  const lines = [...loan.lines];
  let n = lines.length ? lines[lines.length - 1]!.n : 0;
  let opening = money(cmBalance(loan));
  const drawUpto = (loan.draws ?? []).filter((d) => d.date <= asOf).reduce((m, d) => Math.max(m, cmDrawPeriod(loan, d.date)), 0);
  while (true) {
    const next = n + 1;
    const due = cmDueDate(loan.first_due_date, next - 1);
    if (!(due <= asOf || next <= uptoPeriod || next <= drawUpto)) break;
    if (opening.lte(0) && next > drawUpto) break;
    const line = newLine(loan, next, opening);
    lines.push(line);
    opening = money(line.closing);
    n = next;
  }
  return { ...loan, lines };
}

/**
 * Período al que se aplica un pago hecho en `date` (el mes en curso), sin retroceder a uno ya cerrado:
 *   - Dentro del plazo del pagaré, el primero cuyo vencimiento + gracia no pasó (como siempre: dentro de la gracia, la cuota
 *     que acaba de vencer; después, la del mes siguiente, con su interés completo).
 *   - Con el pagaré vencido, el último mes que ya venció: no se adelanta el interés del mes siguiente; cada vencimiento sin
 *     pago agrega su mes.
 * Los meses vencidos sin pago se quedan como están, con su interés capitalizado (como en las tablas de la directiva), aunque
 * el pago llegue tarde: el pago no los vuelve a calcular. En el pagaré, el pago cubre primero las cuotas atrasadas (cmPlan).
 */
export function cmPeriodFor(loan: CmLoan, date: string, graceDays: number): number {
  let n = 1;
  while (daysBetween(cmDueDate(loan.first_due_date, n - 1), date) > graceDays) n++;
  const lastPaid = cmLastPaidPeriod(loan);
  if (n > loan.installments) {
    let m = n;
    while (m > 1 && cmDueDate(loan.first_due_date, m - 1) > date) m--;
    return Math.max(m, lastPaid || 1);
  }
  return Math.max(n, lastPaid || 1);
}

/** Último período con pagos (o importado); 0 si ninguno. */
function cmLastPaidPeriod(loan: CmLoan): number {
  const last = [...loan.lines].reverse().find((l) => l.payments.length > 0 || l.source === 'IMPORTADO');
  return last ? last.n : 0;
}

/** Primer período que todavía admite pagos: el último con pagos (o importado); los anteriores ya quedaron cerrados. */
export function cmFirstOpenPeriod(loan: CmLoan): number {
  return cmLastPaidPeriod(loan) || 1;
}

/** Lo que falta en una fila para cancelar el préstamo en ese período (saldo + interés + entregado − pagado). */
function linePending(l: CmLine): Dec {
  const p = money(l.opening).plus(l.interest).plus(l.drawn ?? 0).minus(l.paid);
  return p.lt(0) ? money(0) : p;
}

/**
 * Vuelve a calcular las filas sin pagos que siguen a la fila `from` con el saldo que de verdad quedó (sin pago, el
 * interés se capitaliza; con sus entregas, si las hay). Las que quedan sin saldo y sin entregas salen de la tabla.
 */
function rebaseAfter(lines: CmLine[], from: number, loan: CmLoan): CmLine[] {
  const out = lines.slice(0, from + 1);
  for (const l of lines.slice(from + 1)) {
    if (l.payments.length > 0 || l.source !== 'SISTEMA') throw new DomainError('PERIOD_CLOSED', `La cuota ${l.n} ya tiene pagos registrados`);
    const opening = money(out[out.length - 1]!.closing);
    const fresh = newLine(loan, l.n, opening);
    if (opening.lte('0.004') && !fresh.drawn) break;
    const { drawn: _old, ...rest } = l;
    out.push({ ...rest, opening: fresh.opening, interest: fresh.interest, paid: '0.00', capital: fresh.capital, closing: fresh.closing, ...(fresh.drawn ? { drawn: fresh.drawn } : {}) });
  }
  return out;
}

/** Lo que falta de las cuotas del plan vigente hasta la cuota `n` (las atrasadas no atendidas más la cuota `n`). */
function planNeed(loan: CmLoan, schedule: ScheduleRow[], n: number): Dec {
  const need = cmPlan(loan, schedule).rows.filter((r) => r.n <= n && !r.closed).reduce((s, r) => s.plus(money(r.payment).minus(r.credited)), money(0));
  return need.lt(0) ? money(0) : need;
}

/** Una parte del pago: la cuota (fila de la tabla real) a la que fue y cuánto a interés y a capital. */
export interface CmPart { period: number; amount: string; interest: string; capital: string }

const scheduleOf = (loan: CmLoan): ScheduleRow[] =>
  cmSchedule({ principal: loan.principal, monthlyRate: loan.monthly_rate, installments: loan.installments, firstDueDate: loan.first_due_date });
const sumOf = (xs: CmLine[], k: 'interest'): Dec => xs.reduce((s, l) => s.plus(l[k]), money(0));

/**
 * Reparte `amount` (null = sin límite: lo que cancela el préstamo) en la tabla real desde la cuota `period`. Con la regla del
 * mes en curso (cmPeriodFor) esa cuota es la última fila y recibe todo (un pago mayor baja las cuotas que faltan). Si
 * quedaran filas guardadas sin pago después de ella, cada fila que no es la última recibe a lo sumo lo que le falta según el
 * plan vigente (pasado el plazo, solo su interés) y lo demás pasa a la siguiente.
 * `forced` (cargas históricas): todo a esa cuota, sin cuotas posteriores.
 */
function spread(loan: CmLoan, a: { date: string; period: number; amount: Dec | null; ref: string; schedule: ScheduleRow[]; forced: boolean }): { lines: CmLine[]; parts: CmPart[]; left: Dec } {
  let lines = cmEnsureThrough(loan, a.date, a.period).lines;
  const idx = lines.findIndex((l) => l.n === a.period);
  if (idx < 0) throw new DomainError('LOAN_SETTLED', 'El préstamo ya no tiene saldo');
  if (lines.slice(idx + 1).some((l) => l.payments.length > 0 || l.source !== 'SISTEMA') || (a.forced && lines.length > idx + 1)) {
    throw new DomainError('PERIOD_CLOSED', `El pago corresponde a la cuota ${a.period}, pero ya hay cuotas posteriores registradas`);
  }
  let left = a.amount;
  const parts: CmPart[] = [];
  for (let j = idx; j < lines.length; j++) {
    if (left !== null && left.lte('0.004')) break;
    const line = lines[j]!;
    const pending = linePending(line);
    let cap = pending;
    if (j < lines.length - 1) {
      if (line.n >= loan.installments) {
        const due = money(line.interest).minus(line.paid);
        cap = due.lt(0) ? money(0) : due;
      } else {
        const need = planNeed({ ...loan, lines }, a.schedule, line.n);
        if (need.lt(cap)) cap = need;
      }
    }
    const take = round2(left === null || left.gt(cap) ? cap : left);
    if (take.lte(0)) continue;
    const interestDue = money(line.interest).minus(line.paid);
    const toInterest = interestDue.lte(0) ? money(0) : take.lt(interestDue) ? take : interestDue;
    lines = [...lines];
    lines[j] = settle({ ...line, payments: [...line.payments, { date: a.date, amount: f2(take), ref: a.ref }] });
    lines = rebaseAfter(lines, j, loan);
    parts.push({ period: line.n, amount: f2(take), interest: f2(toInterest), capital: f2(take.minus(toInterest)) });
    if (left !== null) left = left.minus(take);
  }
  return { lines, parts, left: left ?? money(0) };
}

/**
 * `surplus`: lo pagado de más al cancelar el préstamo, que queda a favor de la cooperativa (solo si es menor que el límite
 * pedido con `surplusBelow`); no se aplica al préstamo.
 * `parts`: las cuotas a las que fue el pago, una fila de la tabla real por cuota; `period` es la primera e `interest` y
 * `capital` son los totales.
 * `newInterest`: cuánto cambió el interés de la tabla real (meses vencidos que se agregaron, menos el interés que dejó de
 * causarse porque se pagó un mes que estaba sin pago). Puede ser negativo: entonces se reversa del ingreso.
 */
export interface CmApplied { loan: CmLoan; period: number; interest: string; capital: string; newInterest: string; surplus: string; parts: CmPart[] }

/**
 * Aplica un pago a la fila del mes en curso (ver cmPeriodFor); los meses vencidos sin pago se quedan con su interés.
 * `schedule`: la tabla del pagaré (por omisión, la de cuota nivelada del préstamo).
 * `period` (solo cargas históricas): aplica el pago a esa cuota, como lo registró la cooperativa antes de usar el sistema
 * (a mano, un pago por fila, aunque llegara después de la gracia o antes de vencer). Debe ser una cuota aún abierta y dentro
 * del plazo del pagaré.
 */
export function cmApplyPayment(loan: CmLoan, a: { date: string; amount: string; ref: string; graceDays: number; period?: number | undefined; surplusBelow?: string | undefined; schedule?: ScheduleRow[] | undefined }): CmApplied {
  const paid = money(a.amount);
  if (paid.lte(0)) throw new DomainError('INVALID_AMOUNT', 'El pago debe ser mayor que cero');
  const natural = cmPeriodFor(loan, a.date, a.graceDays);
  if (a.period !== undefined) {
    if (a.period > Math.max(natural, loan.installments)) throw new DomainError('PERIOD_AHEAD', `Un pago del ${a.date} no se puede aplicar a la cuota ${a.period}: el pagaré es de ${loan.installments} cuotas`);
    const open = cmFirstOpenPeriod(loan);
    if (a.period < open) throw new DomainError('PERIOD_CLOSED', `La cuota ${a.period} ya está cerrada; la primera abierta es la ${open}`);
  }
  const base = { date: a.date, period: a.period ?? natural, ref: a.ref, schedule: a.schedule ?? scheduleOf(loan), forced: a.period !== undefined };
  const r = spread(loan, { ...base, amount: paid });
  // Lo que pasa de cancelar el préstamo: si es menor que el límite queda como sobrante; si no, se rechaza.
  const surplus = r.left.gt('0.004') && a.surplusBelow !== undefined && r.left.lt(a.surplusBelow) ? round2(r.left) : money(0);
  if (r.left.minus(surplus).gt('0.004') || !r.parts.length) {
    const max = f2(spread(loan, { ...base, amount: null }).parts.reduce((s, p) => s.plus(p.amount), money(0)));
    const note = a.surplusBelow !== undefined ? `; solo se acepta un sobrante menor de L ${a.surplusBelow} a favor de la cooperativa` : '';
    throw new DomainError('EXCESS_NOT_ALLOWED', `El pago excede lo necesario para cancelar el préstamo (${max})${note}`, { amount: `Máximo ${max}` });
  }
  const total = (k: 'interest' | 'capital'): string => f2(r.parts.reduce((s, p) => s.plus(p[k]), money(0)));
  return {
    loan: { ...loan, lines: r.lines }, period: r.parts[0]!.period, interest: total('interest'), capital: total('capital'),
    newInterest: f2(sumOf(r.lines, 'interest').minus(sumOf(loan.lines, 'interest'))), surplus: f2(surplus), parts: r.parts};
}

/** Quita un pago (anulación de recibo) de todas las cuotas a las que fue. Solo si no hay pagos posteriores de otros recibos. */
export function cmRemovePayment(loan: CmLoan, ref: string): CmLoan {
  const idx = loan.lines.findIndex((l) => l.payments.some((p) => p.ref === ref));
  if (idx < 0) return loan;
  if (loan.lines.slice(idx + 1).some((l) => l.payments.some((p) => p.ref !== ref))) throw new DomainError('REVERSAL_BLOCKED', 'Hay pagos posteriores en este préstamo; anule primero esos');
  const line = settle({ ...loan.lines[idx]!, payments: loan.lines[idx]!.payments.filter((p) => p.ref !== ref) });
  // Los meses siguientes se recalculan con el saldo que queda; los del final que quedan sin pagos (y sin entregas) salen de
  // la tabla: se vuelven a calcular cuando haga falta, y así el pago se puede registrar de nuevo en la cuota que corresponde
  // (quien anula reversa el interés que deja de causarse).
  const after = loan.lines.slice(idx + 1).map((l) => ({ ...l, payments: l.payments.filter((p) => p.ref !== ref) }));
  return { ...loan, lines: dropEmptyTail(rebaseAfter([...loan.lines.slice(0, idx), line, ...after], idx, loan)) };
}

function dropEmptyTail(input: CmLine[]): CmLine[] {
  const lines = [...input];
  const empty = (l: CmLine): boolean => l.payments.length === 0 && l.source === 'SISTEMA' && !l.drawn;
  while (lines.length && empty(lines[lines.length - 1]!)) lines.pop();
  return lines;
}

/** Resultado de una entrega posterior: el préstamo con la tabla real al día, su período e interés por días. */
export interface CmDrawn { loan: CmLoan; period: number; interest: string; days: number; newInterest: string }

/**
 * Entrega posterior de un préstamo entregado por partes. Suma al saldo desde `date`; en ese período paga su interés por días
 * y desde el siguiente, el mes completo. Debe quedar al menos un mes completo del plazo después del período de la entrega.
 * `newInterest`: lo que cambió el interés de la tabla real (meses que se agregaron hasta la entrega y su interés por días).
 */
export function cmApplyDraw(loan: CmLoan, d: CmDraw): CmDrawn {
  const amount = money(d.amount);
  if (amount.lte(0)) throw new DomainError('INVALID_AMOUNT', 'La entrega debe ser mayor que cero', { amount: 'Mayor que cero' });
  const last = (loan.draws ?? [])[(loan.draws ?? []).length - 1];
  if (last && d.date < last.date) throw new DomainError('DRAW_OUT_OF_ORDER', `La entrega no puede ser anterior a la última (${last.date})`);
  const period = cmDrawPeriod(loan, d.date);
  if (period >= loan.installments) {
    throw new DomainError('DRAW_TOO_LATE', `Ya no se puede entregar: después de la entrega debe quedar al menos un mes completo del plazo (el pagaré vence el ${cmDueDate(loan.first_due_date, loan.installments - 1)})`);
  }
  if (loan.lines.some((l) => (l.n > period && l.payments.length > 0) || (l.n >= period && l.source !== 'SISTEMA'))) {
    throw new DomainError('PERIOD_CLOSED', `La entrega corresponde a la cuota ${period}, pero ya hay cuotas posteriores registradas`);
  }
  const next: CmLoan = { ...loan, draws: [...(loan.draws ?? []), { date: d.date, amount: f2(amount), ref: d.ref }] };
  let lines = cmEnsureThrough(loan, d.date, period).lines;
  const idx = lines.findIndex((l) => l.n === period);
  if (idx < 0) throw new DomainError('LOAN_SETTLED', 'El préstamo ya no tiene saldo');
  const line = lines[idx]!;
  const base = money(line.interest).minus(drawTotals(loan, period).interest);
  lines = [...lines];
  lines[idx] = withDraws(line, base, drawTotals(next, period));
  lines = rebaseAfter(lines, idx, next);
  const mine = drawsOf(next, period)[drawsOf(next, period).length - 1]!;
  const days = Math.min(30, Math.max(0, daysBetween(d.date, cmDueDate(loan.first_due_date, period - 1))));
  return { loan: { ...next, lines }, period, interest: f2(mine.interest), days, newInterest: f2(sumOf(lines, 'interest').minus(sumOf(loan.lines, 'interest'))) };
}

/**
 * Anula una entrega posterior (la tabla real vuelve a calcularse sin ella). Solo si no hay pagos desde el día de la entrega.
 * `newInterest` es negativo: el interés que deja de causarse.
 */
export function cmRemoveDraw(loan: CmLoan, ref: string): { loan: CmLoan; newInterest: string } {
  const d = (loan.draws ?? []).find((x) => x.ref === ref);
  if (!d) throw new DomainError('DRAW_NOT_FOUND', 'No se encontró la entrega');
  const period = cmDrawPeriod(loan, d.date);
  if (loan.lines.some((l) => (l.n > period && l.payments.length > 0) || (l.n >= period && l.payments.some((p) => p.date >= d.date)))) {
    throw new DomainError('REVERSAL_BLOCKED', 'Hay pagos registrados desde esta entrega; anule primero esos recibos');
  }
  const next: CmLoan = { ...loan, draws: (loan.draws ?? []).filter((x) => x !== d) };
  let lines = [...loan.lines];
  const idx = lines.findIndex((l) => l.n === period);
  if (idx >= 0) {
    const base = money(lines[idx]!.interest).minus(drawTotals(loan, period).interest);
    lines[idx] = withDraws(lines[idx]!, base, drawTotals(next, period));
    lines = dropEmptyTail(rebaseAfter(lines, idx, next));
  }
  return { loan: { ...next, lines }, newInterest: f2(sumOf(lines, 'interest').minus(sumOf(loan.lines, 'interest'))) };
}

/**
 * Monto para cancelar el préstamo en `date`: lo que se debe al mes en curso (ver cmPeriodFor), es decir el saldo vivo con el
 * interés de los meses sin pago más el interés completo de ese mes; con el pagaré vencido, el saldo vivo del último mes que
 * venció. `interest` es la parte que va a interés.
 */
export function cmPayoff(loan: CmLoan, date: string, graceDays: number, schedule?: ScheduleRow[]): { period: number; total: string; balance_before: string; interest: string } {
  const period = cmPeriodFor(loan, date, graceDays);
  const line = cmEnsureThrough(loan, date, period).lines.find((l) => l.n === period);
  if (!line) return { period, total: '0.00', balance_before: '0.00', interest: '0.00' };
  const r = spread(loan, { date, period, ref: '', amount: null, schedule: schedule ?? scheduleOf(loan), forced: false });
  const sum = (k: 'amount' | 'interest'): string => f2(r.parts.reduce((s, p) => s.plus(p[k]), money(0)));
  return { period: r.parts[0]?.period ?? period, total: sum('amount'), balance_before: line.opening, interest: sum('interest') };
}

/** Una cuota del plan vigente: la del pagaré, o la recalculada después de un pago mayor o menor. */
export interface CmPlanRow extends ScheduleRow {
  /** Lo abonado a esta cuota. */
  credited: string;
  /** Cuota atendida: pagada completa, o pagada con otro monto que recalculó las siguientes. */
  closed: boolean;
  /** El pago de la cuota fue mayor o menor que la cuota (más de L 1 de diferencia). */
  adjust: 'MAYOR' | 'MENOR' | null;
  /** Fecha del último pago que se le aplicó. */
  paid_on: string | null;
}
/** Un pago del préstamo, con su desglose y la cuota que quedó después. */
export interface CmPlanEvent {
  date: string;
  ref: string;
  amount: string;
  /** Período de la tabla real donde quedó el pago. */
  period: number;
  interest: string;
  capital: string;
  /** Saldo del préstamo justo después del pago. */
  balance: string;
  /** Cuota de los meses siguientes si este pago la recalculó. */
  new_cuota: string | null;
  /** Cuotas que cubrió (completa o en parte). */
  covers: number[];
}

/** Diferencia que no cuenta como pago mayor o menor (redondeos). */
const PLAN_TOL = money(1);

/** Vuelve a nivelar las cuotas desde `from` con el saldo que de verdad quedó, sin cambiar las fechas ni el plazo. */
function reamortize(rows: CmPlanRow[], from: number, balance: Dec, monthlyRate: string): void {
  const k = rows.length - from;
  if (k <= 0) return;
  const i = money(monthlyRate);
  if (balance.lte('0.004')) {
    for (let j = from; j < rows.length; j++) rows[j] = { ...rows[j]!, opening_balance: '0.00', capital: '0.00', interest: '0.00', payment: '0.00', closing_balance: '0.00', closed: true };
    return;
  }
  const cuota = money(cmCuota(f2(balance), monthlyRate, k));
  let bal = round2(balance);
  for (let j = from; j < rows.length; j++) {
    const last = j === rows.length - 1;
    const interest = round2(bal.mul(i));
    const capital = last ? bal : cuota.minus(interest);
    const closing = bal.minus(capital);
    rows[j] = { ...rows[j]!, opening_balance: f2(bal), interest: f2(interest), capital: f2(capital), payment: f2(capital.plus(interest)), closing_balance: f2(closing) };
    bal = closing;
  }
}

/**
 * Plan de cuotas vigente según los pagos hechos (hasta `asOf`, si se indica).
 *   - Cada pago cubre primero las cuotas atrasadas (anteriores a su período), en orden.
 *   - Si con eso queda al día, el resto es el pago de la cuota de su período: si es mayor o menor que la cuota,
 *     las cuotas siguientes se recalculan con el saldo real y los meses que faltan (el plazo no cambia).
 *   - Si no alcanza para las atrasadas, queda en atraso (no se recalcula nada).
 *   - Una entrega posterior (préstamo entregado por partes) suma a la cuota de su mes el interés por días y lo entregado al
 *     saldo; las cuotas siguientes se recalculan con el saldo nuevo y los meses que faltan (el plazo no cambia).
 */
export function cmPlan(loan: CmLoan, schedule: ScheduleRow[], asOf?: string): { rows: CmPlanRow[]; events: CmPlanEvent[] } {
  const rows: CmPlanRow[] = schedule.map((r) => ({ ...r, credited: '0.00', closed: false, adjust: null, paid_on: null }));
  const events: CmPlanEvent[] = [];
  let first = 0;
  for (const line of loan.lines) {
    let paidInLine = money(0);
    // Entregas del período: su interés por días cuenta desde su fecha (en el mismo día, el pago va primero).
    const draws = drawsOf(loan, line.n);
    const baseInterest = money(line.interest).minus(draws.reduce((s, d) => s.plus(d.interest), money(0)));
    let drawn = money(0);
    let drawInterest = money(0);
    let k = 0;
    const applyDraws = (upTo: string | null): void => {
      while (k < draws.length && (upTo === null || draws[k]!.date < upTo)) {
        const d = draws[k++]!;
        if (asOf && d.date > asOf) continue;
        drawn = drawn.plus(d.amount);
        drawInterest = drawInterest.plus(d.interest);
        const t = rows.findIndex((r) => r.n === line.n);
        if (t < 0) continue;
        const r = rows[t]!;
        if (!r.closed) {
          rows[t] = { ...r, interest: f2(money(r.interest).plus(d.interest)), payment: f2(money(r.payment).plus(d.interest)), closing_balance: f2(money(r.closing_balance).plus(d.amount)) };
          reamortize(rows, t + 1, money(rows[t]!.closing_balance), loan.monthly_rate);
        } else {
          reamortize(rows, t + 1, money(line.opening).plus(baseInterest).plus(drawInterest).plus(drawn).minus(paidInLine), loan.monthly_rate);
        }
      }
    };
    for (const p of line.payments) {
      applyDraws(p.date);
      if (asOf && p.date > asOf) continue;
      const amount = money(p.amount);
      const interestLeft = baseInterest.plus(drawInterest).minus(paidInLine);
      const toInterest = interestLeft.lte(0) ? money(0) : amount.lt(interestLeft) ? amount : interestLeft;
      paidInLine = paidInLine.plus(amount);
      const balance = money(line.opening).plus(baseInterest).plus(drawInterest).plus(drawn).minus(paidInLine);
      const covers: number[] = [];
      let rest = amount;
      while (rest.gt(0) && first < rows.length && rows[first]!.n < line.n) {
        const r = rows[first]!;
        const need = money(r.payment).minus(r.credited);
        const take = rest.lt(need) ? rest : need;
        rows[first] = { ...r, credited: f2(money(r.credited).plus(take)), paid_on: p.date };
        covers.push(r.n);
        rest = rest.minus(take);
        if (money(rows[first]!.credited).gte(money(r.payment).minus(PLAN_TOL))) { rows[first] = { ...rows[first]!, closed: true }; first++; } else break;
      }
      let newCuota: string | null = null;
      const t = rows.findIndex((r) => r.n === line.n);
      if (t >= 0 && first >= t && rest.gt(0)) {
        const r = rows[t]!;
        const credited = money(r.credited).plus(rest);
        const diff = credited.minus(r.payment);
        rows[t] = { ...r, credited: f2(credited), closed: true, paid_on: p.date, adjust: diff.gt(PLAN_TOL) ? 'MAYOR' : diff.lt(PLAN_TOL.neg()) ? 'MENOR' : null };
        covers.push(r.n);
        first = Math.max(first, t + 1);
        const next = rows[t + 1];
        if (next && balance.minus(next.opening_balance).abs().gt(PLAN_TOL)) {
          reamortize(rows, t + 1, balance, loan.monthly_rate);
          newCuota = rows[t + 1]!.payment;
        }
      }
      events.push({ date: p.date, ref: p.ref, amount: f2(amount), period: line.n, interest: f2(toInterest), capital: f2(amount.minus(toInterest)), balance: f2(balance.lt(0) ? money(0) : balance), new_cuota: newCuota, covers });
    }
    applyDraws(null);
  }
  return { rows, events };
}

export interface CmStatus {
  balance: string;
  paid_total: string;
  interest_total: string;
  /**
   * Lo que se debe al mes en curso para ir al día: las cuotas vencidas del pagaré que faltan; con el pagaré vencido, lo que
   * cancela el préstamo (saldo vivo). Es lo que se propone cobrar. 0 si va al día o adelantado.
   */
  arrears: string;
  overdue_installments: number;
  overdue_days: number;
  next_due: { n: number; due_date: string; payment: string } | null;
  /** Cuota del pagaré vencida más vieja sin cubrir y lo que le falta (para mostrarlo); null si va al día. */
  oldest_due: { n: number; due_date: string; amount: string } | null;
  /** Lo que cancela el préstamo hoy (ver cmPayoff). */
  payoff: string;
  settled: boolean;
}

/** Estado del préstamo a una fecha: compara lo pagado con las cuotas del plan vigente ya vencidas. */
export function cmStatus(loan: CmLoan, schedule: ScheduleRow[], asOf: string, graceDays: number): CmStatus {
  const ready = cmEnsureThrough(loan, asOf);
  const balance = money(cmBalance(ready));
  const paidTotal = ready.lines.reduce((s, l) => s.plus(l.paid), money(0));
  const interestTotal = ready.lines.reduce((s, l) => s.plus(l.interest), money(0));
  const settled = balance.lte('0.004');
  const rows = cmPlan(ready, schedule, asOf).rows;
  const overdue = rows.filter((r) => !r.closed && daysBetween(r.due_date, asOf) > graceDays);
  const last = rows[rows.length - 1];
  let overdueDays = 0;
  if (!settled) {
    if (overdue[0]) overdueDays = daysBetween(overdue[0].due_date, asOf);
    else if (last && daysBetween(last.due_date, asOf) > graceDays) overdueDays = daysBetween(last.due_date, asOf);
  }
  let arrears = overdue.reduce((s, r) => s.plus(r.payment).minus(r.credited), money(0));
  // Pagaré vencido: para ponerse al día hay que cancelarlo.
  const payoff = settled ? money(0) : money(cmPayoff(loan, asOf, graceDays, schedule).total);
  if (last && daysBetween(last.due_date, asOf) > graceDays) arrears = payoff;
  if (arrears.lt(0) || settled) arrears = money(0);
  if (arrears.gt(payoff)) arrears = payoff;
  const first = settled || arrears.lte(0) ? undefined : overdue[0];
  const oldest = first ? { n: first.n, due_date: first.due_date, amount: f2(money(first.payment).minus(first.credited)) } : null;
  const nextRow = settled ? null : rows.find((r) => !r.closed && r.due_date >= asOf) ?? null;
  return {
    balance: f2(balance.lt(0) ? money(0) : balance), paid_total: f2(paidTotal), interest_total: f2(interestTotal), arrears: f2(arrears),
    overdue_installments: settled ? 0 : overdue.length, overdue_days: overdueDays, settled,
    next_due: nextRow ? { n: nextRow.n, due_date: nextRow.due_date, payment: f2(money(nextRow.payment).minus(nextRow.credited)) } : null,
    oldest_due: oldest, payoff: f2(payoff)};
}

/* ───────────────────────── Dividendos ───────────────────────── */

export interface SavingsFlow { date: string; amount: string; label?: string }
export interface DividendLine { date: string; label: string; amount: string; days: number; interest: string }

/**
 * Dividendo teórico de un socio en el período (start, end]:
 *   saldo inicial × (tasa/30) × días(start→end)  +  Σ movimiento × (tasa/30) × días(fecha→end).
 * Los retiros entran con signo negativo. Cada renglón se redondea a centavos (como en la hoja de la directiva).
 */
export function cmDividendDetail(a: { opening: string; flows: SavingsFlow[]; start: string; end: string; monthlyRate: string }): { lines: DividendLine[]; total: string } {
  const daily = money(a.monthlyRate).div(30);
  const lines: DividendLine[] = [];
  const open = money(a.opening);
  const dStart = daysBetween(a.start, a.end);
  if (dStart < 0) throw new DomainError('INVALID_RANGE', 'El cierre es anterior al inicio del período');
  if (!open.isZero()) lines.push({ date: a.start, label: 'Saldo al inicio del período', amount: f2(open), days: dStart, interest: f2(open.mul(daily).mul(dStart)) });
  for (const f of a.flows) {
    if (f.date <= a.start || f.date > a.end) continue;
    const days = daysBetween(f.date, a.end);
    lines.push({ date: f.date, label: f.label ?? (money(f.amount).isNegative() ? 'Retiro' : 'Aporte'), amount: f2(money(f.amount)), days, interest: f2(money(f.amount).mul(daily).mul(days)) });
  }
  const total = lines.reduce((s, l) => s.plus(l.interest), money(0));
  return { lines, total: f2(total.lt(0) ? money(0) : total) };
}

/**
 * Ajuste a la utilidad real: si la suma teórica supera la utilidad, cada dividendo se reduce en la misma proporción.
 * Los centavos que sobran por redondeo se asignan al dividendo más grande, para que el total sea exacto.
 */
export function cmDistribute(rows: { id: string; theoretical: string }[], utility: string): { factor: string; rows: { id: string; adjusted: string }[]; distributed: string; surplus: string } {
  const total = rows.reduce((s, r) => s.plus(r.theoretical), money(0));
  const util = money(utility);
  if (util.lte(0) || total.isZero()) return { factor: '0', rows: rows.map((r) => ({ id: r.id, adjusted: '0.00' })), distributed: '0.00', surplus: f2(util.lt(0) ? money(0) : util) };
  const factor = total.gt(util) ? util.div(total) : money(1);
  const adjusted = rows.map((r) => ({ id: r.id, adjusted: round2(money(r.theoretical).mul(factor)) }));
  let distributed = adjusted.reduce((s, r) => s.plus(r.adjusted), money(0));
  const target = total.gt(util) ? util : total;
  const diff = round2(target.minus(distributed));
  if (!diff.isZero() && adjusted.length) {
    const big = adjusted.reduce((m, r) => (r.adjusted.gt(m.adjusted) ? r : m));
    big.adjusted = big.adjusted.plus(diff);
    distributed = distributed.plus(diff);
  }
  return {
    factor: factor.toDecimalPlaces(8).toFixed(), rows: adjusted.map((r) => ({ id: r.id, adjusted: f2(r.adjusted) })),
    distributed: f2(distributed), surplus: f2(util.minus(distributed))};
}

/** Interés de liquidación de un socio que se retira: saldo × (tasa/30) × días desde el último cierre (sin ajuste). */
export function cmLiquidationInterest(a: { opening: string; flows: SavingsFlow[]; start: string; end: string; monthlyRate: string }): string {
  return cmDividendDetail(a).total;
}
