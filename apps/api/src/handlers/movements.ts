import { MOVEMENT_PRODUCT, PRODUCT_AREAS, type AuditEntry, type ProductCode } from '@coopasaportes/contracts';
import type { CommandCtx, HandlerOutput, ReadCtx } from '../core/executor.js';
import type { Repo } from '../core/repo.js';
import { forbidden, unprocessable } from '../errors.js';

/** Operaciones con dinero o crédito que el administrador general revisa. */
export const MOVEMENT_ACTIONS: Record<string, string> = {
  'loan.request': 'Solicitud de crédito', 'loan.approve.first': 'Primera aprobación', 'loan.approve': 'Aprobación de crédito',
  'loan.reject': 'Rechazo de crédito', 'loan.disburse': 'Desembolso', 'receipt.create': 'Cobro', 'receipt.reverse': 'Anulación de cobro',
  'savings.withdraw': 'Retiro de ahorro', 'member.liquidate': 'Liquidación de socio', 'account.transfer': 'Traslado entre cuentas',
  'account.merge': 'Unificación de cuentas', 'loan.draw': 'Entrega de un préstamo por partes', 'loan.draw_reverse': 'Anulación de una entrega',
  'loan.draws_close': 'Cierre de lo que faltaba entregar'};
const REVIEW = 'movement.review';

export interface MovementReview { by: string; at: string; note: string }
export interface MovementRow {
  audit_id: string; at: string; actor: string; action: string; label: string; areas: string[]; products: ProductCode[];
  member_code: string | null; reference: string | null; amount: string | null; own: boolean; reviewed: MovementReview | null;
}

function productsOf(repo: Repo, a: AuditEntry): ProductCode[] {
  const d = (a.detail ?? {}) as Record<string, unknown>;
  if (a.entity === 'loan') {
    const l = repo.loans().find((x) => x.id === a.entity_id);
    return l ? [l.product_code] : [];
  }
  if (a.entity === 'receipt') {
    const r = repo.receipts().find((x) => x.id === a.entity_id);
    if (!r) return [];
    const set = new Set<ProductCode>(r.allocations.map((x) => (x.loan_id ? repo.loans().find((l) => l.id === x.loan_id)?.product_code
      : x.component === ? MOVEMENT_PRODUCT.aportaciones : MOVEMENT_PRODUCT.CONTRIBUTION)).filter((p): p is ProductCode => !!p));
    return [...set];
  }
  if (a.action === 'savings.withdraw') return [d.kind === ? MOVEMENT_PRODUCT.aportaciones : MOVEMENT_PRODUCT.CONTRIBUTION];
  if (a.action === 'member.liquidate') return [MOVEMENT_PRODUCT.CONTRIBUTION, MOVEMENT_PRODUCT.aportaciones];
  return [];
}

function reviews(entries: AuditEntry[]): Map<string, MovementReview> {
  const out = new Map<string, MovementReview>();
  for (const e of entries) {
    if (e.action !== REVIEW) continue;
    const d = (e.detail ?? {}) as { audit_ids?: string[]; note?: string };
    for (const id of d.audit_ids ?? []) if (!out.has(id)) out.set(id, { by: e.actor, at: e.at, note: d.note ?? '' });
  }
  return out;
}

/** Bitácora de movimientos de las cuentas, la más reciente primero. `own` = la hizo quien consulta (no la puede revisar él). */
export function movementList(ctx: ReadCtx, q: { pending?: boolean | undefined; area?: string | undefined; actor?: string | undefined; limit?: number | undefined }): { rows: MovementRow[]; pending: number } {
  const { repo } = ctx;
  const entries = repo.auditEntries();
  const done = reviews(entries);
  const area = PRODUCT_AREAS.find((x) => x.id === q.area);
  const codes = new Map(repo.members().map((m) => [m.id, m.code]));
  const all = entries.filter((e) => MOVEMENT_ACTIONS[e.action]).map((e): MovementRow => {
    const d = (e.detail ?? {}) as Record<string, unknown>;
    const products = productsOf(repo, e);
    const pick = (...k: string[]) => { for (const key of k) if (typeof d[key] === 'string') return d[key] as string; return null; };
    return {
      audit_id: e.id, at: e.at, actor: e.actor, action: e.action, label: MOVEMENT_ACTIONS[e.action]!, products,
      areas: PRODUCT_AREAS.filter((x) => x.products.some((p) => products.includes(p))).map((x) => x.label),
      member_code: codes.get(String(d.member_id)) ?? null, reference: pick('folio', 'number'), amount: pick('total', 'principal', 'amount'),
      own: e.actor === ctx.actor.username, reviewed: done.get(e.id) ?? null};
  });
  const rows = all
    .filter((r) => (!q.pending || !r.reviewed) && (!area || r.products.some((p) => (area.products as readonly string[]).includes(p))) && (!q.actor || r.actor === q.actor))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, q.limit ?? 500);
  return { rows, pending: all.filter((r) => !r.reviewed).length };
}

/** Marca movimientos como revisados. Nadie revisa lo que hizo él mismo: los movimientos de gerencia los revisa otra persona. */
export function reviewMovements(ctx: CommandCtx, a: { audit_ids: string[]; note?: string | undefined }): HandlerOutput<{ reviewed: number }> {
  const entries = ctx.repo.auditEntries();
  const byId = new Map(entries.map((e) => [e.id, e]));
  const done = reviews(entries);
  const ids = [...new Set(a.audit_ids)];
  for (const id of ids) {
    const e = byId.get(id);
    if (!e || !MOVEMENT_ACTIONS[e.action]) throw unprocessable('NOT_A_MOVEMENT', 'Uno de los registros no es un movimiento de la bitácora', { audit_ids: 'Registro no válido' });
    if (done.has(id)) throw unprocessable('ALREADY_REVIEWED', `El movimiento del ${e.at.slice(0, 10)} ya fue revisado por ${done.get(id)!.by}`, { audit_ids: 'Ya revisado' });
    if (e.actor === ctx.actor.username) throw forbidden('No puede revisar sus propios movimientos: debe hacerlo otra persona');
  }
  const note = a.note?.trim() ?? '';
  return {
    data: { reviewed: ids.length }, type: 'movements.reviewed',
    audit: [{ action: REVIEW, entity: 'audit', entity_id: ctx.commandId, detail: { audit_ids: ids, count: ids.length, ...(note ? { note } : {}) } }]};
}
