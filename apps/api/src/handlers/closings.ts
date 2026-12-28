import type { Closing, ClosingInput, ClosingRow, OfficialFigures } from '@coopasaportes/contracts';
import { cmDistribute, cmDividendDetail } from '@coopasaportes/domain';
import { coopInterestBetween, coopInterestCollected, isCoop, regularFlows, rulesOf, savingsBalances } from '../core/coop.js';
import type { CommandCtx, HandlerOutput, ReadCtx } from '../core/executor.js';
import { ACC, cr, dr } from '../core/ledger.js';
import type { Repo } from '../core/repo.js';
import { conflict, unprocessable } from '../errors.js';
import { add, gt, m2, sub, ZERO } from '../util/money.js';

const name = (m: { first_names: string; last_names: string }): string => `${m.first_names} ${m.last_names}`;

export type IncomeBasis = 'COBRADO' | 'CAUSADO';
type LoanIncomeRow = { loan_id: string; member_id: string; product_code: string; interest: string; accrued: string; collected: string };

/**
 * Ingresos por intereses de préstamos en (start, end]. Se miden de dos formas:
 *  - COBRADO: la parte de cada pago que cubrió interés, en la fecha del pago (informe 2025-2026).
 *  - CAUSADO: el interés de cada cuota que vence en el período, se haya pagado o se haya sumado al saldo (informes 2022-2025).
 * `interest` y los totales usan la base pedida.
 */
export function loanIncome(repo: Repo, start: string, end: string, basis: IncomeBasis = rulesOf(repo).income_basis ?? 'COBRADO') {
  const byLoan: LoanIncomeRow[] = [];
  for (const l of repo.loans()) {
    if (!l.disbursement_date || l.disbursement_date > end) continue;
    let accrued = ZERO, collected = ZERO;
    if (isCoop(l)) {
      accrued = coopInterestBetween(l, start, end);
      collected = coopInterestCollected(l, start, end);
    } else {
      collected = add(...repo.receipts().filter((r) => !r.reversed_by && r.business_date > start && r.business_date <= end)
        .flatMap((r) => r.allocations.filter((x) => x.loan_id === l.id && (x.component === 'INTEREST' || x.component === 'LATE' || x.component === 'FEES')).map((x) => x.amount)));
      accrued = collected;
    }
    if (gt(accrued, ZERO) || gt(collected, ZERO)) byLoan.push({ loan_id: l.id, member_id: l.member_id, product_code: l.product_code, accrued, collected, interest: basis === 'CAUSADO' ? accrued : collected });
  }
  const sum = (rows: LoanIncomeRow[], k: 'interest' | 'accrued' | 'collected') => add(...rows.map((x) => x[k]));
  const reg = byLoan.filter((x) => x.product_code !== );
  const spin = byLoan.filter((x) => x.product_code === );
  return {
    basis, regular: sum(reg, 'interest'), general: sum(spin, 'interest'),
    regular_accrued: sum(reg, 'accrued'), regular_collected: sum(reg, 'collected'), by_loan: byLoan};
}

/** Sobrantes de pago (lo pagado de más al cancelar un préstamo) cobrados en (start, end]: ingreso de la cooperativa. */
export function surplusIncome(repo: Repo, start: string, end: string): string {
  return add(...repo.receipts().filter((r) => !r.reversed_by && r.business_date > start && r.business_date <= end)
    .flatMap((r) => r.allocations.filter((x) => x.component === 'SURPLUS').map((x) => x.amount)));
}

export interface ComputeOptions {
  /** Al recalcular un cierre ya registrado, se excluyen sus propios dividendos. */
  excludeClosingId?: string;
  /** Utilidad fija (cierres históricos: la que aprobó la asamblea) en lugar de la calculada. */
  utilityOverride?: string;
}

/** Cálculo completo de un cierre (no guarda nada). */
export function computeClosing(repo: Repo, input: ClosingInput, opts: ComputeOptions = {}): Omit<Closing, 'id' | 'status' | 'source' | 'confirmed_at' | 'confirmed_by'> {
  if (input.end <= input.start) throw unprocessable('INVALID_RANGE', 'La fecha de cierre debe ser posterior al inicio', { end: 'Posterior al inicio' });
  const rate = rulesOf(repo).dividend_monthly_rate;
  const inc = loanIncome(repo, input.start, input.end, input.income_basis);
  const otherTotal = add(...input.other_income.map((o) => o.amount));
  const surpluses = surplusIncome(repo, input.start, input.end);
  const income = {
    loans: inc.regular, general: inc.general, other: input.other_income.map((o) => ({ name: o.name, amount: m2(o.amount) })), total: add(inc.regular, inc.general, otherTotal, surpluses),
    basis: inc.basis, loans_accrued: inc.regular_accrued, loans_collected: inc.regular_collected, ...(gt(surpluses, ZERO) ? { surpluses } : {})};
  const expenses = input.expenses.map((e) => ({ name: e.name, amount: m2(e.amount) }));
  const utility = opts.utilityOverride ?? sub(income.total, add(...expenses.map((e) => e.amount)));

  const rows: ClosingRow[] = [];
  for (const m of repo.members()) {
    if ((m.kind ?? 'SOCIO') !== 'SOCIO') continue;
    const all = repo.savings(m.id).moves.filter((x) => !opts.excludeClosingId || x.closing_id !== opts.excludeClosingId);
    const opening = savingsBalances(all, input.start).regular;
    const flows = regularFlows(all).filter((f) => f.date > input.start && f.date <= input.end);
    if (!gt(opening, ZERO) && flows.length === 0) continue;
    // Quien se liquidó antes del cierre ya cobró su interés al retirarse: no participa del reparto.
    if (!gt(savingsBalances(all, input.end).regular, '0.99')) continue;
    const d = cmDividendDetail({ opening, flows, start: input.start, end: input.end, monthlyRate: rate });
    const deposits = add(...flows.filter((f) => !f.amount.startsWith('-')).map((f) => f.amount));
    const withdrawals = add(...flows.filter((f) => f.amount.startsWith('-')).map((f) => f.amount.slice(1)));
    rows.push({ member_id: m.id, member_code: m.code, member_name: name(m), opening, deposits, withdrawals, theoretical: d.total, adjusted: ZERO, detail: d.lines });
  }
  const dist = cmDistribute(rows.map((r) => ({ id: r.member_id, theoretical: r.theoretical })), utility);
  const adj = new Map(dist.rows.map((r) => [r.id, r.adjusted]));
  for (const r of rows) r.adjusted = adj.get(r.member_id) ?? ZERO;
  rows.sort((a, b) => a.member_code.localeCompare(b.member_code));
  return {
    label: input.label, start: input.start, end: input.end, monthly_rate: rate, income, expenses, utility,
    theoretical_total: add(...rows.map((r) => r.theoretical)), factor: dist.factor, distributed: dist.distributed, surplus: dist.surplus, rows};
}

function lastConfirmed(repo: Repo): Closing | null {
  const list = repo.closings().filter((c) => c.status === 'CONFIRMADO');
  return list.length ? (list[list.length - 1] as Closing) : null;
}

export function previewClosing(ctx: ReadCtx, input: ClosingInput) {
  const prev = lastConfirmed(ctx.repo);
  return { ...computeClosing(ctx.repo, input), previous_end: prev?.end ?? null };
}

/** Sugerencia para el período abierto: desde el último cierre hasta hoy. */
export function suggestClosing(ctx: ReadCtx) {
  const prev = lastConfirmed(ctx.repo);
  const start = prev?.end ?? ctx.today;
  return { start, end: ctx.today, label: `Período ${start.slice(0, 4)}-${ctx.today.slice(0, 4)}`, previous: prev ? { id: prev.id, label: prev.label, end: prev.end } : null };
}

/** Confirma el cierre: guarda el cálculo y capitaliza el dividendo ajustado en la cuenta de cada socio. */
export function confirmClosing(ctx: CommandCtx, input: ClosingInput): HandlerOutput<Closing> {
  const { repo } = ctx;
  const prev = lastConfirmed(repo);
  if (prev && input.start !== prev.end) throw conflict('CLOSING_GAP', `El período debe empezar donde terminó el último cierre (${prev.end})`);
  if (input.end > ctx.today) throw unprocessable('FUTURE_DATE', 'No se puede cerrar un período que todavía no termina', { end: 'Fecha futura' });
  const calc = computeClosing(repo, input);
  if (!gt(calc.utility, ZERO)) throw unprocessable('NO_UTILITY', 'La utilidad del período es cero o negativa; no hay dividendos que repartir');
  const closing: Closing = { ...calc, id: ctx.newId(), status: 'CONFIRMADO', source: 'SISTEMA', confirmed_at: ctx.now, confirmed_by: ctx.actor.id };
  for (const r of closing.rows) {
    if (!gt(r.adjusted, ZERO)) continue;
    repo.addSavingsMoves(r.member_id, [{
      id: ctx.newId(), member_id: r.member_id, date: input.end, kind: 'DIVIDENDO', amount: r.adjusted,
      note: `Intereses ganados y capitalizados ${input.start} al ${input.end}`, ref: closing.label, source: 'SISTEMA', closing_id: closing.id, command_id: ctx.commandId}]);
  }
  repo.saveClosing(closing);
  ctx.entry(input.end, `Cierre ${closing.label}: dividendos capitalizados`, [dr(ACC.RESULTADOS, closing.distributed), cr(ACC.APORTACIONES, closing.distributed)]);
  return {
    data: closing, type: 'closing.confirmed',
    audit: [{ action: 'closing.confirm', entity: 'closing', entity_id: closing.id, detail: { label: closing.label, start: input.start, end: input.end, utility: closing.utility, distributed: closing.distributed, factor: closing.factor, members: closing.rows.length } }]};
}

export function listClosings(ctx: ReadCtx) {
  return ctx.repo.closings().map(({ rows, ...c }) => ({ ...c, members: rows.length, official_total: rows.some((r) => r.official != null) ? add(...rows.map((r) => r.official ?? ZERO)) : null }));
}

export const getClosing = (ctx: ReadCtx, id: string): Closing => ctx.repo.closing(id);

/** Usado por el importador: registra un cierre histórico con las cifras oficiales y el recálculo del sistema. */
export function historicalClosing(repo: Repo, a: { id: string; label: string; start: string; end: string; basis: IncomeBasis; official: OfficialFigures; otherIncome: { name: string; amount: string }[]; expenses: { name: string; amount: string }[]; officialDividends: Map<string, string>; utilityOverride: string }): Closing {
  const calc = computeClosing(repo, { label: a.label, start: a.start, end: a.end, income_basis: a.basis, other_income: a.otherIncome, expenses: a.expenses }, { excludeClosingId: a.id, utilityOverride: a.utilityOverride });
  const known = new Set(calc.rows.map((r) => r.member_id));
  for (const [memberId, amount] of a.officialDividends) {
    if (known.has(memberId)) continue;
    const m = repo.member(memberId);
    calc.rows.push({ member_id: memberId, member_code: m.code, member_name: name(m), opening: ZERO, deposits: ZERO, withdrawals: ZERO, theoretical: ZERO, adjusted: ZERO, detail: [], official: amount });
  }
  for (const r of calc.rows) r.official = a.officialDividends.get(r.member_id) ?? '0.00';
  calc.rows.sort((x, y) => x.member_code.localeCompare(y.member_code));
  return { ...calc, id: a.id, status: 'CONFIRMADO', source: 'IMPORTADO', confirmed_at: `${a.end}T12:00:00.000Z`, confirmed_by: 'importación', official: a.official };
}
