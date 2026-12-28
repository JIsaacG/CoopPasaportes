import { paymentReportGroup, proofIsPending, type AccountMovement, type AccountMovements, type AuditEntry, type JournalEntry } from '@coopasaportes/contracts';
import type { CommandCtx, HandlerOutput, ReadCtx } from '../core/executor.js';
import { loanView } from '../core/loanView.js';
import { deliveredOf, savingsBalances } from '../core/coop.js';
import { isPeriod, monthOf } from '../util/dates.js';
import { notFound, unprocessable } from '../errors.js';
import { assertProductScope, hasProductScope, inProductScope, visibleAccountIds } from '../auth/scope.js';
import { ZERO, add, gt, max0, sub } from '../util/money.js';

const name = (m: { first_names: string; last_names: string }): string => `${m.first_names} ${m.last_names}`;

/** Cuentas de caja y bancos que ve la sesión: el administrador de un producto, solo las de su área (si gerencia las asignó). */
export function visibleAccounts(ctx: ReadCtx) {
  const ids = visibleAccountIds(ctx.actor, ctx.repo.settings());
  return ctx.repo.accounts().filter((a) => !ids || ids.includes(a.id)).sort((a, b) => a.code.localeCompare(b.code));
}

export function dashboard(ctx: ReadCtx) {
  const { repo, today } = ctx;
  const members = repo.members();
  const period = monthOf(today);
  const current = repo.obligations(period);
  // Una cuenta por producto cuenta solo sus préstamos (en PostgreSQL RLS ya los limita; aquí también con documentos).
  const loans = repo.loans().filter((l) => inProductScope(ctx.actor, l.product_code));
  const disbursed = loans.filter((l) => l.status === 'DESEMBOLSADO').map((l) => loanView(l, today));
  const overdue = disbursed.filter((l) => (l.summary?.overdue_days ?? 0) > 0);
  const pendingApproval = loans.filter((l) => l.status === 'SOLICITADO' || l.status === 'EN_REVISION');
  const accounts = visibleAccounts(ctx);
  const savings = repo.allSavings().map((a) => savingsBalances(a.moves, today));
  // Una cuenta por producto ve solo el ahorro de su área: aportaciones con la Cuenta General, aportaciones con aportaciones.
  const seesRegular = inProductScope(ctx.actor, 'NORMAL');
  const seesaportaciones = inProductScope(ctx.actor, );
  const pendingPrev = repo.allObligations().filter((o) => o.period < period && gt(o.expected, o.paid));
  // Pagos que reportaron los socios desde su portal y esperan verificación (solo los de los productos que opera la cuenta).
  const reportsPending = repo.paymentReports().filter((r) => !r.decision && inProductScope(ctx.actor, r.product_code));
  const alerts: { level: 'info' | 'warning' | 'danger'; code: string; message: string }[] = [];
  // En coopasaportes la aportación es libre (L. 500 sugeridos): no se avisa por obligaciones sin preparar.
  if (!repo.settings().coop_rules && !repo.ws.has(`state/obligations/${period}.json`)) alerts.push({ level: 'warning', code: 'OBLIGATIONS_NOT_GENERATED', message: `Aún no se generaron las aportaciones esperadas de ${period}` });
  if (overdue.length) alerts.push({ level: 'danger', code: 'LOANS_OVERDUE', message: `${overdue.length} préstamo(s) con atraso` });
  if (pendingApproval.length) alerts.push({ level: 'info', code: 'LOANS_PENDING', message: `${pendingApproval.length} solicitud(es) pendientes de decisión` });
  if (pendingPrev.length) alerts.push({ level: 'warning', code: 'CONTRIBUTIONS_PENDING_PREVIOUS', message: `${pendingPrev.length} aportación(es) pendientes de períodos anteriores` });
  return {
    as_of: today,
    members: {
      active: members.filter((m) => m.status === 'ACTIVO' && (m.kind ?? 'SOCIO') === 'SOCIO').length,
      clients: members.filter((m) => m.status === 'ACTIVO' && m.kind === 'CLIENTE').length,
      draft: members.filter((m) => m.status === 'BORRADOR').length, total: members.length},
    contributions: { period, expected: add(...current.map((o) => o.expected)), received: add(...current.map((o) => o.paid)), pending_count: current.filter((o) => gt(o.expected, o.paid)).length, overdue_previous: add(...pendingPrev.map((o) => sub(o.expected, o.paid))) },
    portfolio: {
      active_loans: disbursed.length,
      principal_outstanding: add(...disbursed.map((l) => l.summary?.outstanding ?? ZERO)),
      interest_due: add(...disbursed.map((l) => l.summary?.interest ?? ZERO)),
      late_due: add(...disbursed.map((l) => l.summary?.late ?? ZERO)),
      overdue_loans: overdue.length},
    loans_pending_decision: pendingApproval.length,
    // Peticiones que los socios hicieron desde su portal y esperan que la administración del producto las registre o las rechace.
    loan_requests_pending: repo.loanRequests().filter((r) => !r.decision && inProductScope(ctx.actor, r.product_code)).length,
    // Créditos y Ahorro tienen cada uno su bandeja y su contador.
    payment_reports_pending: reportsPending.length,
    payment_reports_pending_by: {
      CREDITO: reportsPending.filter((r) => paymentReportGroup(r.kind) === 'CREDITO').length,
      AHORRO: reportsPending.filter((r) => paymentReportGroup(r.kind) === 'AHORRO').length},
    savings: {
      regular: seesRegular ? add(...savings.map((b) => b.regular)) : ZERO, aportaciones: seesaportaciones ? add(...savings.map((b) => b.aportaciones)) : ZERO,
      accounts: savings.filter((b) => (seesRegular && gt(b.regular, ZERO)) || (seesaportaciones && gt(b.aportaciones, ZERO))).length},
    users_active: repo.users().filter((u) => u.active && u.role !== 'SOCIO').length,
    treasury: { accounts: accounts.map((a) => ({ id: a.id, code: a.code, name: a.name, kind: a.kind, balance: a.balance })), total: add(...accounts.map((a) => a.balance)) },
    alerts};
}

const bucket = (days: number): string => (days <= 0 ? 'AL_DIA' : days <= 30 ? '1-30' : days <= 60 ? '31-60' : days <= 90 ? '61-90' : '90+');

export function portfolioReport(ctx: ReadCtx) {
  const { repo, today } = ctx;
  const rows = repo.loans().filter((l) => l.status === 'DESEMBOLSADO' && inProductScope(ctx.actor, l.product_code)).map((l) => {
    const v = loanView(l, today);
    const m = repo.member(l.member_id);
    const s = v.summary;
    return {
      loan_id: l.id, number: l.number, member_id: m.id, member_code: m.code, member_name: name(m), product_code: l.product_code,
      principal: deliveredOf(l), outstanding: s?.outstanding ?? ZERO, interest_due: s?.interest ?? ZERO, late_due: s?.late ?? ZERO, fees_due: s?.fees ?? ZERO,
      total_due: s?.total_due ?? ZERO, overdue_days: s?.overdue_days ?? 0, bucket: bucket(s?.overdue_days ?? 0), next_due: s?.next_due ?? null};
  });
  const aging: Record<string, { loans: number; outstanding: string }> = {};
  for (const r of rows) {
    const b = aging[r.bucket] ?? { loans: 0, outstanding: ZERO };
    aging[r.bucket] = { loans: b.loans + 1, outstanding: add(b.outstanding, r.outstanding) };
  }
  return {
    as_of: today, rows, aging,
    totals: { principal: add(...rows.map((r) => r.principal)), outstanding: add(...rows.map((r) => r.outstanding)), interest_due: add(...rows.map((r) => r.interest_due)), late_due: add(...rows.map((r) => r.late_due)) }};
}

export function journalList(ctx: ReadCtx, q: { from?: string | undefined; to?: string | undefined; limit?: number | undefined }): JournalEntry[] {
  return ctx.repo.journalEntries()
    .filter((e) => (!q.from || e.date >= q.from) && (!q.to || e.date <= q.to))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, q.limit ?? 500);
}

export function cashReport(ctx: ReadCtx, q: { from?: string | undefined; to?: string | undefined }) {
  const entries = journalList(ctx, { ...q, limit: 100000 });
  const accounts = visibleAccounts(ctx).map((a) => {
    const key = `TESORERIA:${a.code}`;
    const movements = entries.flatMap((e) => e.lines.filter((l) => l.account === key).map((l) => ({ date: e.date, entry_id: e.id, description: e.description, debit: l.debit, credit: l.credit })));
    return { id: a.id, code: a.code, name: a.name, kind: a.kind, balance: a.balance, total_in: add(...movements.map((m) => m.debit)), total_out: add(...movements.map((m) => m.credit)), movements };
  });
  return { from: q.from ?? null, to: q.to ?? null, accounts, total_balance: add(...accounts.map((a) => a.balance)) };
}

/**
 * Movimientos de una cuenta de caja o banco, del más reciente al más antiguo. Cada cobro trae su recibo, el afiliado (socio o
 * no socio) y quién subió el comprobante; los desembolsos y retiros traen el afiliado. El nombre del afiliado solo va a quien
 * puede ver afiliados (members.read); el resto ve el código.
 */
export function accountMovements(ctx: ReadCtx, accountId: string): AccountMovements {
  const { repo } = ctx;
  const account = repo.account(accountId);
  // El administrador de un producto ve solo las cuentas de su área (otra se responde como inexistente).
  const ids = visibleAccountIds(ctx.actor, repo.settings());
  if (ids && !ids.includes(account.id)) throw notFound('Cuenta');
  const key = `TESORERIA:${account.code}`;
  const showNames = ctx.permissions.includes('members.read');
  const members = new Map(repo.members().map((m) => [m.id, m]));
  const users = repo.users();
  const userById = new Map(users.map((u) => [u.id, u]));
  const userByName = new Map(users.map((u) => [u.username.toLowerCase(), u]));
  const who = (memberId: string | undefined): AccountMovement['member'] => {
    const m = memberId ? members.get(memberId) : undefined;
    return m ? { id: m.id, code: m.code, name: showNames ? name(m) : null, kind: m.kind ?? 'SOCIO' } : null;
  };
  // Asiento → recibo (el cobro o su reverso), préstamo (desembolso, por el número en la línea) o movimiento de ahorro (retiro).
  const receipts = repo.receipts();
  const byEntry = new Map<string, { r: (typeof receipts)[number]; reversal: boolean }>();
  for (const r of receipts) {
    if (r.journal_entry_id) byEntry.set(r.journal_entry_id, { r, reversal: false });
    if (r.reversal?.journal_entry_id) byEntry.set(r.reversal.journal_entry_id, { r, reversal: true });
  }
  const loanMember = new Map(repo.loans().map((l) => [l.number, l.member_id]));
  const savingsMember = new Map<string, string>();
  for (const a of repo.allSavings()) for (const m of a.moves) if (m.command_id && !m.receipt_id) savingsMember.set(m.command_id, m.member_id);

  const fromReceipt = (r: (typeof receipts)[number], reversal: boolean): Pick<AccountMovement, 'source' | 'receipt' | 'member' | 'proof_uploaded' | 'registered_by'> => {
    const up = r.proof ? userByName.get(r.proof.uploaded_by.toLowerCase()) : undefined;
    return {
      source: reversal ? 'REVERSO_RECIBO' : 'RECIBO',
      receipt: { id: r.id, folio: r.folio, method: r.method, external_ref: r.external_ref, reversed: Boolean(r.reversed_by), has_proof: Boolean(r.proof), proof_pending: proofIsPending(r) },
      member: who(r.member_id),
      // Un usuario SOCIO es el propio afiliado (pago reportado desde su portal y aprobado por el personal).
      proof_uploaded: r.proof ? { name: up?.display_name ?? r.proof.uploaded_by, by_member: up?.role === 'SOCIO', at: r.proof.uploaded_at } : null,
      registered_by: userById.get(r.created_by)?.display_name ?? null};
  };

  const rows: (AccountMovement & { order: string })[] = [];
  const seen = new Set<string>();
  for (const e of repo.journalEntries()) {
    const lines = e.lines.filter((l) => l.account === key);
    if (!lines.length) continue;
    const link = byEntry.get(e.id);
    if (link) seen.add(link.r.id);
    const loanNo = lines.map((l) => l.memo).find((m) => m && loanMember.has(m));
    const base = link ? fromReceipt(link.r, link.reversal)
      : loanNo ? { source: 'DESEMBOLSO' as const, receipt: null, member: who(loanMember.get(loanNo)), proof_uploaded: null, registered_by: null }
      : savingsMember.has(e.event_id) ? { source: 'AHORRO' as const, receipt: null, member: who(savingsMember.get(e.event_id)), proof_uploaded: null, registered_by: null }
      : { source: 'OTRO' as const, receipt: null, member: null, proof_uploaded: null, registered_by: null };
    rows.push({
      entry_id: e.id, date: e.date, description: e.description,
      amount_in: add(...lines.map((l) => l.debit)), amount_out: add(...lines.map((l) => l.credit)), ...base,
      order: link ? (link.reversal ? link.r.reversal?.at ?? '' : link.r.created_at) : ''});
  }
  // Cobros de esta cuenta sin asiento enlazado (por ejemplo, datos antiguos): se muestran igual, con su recibo.
  for (const r of receipts) {
    if (r.account_id !== account.id || seen.has(r.id)) continue;
    rows.push({ entry_id: `recibo:${r.id}`, date: r.business_date, description: `Recibo ${r.folio}`, amount_in: r.total, amount_out: ZERO, ...fromReceipt(r, false), order: r.created_at });
  }
  rows.sort((a, b) => b.date.localeCompare(a.date) || b.order.localeCompare(a.order));
  const movements = rows.map(({ order: _o, ...m }) => m);
  return { account, movements, total_in: add(...movements.map((m) => m.amount_in)), total_out: add(...movements.map((m) => m.amount_out)) };
}

export function contributionsReport(ctx: ReadCtx, q: { period?: string | undefined }) {
  if (hasProductScope(ctx.actor)) assertProductScope(ctx.actor, 'NORMAL', 'ver las aportaciones del mes');
  const period = q.period ?? monthOf(ctx.today);
  if (!isPeriod(period)) throw unprocessable('INVALID_PERIOD', 'Período inválido (YYYY-MM)');
  const members = new Map(ctx.repo.members().map((m) => [m.id, m]));
  const rows = ctx.repo.obligations(period).map((o) => {
    const m = members.get(o.member_id);
    return { ...o, member_code: m?.code ?? '', member_name: m ? name(m) : '', pending: max0(sub(o.expected, o.paid)) };
  }).sort((a, b) => a.member_code.localeCompare(b.member_code));
  return { period, rows, totals: { expected: add(...rows.map((r) => r.expected)), received: add(...rows.map((r) => r.paid)), pending: add(...rows.map((r) => r.pending)) } };
}

export function auditList(ctx: ReadCtx, q: { limit?: number | undefined; entity?: string | undefined; entity_id?: string | undefined; actor?: string | undefined }): AuditEntry[] {
  return ctx.repo.auditEntries()
    .filter((a) => (!q.entity || a.entity === q.entity) && (!q.entity_id || a.entity_id === q.entity_id) && (!q.actor || a.actor === q.actor))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, q.limit ?? 300);
}

/** Exporta todo el estado (sin hashes de contraseña) y deja constancia en la bitácora. */
export function backupExport(ctx: CommandCtx): HandlerOutput<{ exported_at: string; files: Record<string, unknown> }> {
  const files: Record<string, unknown> = {};
  for (const p of ctx.repo.ws.list('')) {
    const v = ctx.repo.ws.read<unknown>(p);
    files[p] = p.startsWith('config/access/') && v && typeof v === 'object' ? { ...(v as object), password_hash: '[REDACTADO]' } : v;
  }
  return { data: { exported_at: ctx.now, files }, type: 'backup.exported', audit: [{ action: 'backup.export', entity: 'backup', entity_id: ctx.commandId, detail: { files: Object.keys(files).length } }] };
}
