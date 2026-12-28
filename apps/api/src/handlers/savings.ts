import { MOVEMENT_PRODUCT, type Member, type SavingsMove } from '@coopasaportes/contracts';
import { assertProductAccount, assertProductScope } from '../auth/scope.js';
import { cmDividendDetail } from '@coopasaportes/domain';
import { regularFlows, rulesOf, savingsBalances, sortMoves } from '../core/coop.js';
import type { CommandCtx, HandlerOutput, ReadCtx } from '../core/executor.js';
import { ACC, cr, dr } from '../core/ledger.js';
import { isActiveStatus } from '../core/loanView.js';
import { conflict, unprocessable } from '../errors.js';
import { add, gt, m2, sub, ZERO } from '../util/money.js';

/** Fecha del último cierre confirmado (inicio del período en curso para el dividendo). */
export function lastClosingEnd(ctx: ReadCtx | CommandCtx): string | null {
  const c = ctx.repo.closings().filter((x) => x.status === 'CONFIRMADO');
  return c.length ? (c[c.length - 1] as { end: string }).end : null;
}

/** «Registro de cuenta» del socio: movimientos con saldo corrido y el dividendo que lleva ganado en el período abierto. */
export function getSavings(ctx: ReadCtx, memberId: string) {
  const member = ctx.repo.member(memberId);
  const moves = sortMoves(ctx.repo.savings(memberId).moves);
  let regular = '0.00';
  let aportaciones = '0.00';
  const rows = moves.map((m) => {
    if (m.kind === 'APORTE' || m.kind === 'DIVIDENDO') regular = add(regular, m.amount);
    else if (m.kind === 'RETIRO') regular = sub(regular, m.amount);
    else if (m.kind === ) aportaciones = add(aportaciones, m.amount);
    else aportaciones = sub(aportaciones, m.amount);
    return { ...m, balance: regular, aportaciones_balance: aportaciones };
  });
  const start = lastClosingEnd(ctx);
  const rate = rulesOf(ctx.repo).dividend_monthly_rate;
  const open = start && start < ctx.today
    ? cmDividendDetail({ opening: savingsBalances(moves, start).regular, flows: regularFlows(moves), start, end: ctx.today, monthlyRate: rate })
    : null;
  const closings = ctx.repo.closings().filter((c) => c.status === 'CONFIRMADO').map((c) => {
    const row = c.rows.find((r) => r.member_id === memberId);
    return row ? { closing_id: c.id, label: c.label, start: c.start, end: c.end, factor: c.factor, theoretical: row.theoretical, adjusted: row.adjusted, official: row.official ?? null, detail: row.detail, source: c.source } : null;
  }).filter(Boolean);
  return {
    member_id: memberId, member_name: `${member.first_names} ${member.last_names}`, member_code: member.code, kind: member.kind ?? 'SOCIO',
    balances: savingsBalances(moves), rows,
    open_period: open ? { start, end: ctx.today, monthly_rate: rate, estimate: open.total, detail: open.lines, note: 'Estimado antes del ajuste a la utilidad real del cierre.' } : null,
    closings};
}

function move(ctx: CommandCtx, memberId: string, m: Pick<SavingsMove, 'date' | 'kind' | 'amount' | 'note' | 'ref'>): SavingsMove {
  return { id: ctx.newId(), member_id: memberId, source: 'SISTEMA', command_id: ctx.commandId, ...m, amount: m2(m.amount) };
}

/** Retiro parcial autorizado (de aportaciones o del aportaciones). */
export function withdrawSavings(ctx: CommandCtx, a: { member_id: string; kind: 'RETIRO' | ; amount: string; date: string; account_id: string; reason: string }): HandlerOutput<SavingsMove> {
  const { repo } = ctx;
  assertProductScope(ctx.actor, a.kind === 'RETIRO' ? MOVEMENT_PRODUCT.CONTRIBUTION : MOVEMENT_PRODUCT.aportaciones, 'registrar retiros');
  const member = repo.member(a.member_id);
  if (a.date > ctx.today) throw unprocessable('FUTURE_DATE', 'La fecha no puede ser futura', { date: 'Fecha futura' });
  const b = savingsBalances(repo.savings(member.id).moves);
  const available = a.kind === 'RETIRO' ? b.regular : b.aportaciones;
  if (gt(a.amount, available)) throw unprocessable('INSUFFICIENT_SAVINGS', `Solo hay ${available} disponibles`, { amount: `Máximo ${available}` });
  const account = repo.account(a.account_id);
  assertProductAccount(ctx.actor, repo.settings(), [a.kind === 'RETIRO' ? MOVEMENT_PRODUCT.CONTRIBUTION : MOVEMENT_PRODUCT.aportaciones], account.id, 'pagar este retiro');
  if (gt(a.amount, account.balance)) throw unprocessable('INSUFFICIENT_FUNDS', `La cuenta ${account.name} tiene ${account.balance}`);
  const m = move(ctx, member.id, { date: a.date, kind: a.kind, amount: a.amount, note: a.reason, ref: a.kind === 'RETIRO' ? 'Retiro parcial' : 'Retiro de aportaciones' });
  repo.addSavingsMoves(member.id, [m]);
  repo.saveAccount({ ...account, balance: sub(account.balance, a.amount) });
  ctx.entry(a.date, `${m.ref} ${member.code}`, [dr(a.kind === 'RETIRO' ? ACC.APORTACIONES : ACC.aportaciones, a.amount), cr(ACC.treasury(account.code), a.amount)]);
  return { data: m, type: 'savings.withdrawn', audit: [{ action: 'savings.withdraw', entity: 'member', entity_id: member.id, detail: { member_id: member.id, kind: a.kind, amount: m2(a.amount), reason: a.reason } }] };
}

/**
 * Liquidación del socio que se retira (como la carta de Gabriel Figueroa, dic-2023): se le reconoce el interés del período
 * en curso a la tasa diaria (sin ajuste), se paga todo su ahorro y queda RETIRADO.
 */
export function liquidateMember(ctx: CommandCtx, a: { member_id: string; date: string; account_id: string; reason: string }): HandlerOutput<{ member: Member; interest: string; total: string; aportaciones: string }> {
  const { repo } = ctx;
  assertProductScope(ctx.actor, MOVEMENT_PRODUCT.CONTRIBUTION, 'liquidar socios');
  assertProductScope(ctx.actor, MOVEMENT_PRODUCT.aportaciones, 'liquidar socios');
  const member = repo.member(a.member_id);
  if (member.status === 'RETIRADO') throw conflict('ALREADY_RETIRED', 'El socio ya está retirado');
  if (a.date > ctx.today) throw unprocessable('FUTURE_DATE', 'La fecha no puede ser futura', { date: 'Fecha futura' });
  const open = repo.loans().filter((l) => l.member_id === member.id && isActiveStatus(l.status));
  if (open.length) throw unprocessable('HAS_OPEN_LOANS', `Tiene ${open.length} préstamo(s) vigentes; deben cancelarse antes de liquidar`);
  const moves = repo.savings(member.id).moves;
  const start = lastClosingEnd(ctx);
  const rate = rulesOf(repo).dividend_monthly_rate;
  const interest = start && start < a.date
    ? cmDividendDetail({ opening: savingsBalances(moves, start).regular, flows: regularFlows(moves), start, end: a.date, monthlyRate: rate }).total
    : ZERO;
  const b = savingsBalances(moves);
  const total = add(b.regular, interest);
  const account = repo.account(a.account_id);
  const cash = add(total, b.aportaciones);
  if (gt(cash, account.balance)) throw unprocessable('INSUFFICIENT_FUNDS', `La cuenta ${account.name} tiene ${account.balance} y se necesitan ${cash}`);
  const out: SavingsMove[] = [];
  if (gt(interest, ZERO)) out.push(move(ctx, member.id, { date: a.date, kind: 'DIVIDENDO', amount: interest, note: `Interés del ${start} al ${a.date} a ${Number(rate) * 100} % mensual (diario)`, ref: 'Liquidación' }));
  if (gt(total, ZERO)) out.push(move(ctx, member.id, { date: a.date, kind: 'RETIRO', amount: total, note: `Liquidación: ${a.reason}`, ref: 'Liquidación' }));
  if (gt(b.aportaciones, ZERO)) out.push(move(ctx, member.id, { date: a.date, kind: amount: b.aportaciones, note: 'Liquidación', ref: 'Liquidación' }));
  repo.addSavingsMoves(member.id, out);
  repo.saveAccount({ ...account, balance: sub(account.balance, cash) });
  ctx.entry(a.date, `Liquidación de ${member.code}`, [
    dr(ACC.APORTACIONES, b.regular), dr(ACC.RESULTADOS, interest, 'Interés del período en curso'), dr(ACC.aportaciones, b.aportaciones), cr(ACC.treasury(account.code), cash)]);
  const next: Member = { ...member, status: 'RETIRADO', status_reason: a.reason, updated_at: ctx.now, revision: member.revision + 1 };
  repo.saveMember(next);
  return {
    data: { member: next, interest, total, aportaciones: b.aportaciones }, type: 'member.liquidated',
    audit: [{ action: 'member.liquidate', entity: 'member', entity_id: member.id, detail: { member_id: member.id, interest, total, aportaciones: b.aportaciones, reason: a.reason } }]};
}
