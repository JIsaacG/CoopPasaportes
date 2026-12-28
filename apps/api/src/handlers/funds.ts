import type { LendingMove, LendingView, PendingDelivery } from '@coopasaportes/contracts';
import type { ReadCtx } from '../core/executor.js';
import { ACC } from '../core/ledger.js';
import { add, gt, m2, sub, ZERO } from '../util/money.js';
import { deliveredOf, liveDraws, pendingDeliveryOf } from '../core/coop.js';
import { inProductScope, visibleAccountIds } from '../auth/scope.js';

/**
 * Dinero para prestar: el saldo de las cuentas de caja y bancos activas (donde entran los aportes y los pagos) y
 * lo aprobado que todavía no se entregó, que saldrá de esas cuentas al entregarse.
 */
const visible = (ctx: ReadCtx) => {
  const ids = visibleAccountIds(ctx.actor, ctx.repo.settings());
  return ctx.repo.accounts().filter((a) => !ids || ids.includes(a.id));
};

/**
 * El administrador de un producto ve el dinero de las cuentas de su área y lo comprometido de su producto: lo aprobado que
 * no se ha entregado y lo que falta entregar de los préstamos entregados por partes (el más antiguo primero).
 */
export function lendingView(ctx: ReadCtx): LendingView {
  const accounts = visible(ctx).filter((a) => a.active).sort((a, b) => a.code.localeCompare(b.code));
  const total = add(...accounts.map((a) => a.balance));
  const mine = ctx.repo.loans().filter((l) => inProductScope(ctx.actor, l.product_code));
  const approved = add(...mine.filter((l) => l.status === 'APROBADO').map((l) => l.contract?.simulation.net_disbursed ?? l.principal));
  const members = new Map(ctx.repo.members().map((m) => [m.id, m]));
  const pending_deliveries: PendingDelivery[] = mine.filter((l) => gt(pendingDeliveryOf(l), ZERO)).map((l) => {
    const m = members.get(l.member_id);
    const draws = liveDraws(l);
    return {
      loan_id: l.id, number: l.number, member_id: l.member_id, member_name: m ? `${m.first_names} ${m.last_names}` : '', product_code: l.product_code,
      approved: m2(l.principal), delivered: deliveredOf(l), pending: pendingDeliveryOf(l), last_draw_date: draws[draws.length - 1]?.date ?? l.disbursement_date ?? '',
      // Última fecha para entregar: debe quedar al menos un mes completo del plazo (antes del penúltimo vencimiento).
      deadline: l.schedule[l.schedule.length - 2]?.due_date ?? ''};
  }).sort((a, b) => (a.last_draw_date).localeCompare(b.last_draw_date) || a.number.localeCompare(b.number));
  const committed = add(approved, ...pending_deliveries.map((p) => p.pending));
  return { accounts, total, committed, available_after_committed: sub(total, committed), pending_deliveries };
}

/** Entradas y salidas de las cuentas de caja y bancos, la más reciente primero. */
export function lendingMoves(ctx: ReadCtx, q: { account_id?: string | undefined; limit?: number | undefined }): LendingMove[] {
  const accounts = visible(ctx).filter((a) => !q.account_id || a.id === q.account_id);
  const byKey = new Map(accounts.map((a) => [ACC.treasury(a.code), a]));
  return ctx.repo.journalEntries()
    .flatMap((e) => e.lines.flatMap((l, i) => {
      const a = byKey.get(l.account);
      return a ? [{ id: `${e.id}:${i}`, date: e.date, account_id: a.id, account_name: a.name, description: e.description, memo: l.memo ?? '', delta: sub(l.debit, l.credit) }] : [];
    }))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, q.limit ?? 200);
}
