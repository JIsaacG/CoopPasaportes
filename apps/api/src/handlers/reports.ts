/**
 * Informe de operaciones automatizado (mismo contenido que arma la directiva para cada asamblea),
 * calculado desde los registros por período o por año calendario, con las cifras oficiales al lado cuando existen.
 */
import { MOVEMENT_PRODUCT, type Closing, type OfficialFigures, type ProductCode } from '@coopasaportes/contracts';
import { assertProductScope, inProductScope } from '../auth/scope.js';
import { coopBalanceAt, deliveredOf, isCoop, isPartial, placementsOf, savingsBalances } from '../core/coop.js';
import type { ReadCtx } from '../core/executor.js';
import type { Repo } from '../core/repo.js';
import { P } from '../core/repo.js';
import { notFound, unprocessable } from '../errors.js';
import { add, dec, gt, m2, sub, ZERO } from '../util/money.js';
import { loanIncome, surplusIncome } from './closings.js';
import { quotePayoff } from './loans.js';

const name = (m: { first_names: string; last_names: string }): string => `${m.first_names} ${m.last_names}`;

function loanBalanceAt(repo: Repo, l: ReturnType<Repo['loans']>[number], date: string): string {
  if (!l.disbursement_date || l.disbursement_date > date) return ZERO;
  if (isCoop(l)) return coopBalanceAt(l, date);
  const paid = add(...repo.receipts().filter((r) => !r.reversed_by && r.business_date <= date).flatMap((r) => r.allocations.filter((x) => x.loan_id === l.id && x.component === 'CAPITAL').map((x) => x.amount)));
  const b = sub(l.principal, paid);
  return dec(b).isNegative() ? ZERO : b;
}

export interface PeriodRef { start: string; end: string; label: string; closing: Closing | null }

function resolvePeriod(ctx: ReadCtx, q: { closing_id?: string | undefined; start?: string | undefined; end?: string | undefined; year?: number | undefined }): PeriodRef {
  if (q.closing_id) {
    const c = ctx.repo.closing(q.closing_id);
    return { start: c.start, end: c.end, label: c.label, closing: c };
  }
  if (q.year) return { start: `${q.year - 1}-12-31`, end: `${q.year}-12-31` < ctx.today ? `${q.year}-12-31` : ctx.today, label: `Año ${q.year}`, closing: null };
  if (q.start && q.end) return { start: q.start, end: q.end, label: `Del ${q.start} al ${q.end}`, closing: null };
  throw unprocessable('PERIOD_REQUIRED', 'Indique un cierre, un año o un rango de fechas');
}

/** Balance resumido a una fecha (activos: efectivo + cartera; pasivo: aportaciones; patrimonio: aportes + utilidades + diferencia). */
export function balanceAt(repo: Repo, date: string, today: string, official?: OfficialFigures | null) {
  const loans = repo.loans();
  const regular = add(...loans.map((l) => loanBalanceAt(repo, l, date)));
  let aportes = ZERO, retiros = ZERO, dividendos = ZERO, socios = 0;
  for (const acc of repo.allSavings()) {
    const b = savingsBalances(acc.moves, date);
    aportes = add(aportes, b.aportes); retiros = add(retiros, b.retiros); dividendos = add(dividendos, b.dividendos);
    if (gt(b.regular, '0.99')) socios += 1;
  }
  const treasury = date >= today ? add(...repo.accounts().map((a) => a.balance)) : null;
  const efectivo = official?.efectivo_bancos ?? treasury;
  const capital = sub(aportes, retiros);
  const activos = efectivo === null ? null : add(efectivo, regular);
  const patrimonio = activos === null ? null : sub(activos, ZERO);
  const noIdent = patrimonio === null ? null : sub(patrimonio, add(capital, dividendos));
  return {
    date, socios_con_saldo: socios,
    activos: { efectivo, efectivo_fuente: official?.efectivo_bancos ? 'informe oficial' : treasury !== null ? 'caja y bancos del sistema' : null, cartera_regular: regular, total: activos },
    pasivos: {},
    patrimonio: { capital_social: capital, aportes_brutos: aportes, retiros, utilidades_capitalizadas: dividendos, no_identificados: noIdent, total: patrimonio }};
}

export function annualReport(ctx: ReadCtx, q: { closing_id?: string | undefined; start?: string | undefined; end?: string | undefined; year?: number | undefined; basis?: string | undefined }) {
  const { repo } = ctx;
  const p = resolvePeriod(ctx, q);
  const off = p.closing?.official ?? null;
  const members = new Map(repo.members().map((m) => [m.id, m]));

  // 1. Estado de resultados (con la base del cierre, o la de las reglas)
  const inc = loanIncome(repo, p.start, p.end, p.closing?.income.basis ?? (q.basis as 'COBRADO' | 'CAUSADO' | undefined));
  // Los sobrantes de pago (lo pagado de más al cancelar un préstamo) son ingreso de la cooperativa: van entre los otros ingresos.
  const surpluses = surplusIncome(repo, p.start, p.end);
  const other = [...(p.closing?.income.other ?? []), ...(gt(surpluses, ZERO) ? [{ name: 'Sobrantes de pago', amount: surpluses }] : [])];
  const expenses = p.closing?.expenses ?? [];
  const totalIncome = add(inc.regular, ...other.map((o) => o.amount));
  const totalExpenses = add(...expenses.map((e) => e.amount));
  const utility = sub(totalIncome, totalExpenses);
  const resultados = {
    base: inc.basis, ingresos_prestamos_causado: inc.regular_accrued, ingresos_prestamos_cobrado: inc.regular_collected,
    ingresos_prestamos: inc.regular, otros: other, total_ingresos: totalIncome, gastos: expenses, total_gastos: totalExpenses, utilidad: utility,
    dividendos: p.closing?.distributed ?? null, excedente: p.closing ? sub(utility, p.closing.distributed) : null,
    official: off ? { ingresos_prestamos: off.ingresos_prestamos ?? null, ingresos_otros: off.ingresos_otros ?? null, total_ingresos: off.ingresos_total ?? null, gastos: off.gastos ?? null, dividendos: off.dividendos ?? null, excedente: off.excedente ?? null } : null};

  // 2. Balance general resumido al cierre
  const balance = { ...balanceAt(repo, p.end, ctx.today, off), official: off ? { efectivo_bancos: off.efectivo_bancos ?? null, cartera: off.cartera ?? null, capital_social: off.capital_social ?? null, patrimonio: off.patrimonio ?? null, no_identificados: off.no_identificados ?? null } : null };

  // 3. Cartera de clientes al cierre (saldo por deudor) e ingresos por cliente en el período
  const byBorrower = new Map<string, { member_id: string; member_code: string; name: string; kind: string; loans: number; balance: string; interest: string; accrued: string; collected: string }>();
  const touch = (memberId: string) => {
    let r = byBorrower.get(memberId);
    if (!r) {
      const m = members.get(memberId);
      r = { member_id: memberId, member_code: m?.code ?? '', name: m ? name(m) : '', kind: m?.kind ?? 'SOCIO', loans: 0, balance: ZERO, interest: ZERO, accrued: ZERO, collected: ZERO };
      byBorrower.set(memberId, r);
    }
    return r;
  };
  for (const l of repo.loans()) {
    const b = loanBalanceAt(repo, l, p.end);
    if (gt(b, '0.004')) { const r = touch(l.member_id); r.loans += 1; r.balance = add(r.balance, b); }
  }
  for (const x of inc.by_loan) { const r = touch(x.member_id); r.interest = add(r.interest, x.interest); r.accrued = add(r.accrued, x.accrued); r.collected = add(r.collected, x.collected); }
  const all = [...byBorrower.values()].sort((a, b) => a.name.localeCompare(b.name));
  const cartera = all.filter((r) => gt(r.balance, ZERO));
  const ingresos = all.filter((r) => gt(r.interest, ZERO));

  // 4. Préstamos del período
  const disbursed = repo.loans().filter((l) => l.disbursement_date && l.disbursement_date > p.start && l.disbursement_date <= p.end);
  // Lo que salió en el período: en un préstamo entregado por partes, cada entrega en su fecha.
  const placedIn = (l: ReturnType<Repo['loans']>[number]): string => add(...placementsOf(l).filter((x) => x.date > p.start && x.date <= p.end).map((x) => x.amount));
  const placing = repo.loans().filter((l) => gt(placedIn(l), ZERO));
  const prestamos = {
    otorgados: disbursed.length, monto_otorgado: add(...placing.map(placedIn)),
    refinanciamientos: disbursed.filter((l) => (l.refinances?.length ?? 0) > 0 || /refinanc/i.test(l.closed_reason ?? '')).length,
    vigentes_al_cierre: cartera.reduce((s, r) => s + r.loans, 0),
    por_producto: Object.entries(placing.reduce<Record<string, { n: number; amount: string }>>((acc, l) => {
      const k = l.product_code;
      const isNew = disbursed.includes(l) ? 1 : 0;
      acc[k] = { n: (acc[k]?.n ?? 0) + isNew, amount: add(acc[k]?.amount ?? ZERO, placedIn(l)) };
      return acc;
    }, {})).map(([code, v]) => ({ code, ...v })),
    official_otorgados: off?.prestamos_otorgados ?? null};

  // 5. Composición del capital por socio
  const composicion = repo.allSavings().map((acc) => {
    const m = members.get(acc.member_id);
    const before = savingsBalances(acc.moves, p.start);
    const after = savingsBalances(acc.moves, p.end);
    const inPeriod = acc.moves.filter((x) => x.date > p.start && x.date <= p.end);
    const sum = (k: string) => add(...inPeriod.filter((x) => x.kind === k).map((x) => x.amount));
    return {
      member_id: acc.member_id, member_code: m?.code ?? '', name: m ? name(m) : '', status: m?.status ?? '',
      aportes_puros_acumulados: sub(after.aportes, after.retiros), capital_inicio: before.regular, aportes_periodo: sum('APORTE'), retiros_periodo: sum('RETIRO'),
      dividendos_periodo: sum('DIVIDENDO'), capital_total: after.regular};
  }).filter((r) => gt(r.capital_total, ZERO) || gt(r.aportes_periodo, ZERO) || gt(r.retiros_periodo, ZERO)).sort((a, b) => a.member_code.localeCompare(b.member_code));

  // 6. Socios
  const joined = composicion.filter((r) => !gt(r.capital_inicio, ZERO) && gt(r.aportes_periodo, ZERO)).length;
  const socios = { con_saldo_al_cierre: balance.socios_con_saldo, nuevos: joined, retirados_en_el_periodo: composicion.filter((r) => gt(r.capital_inicio, ZERO) && !gt(r.capital_total, '0.99')).length, official: off?.members ?? null };

  return {
    period: { start: p.start, end: p.end, label: p.label, closing_id: p.closing?.id ?? null, source: p.closing?.source ?? null, official_source: off?.source ?? null },
    resultados, balance,
    cartera: { rows: cartera, total: add(...cartera.map((r) => r.balance)), official_total: off?.cartera ?? null },
    ingresos_por_cliente: { base: inc.basis, rows: ingresos, total: add(...ingresos.map((r) => r.interest)), total_accrued: add(...ingresos.map((r) => r.accrued)), total_collected: add(...ingresos.map((r) => r.collected)) },
    prestamos, composicion: { rows: composicion, totals: { capital_total: add(...composicion.map((r) => r.capital_total)), aportes_periodo: add(...composicion.map((r) => r.aportes_periodo)), dividendos_periodo: add(...composicion.map((r) => r.dividendos_periodo)), aportes_puros: add(...composicion.map((r) => r.aportes_puros_acumulados)) } },
    socios,
    dividendos: p.closing ? { factor: p.closing.factor, theoretical_total: p.closing.theoretical_total, distributed: p.closing.distributed, rows: p.closing.rows.map(({ detail: _d, ...r }) => r) } : null};
}

/**
 * Ingresos por aportaciones de un año (o de un tramo de meses de ese año): cada aportación recibida con su fecha, el socio y
 * el monto, y el total de cada mes. `fund` elige la cuenta: aportaciones = depósitos del aportaciones (movimientos aportaciones);
 * GENERAL = aportación general (APORTE). Sale de la cuenta de ahorro de cada socio (importados o por recibo; un recibo anulado
 * ya no tiene su movimiento). El mes es el de la fecha en que entró el dinero. Los retiros no se restan: es un reporte de ingresos.
 */
export function contributionIncome(ctx: ReadCtx, q: { fund: 'GENERAL'; year: number; from?: number | undefined; to?: number | undefined }) {
  assertProductScope(ctx.actor, MOVEMENT_PRODUCT.CONTRIBUTION, 'ver los ingresos por aportaciones');
  const kind = 'APORTE' as const;
  const from = q.from ?? 1, to = q.to ?? 12;
  if (from > to) throw unprocessable('INVALID_MONTH_RANGE', 'El mes inicial no puede ser posterior al mes final', { from: 'Posterior al mes final' });
  const pad = (n: number) => String(n).padStart(2, '0');
  const first = `${q.year}-${pad(from)}`, last = `${q.year}-${pad(to)}`;
  const { repo } = ctx;
  const members = new Map(repo.members().map((m) => [m.id, m]));
  const folios = new Map(repo.receipts().map((r) => [r.id, r.folio]));
  const years = new Set<number>([Number(ctx.today.slice(0, 4))]);
  const rows: { id: string; date: string; month: string; member_id: string; member_code: string; member_name: string; amount: string; folio: string | null; source: 'IMPORTADO' | 'SISTEMA' }[] = [];
  for (const acc of repo.allSavings()) {
    for (const mv of acc.moves) {
      if (mv.kind !== kind) continue;
      years.add(Number(mv.date.slice(0, 4)));
      const month = mv.date.slice(0, 7);
      if (month < first || month > last) continue;
      const m = members.get(acc.member_id);
      rows.push({
        id: mv.id, date: mv.date, month, member_id: acc.member_id, member_code: m?.code ?? '', member_name: m ? name(m) : '', amount: mv.amount,
        folio: mv.receipt_id ? folios.get(mv.receipt_id) ?? null : null, source: mv.source});
    }
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.member_name.localeCompare(b.member_name, 'es') || a.id.localeCompare(b.id));
  const months = Array.from({ length: to - from + 1 }, (_, i) => {
    const month = `${q.year}-${pad(from + i)}`;
    const own = rows.filter((r) => r.month === month);
    return { month, count: own.length, members: new Set(own.map((r) => r.member_id)).size, total: add(...own.map((r) => r.amount)) };
  });
  return {
    fund: q.fund, year: q.year, from_month: from, to_month: to, years: [...years].sort((a, b) => b - a),
    rows, months, totals: { count: rows.length, members: new Set(rows.map((r) => r.member_id)).size, amount: add(...rows.map((r) => r.amount)) }};
}

/** Productos de cada reporte: General (préstamo general y reestructura por mora), aportaciones y General. */
export const PLACED_AREAS: Record<'general', ProductCode[]> = { general: ['NORMAL'] };

/**
 * Préstamos colocados de un año (o un tramo de meses): cada préstamo desembolsado con su fecha, deudor, número, plazo y monto,
 * y el total de cada mes. Cuenta el monto del préstamo (en un refinanciamiento se indica cuánto canceló de los anteriores).
 * Solo los productos que la cuenta opera.
 */
export function loansPlaced(ctx: ReadCtx, q: { area: keyof typeof PLACED_AREAS; year: number; from?: number | undefined; to?: number | undefined }) {
  const products = PLACED_AREAS[q.area].filter((p) => inProductScope(ctx.actor, p));
  if (products.length === 0) assertProductScope(ctx.actor, PLACED_AREAS[q.area][0]!, 'ver los préstamos colocados');
  const from = q.from ?? 1, to = q.to ?? 12;
  if (from > to) throw unprocessable('INVALID_MONTH_RANGE', 'El mes inicial no puede ser posterior al mes final', { from: 'Posterior al mes final' });
  const pad = (n: number) => String(n).padStart(2, '0');
  const first = `${q.year}-${pad(from)}`, last = `${q.year}-${pad(to)}`;
  const { repo } = ctx;
  const members = new Map(repo.members().map((m) => [m.id, m]));
  const years = new Set<number>([Number(ctx.today.slice(0, 4))]);
  const rows: { id: string; date: string; month: string; member_id: string; member_code: string; member_name: string; number: string; product_code: ProductCode; installments: number; amount: string; refinanced: string }[] = [];
  for (const l of repo.loans()) {
    if (!l.disbursement_date || !products.includes(l.product_code)) continue;
    if (l.status !== 'DESEMBOLSADO' && l.status !== 'CANCELADO_POR_PAGO') continue;
    years.add(Number(l.disbursement_date.slice(0, 4)));
    const m = members.get(l.member_id);
    // Préstamo entregado por partes: una fila por entrega, en su fecha (la primera lleva lo refinanciado).
    const partial = isPartial(l);
    for (const x of placementsOf(l)) {
      years.add(Number(x.date.slice(0, 4)));
      const month = x.date.slice(0, 7);
      if (month < first || month > last) continue;
      rows.push({
        id: partial ? `${l.id}:${x.seq}` : l.id, date: x.date, month, member_id: l.member_id, member_code: m?.code ?? '', member_name: m ? name(m) : '',
        number: partial && x.seq > 1 ? `${l.number} (entrega ${x.seq})` : l.number, product_code: l.product_code, installments: l.installments, amount: x.amount,
        refinanced: x.seq === 1 ? add(...(l.refinances ?? []).map((r) => r.amount)) : ZERO});
    }
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.member_name.localeCompare(b.member_name, 'es') || a.number.localeCompare(b.number));
  const months = Array.from({ length: to - from + 1 }, (_, i) => {
    const month = `${q.year}-${pad(from + i)}`;
    const own = rows.filter((r) => r.month === month);
    return { month, count: own.length, members: new Set(own.map((r) => r.member_id)).size, total: add(...own.map((r) => r.amount)) };
  });
  return {
    area: q.area, year: q.year, from_month: from, to_month: to, years: [...years].sort((a, b) => b - a),
    rows, months, totals: { count: rows.length, members: new Set(rows.map((r) => r.member_id)).size, amount: add(...rows.map((r) => r.amount)) }};
}

/**
 * Préstamos de los productos dados otorgados en el año (desembolsados o cancelados por pago), con lo pagado, lo que falta para
 * cancelar (la liquidación de hoy) y el interés generado = lo pagado (capital, interés, cargos y mora) + lo que falta − lo prestado.
 * Lo usan el reparto del aportaciones y el reporte de intereses generados por persona. Anota en `years` los años con préstamos.
 */
function loanInterestRows(ctx: ReadCtx, products: ProductCode[], y: string, years: Set<number>) {
  const members = new Map(ctx.repo.members().map((m) => [m.id, m]));
  return ctx.repo.loans()
    .filter((l) => products.includes(l.product_code) && l.disbursement_date && (l.status === 'DESEMBOLSADO' || l.status === 'CANCELADO_POR_PAGO'))
    .filter((l) => { years.add(Number(l.disbursement_date!.slice(0, 4))); return l.disbursement_date!.slice(0, 4) === y; })
    .map((l) => {
      const m = members.get(l.member_id);
      const paid = add(l.paid.capital, l.paid.interest, l.paid.fees, l.paid.late);
      const due = l.status === 'DESEMBOLSADO' ? quotePayoff(ctx, l.id, ctx.today).total : ZERO;
      // Lo prestado es lo entregado (en un préstamo entregado por partes, la suma de sus entregas).
      const lent = deliveredOf(l);
      return {
        id: l.id, number: l.number, product_code: l.product_code, member_id: l.member_id, member_code: m?.code ?? '', member_name: m ? name(m) : '', status: l.status,
        disbursement_date: l.disbursement_date!, principal: lent, paid, due, interest: sub(add(paid, due), lent),
        last_due_date: l.schedule.at(-1)?.due_date ?? null, account_id: l.disbursement_account_id ?? null};
    })
    .sort((a, b) => a.number.localeCompare(b.number));
}

/**
 * Intereses generados por los préstamos de un área (General, aportaciones o General) otorgados en un año: cada préstamo con lo
 * prestado, lo pagado, lo que falta para cancelar y el interés generado (el de los vigentes supone que se cancelan hoy). Mismo
 * cálculo que el reparto del aportaciones. Solo los productos que la cuenta opera.
 */
export function loanInterest(ctx: ReadCtx, q: { area: keyof typeof PLACED_AREAS; year: number }) {
  const products = PLACED_AREAS[q.area].filter((p) => inProductScope(ctx.actor, p));
  if (products.length === 0) assertProductScope(ctx.actor, PLACED_AREAS[q.area][0]!, 'ver los intereses generados por los préstamos');
  const years = new Set<number>([Number(ctx.today.slice(0, 4))]);
  const loans = loanInterestRows(ctx, products, String(q.year), years).map(({ account_id: _a, ...l }) => l);
  return {
    area: q.area, year: q.year, as_of: ctx.today, years: [...years].sort((a, b) => b - a), loans,
    totals: {
      principal: add(...loans.map((l) => l.principal)), paid: add(...loans.map((l) => l.paid)), due: add(...loans.map((l) => l.due)), interest: add(...loans.map((l) => l.interest)),
      loans: loans.length, active_loans: loans.filter((l) => l.status === 'DESEMBOLSADO').length, members: new Set(loans.map((l) => l.member_id)).size}};
}




/** Evolución año a año (un punto por cierre de período), sistema frente a cifras oficiales. */
export function evolution(ctx: ReadCtx) {
  const { repo } = ctx;
  const closings = repo.closings();
  const points = closings.map((c) => {
    const b = balanceAt(repo, c.end, ctx.today, c.official);
    const inc = loanIncome(repo, c.start, c.end, c.income.basis);
    const disbursed = repo.loans().filter((l) => l.disbursement_date && l.disbursement_date > c.start && l.disbursement_date <= c.end).length;
    return {
      closing_id: c.id, label: c.label, start: c.start, end: c.end, source: c.source,
      system: {
        socios: b.socios_con_saldo, capital_social: b.patrimonio.capital_social, capital_acumulado: add(b.patrimonio.capital_social, b.patrimonio.utilidades_capitalizadas),
        prestamos_otorgados: disbursed, ingresos_prestamos: inc.regular, dividendos: c.distributed, cartera: b.activos.cartera_regular, patrimonio: b.patrimonio.total},
      official: c.official ? {
        socios: c.official.members ?? null, capital_social: c.official.capital_social ?? null, prestamos_otorgados: c.official.prestamos_otorgados ?? null,
        ingresos_prestamos: c.official.ingresos_prestamos ?? null, dividendos: c.official.dividendos ?? null, cartera: c.official.cartera ?? null, patrimonio: c.official.patrimonio ?? null} : null};
  });
  // Ingresos anuales históricos que solo existen en los informes (2014–2021).
  const history = (repo.ws.read<{ income_history?: { label: string; amount: string }[] }>(P.importReport)?.income_history) ?? [];
  return { points, income_history: history, years: [...new Set(repo.loans().flatMap((l) => (l.disbursement_date ? [Number(l.disbursement_date.slice(0, 4))] : [])))].sort() };
}


