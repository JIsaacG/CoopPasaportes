import { ProductVersion, type ProductDraftInput } from '@coopasaportes/contracts';
import { validateProductForActivation } from '@coopasaportes/domain';
import type { CommandCtx, HandlerOutput, ReadCtx } from '../core/executor.js';
import { conflict, unprocessable } from '../errors.js';

function draftOf(ctx: CommandCtx, id: string): ProductVersion {
  const p = ctx.repo.product(id);
  if (p.status !== 'DRAFT') throw conflict('PRODUCT_IMMUTABLE', `La versión ${p.version} está ${p.status} y es inmutable; cree una nueva versión`);
  return p;
}

function assertActivatable(p: ProductVersion): void {
  const missing = validateProductForActivation(p);
  if (missing.length) {
    throw unprocessable('PRODUCT_INCOMPLETE', 'La versión no se puede aprobar/activar: faltan datos', Object.fromEntries(missing.map((m, i) => [`missing_${i + 1}`, m])));
  }
}

const nextVersion = (ctx: CommandCtx, code: string): number =>
  Math.max(0, ...ctx.repo.products().filter((p) => p.product_code === code).map((p) => p.version)) + 1;

export function createProduct(ctx: CommandCtx, input: ProductDraftInput): HandlerOutput<ProductVersion> {
  const drafts = ctx.repo.products().filter((p) => p.product_code === input.product_code && p.status === 'DRAFT');
  if (drafts.length) throw conflict('DRAFT_EXISTS', 'Ya existe un borrador para este producto; edítelo o descártelo');
  const p = ProductVersion.parse({
    ...input, id: ctx.newId(), version: nextVersion(ctx, input.product_code), status: 'DRAFT', effective_from: input.effective_from ?? null,
    created_by: ctx.actor.id, created_at: ctx.now, approved_by: null, revision: 1});
  ctx.repo.saveProduct(p);
  return { data: p, type: 'product.created', audit: [{ action: 'product.create', entity: 'product', entity_id: p.id, detail: { code: p.product_code, version: p.version } }] };
}

export function updateProductDraft(ctx: CommandCtx, a: { id: string; patch: Partial<ProductDraftInput>; revision?: number | undefined }): HandlerOutput<ProductVersion> {
  const cur = draftOf(ctx, a.id);
  if (a.revision !== undefined && a.revision !== cur.revision) throw conflict('STALE_REVISION', 'El borrador cambió; recargue antes de guardar');
  const { product_code: _ignored, ...patch } = a.patch;
  const next = ProductVersion.parse({ ...cur, ...patch, revision: cur.revision + 1 });
  ctx.repo.saveProduct(next);
  const before = cur as unknown as Record<string, unknown>;
  const changes = Object.fromEntries(Object.keys(patch).filter((k) => JSON.stringify(before[k]) !== JSON.stringify((next as unknown as Record<string, unknown>)[k])).map((k) => [k, { from: before[k], to: (next as unknown as Record<string, unknown>)[k] }]));
  return { data: next, type: 'product.updated', audit: [{ action: 'product.update', entity: 'product', entity_id: cur.id, detail: { code: cur.product_code, version: cur.version, changes } }] };
}

export function newProductVersion(ctx: CommandCtx, a: { id: string }): HandlerOutput<ProductVersion> {
  const src = ctx.repo.product(a.id);
  if (ctx.repo.products().some((p) => p.product_code === src.product_code && p.status === 'DRAFT')) {
    throw conflict('DRAFT_EXISTS', 'Ya existe un borrador para este producto; edítelo antes de crear otro');
  }
  const p: ProductVersion = {
    ...structuredClone(src), id: ctx.newId(), version: nextVersion(ctx, src.product_code), status: 'DRAFT', effective_from: null,
    approval_reference: null, approved_by: null, created_by: ctx.actor.id, created_at: ctx.now, revision: 1};
  ctx.repo.saveProduct(p);
  return { data: p, type: 'product.new_version', audit: [{ action: 'product.new_version', entity: 'product', entity_id: p.id, detail: { code: p.product_code, version: p.version, from_version: src.version } }] };
}

export function approveProduct(ctx: CommandCtx, a: { id: string; approval_reference?: string | undefined }): HandlerOutput<ProductVersion> {
  const cur = draftOf(ctx, a.id);
  assertActivatable(cur);
  const next: ProductVersion = { ...cur, status: 'APPROVED', approved_by: ctx.actor.id, approval_reference: a.approval_reference ?? cur.approval_reference, revision: cur.revision + 1 };
  ctx.repo.saveProduct(next);
  return { data: next, type: 'product.approved', audit: [{ action: 'product.approve', entity: 'product', entity_id: cur.id, detail: { code: cur.product_code, version: cur.version, rate: cur.annual_nominal_rate, fees: cur.fees } }] };
}

export function activateProduct(ctx: CommandCtx, a: { id: string; effective_from?: string | undefined }): HandlerOutput<ProductVersion> {
  const cur = ctx.repo.product(a.id);
  if (cur.status !== 'APPROVED') throw conflict('INVALID_TRANSITION', 'Solo una versión APROBADA se puede activar');
  assertActivatable(cur);
  const retired: string[] = [];
  for (const other of ctx.repo.products()) {
    if (other.product_code === cur.product_code && other.status === 'ACTIVE' && other.id !== cur.id) {
      ctx.repo.saveProduct({ ...other, status: 'RETIRED', revision: other.revision + 1 });
      retired.push(other.id);
    }
  }
  const next: ProductVersion = { ...cur, status: 'ACTIVE', effective_from: a.effective_from ?? ctx.today, revision: cur.revision + 1 };
  ctx.repo.saveProduct(next);
  return { data: next, type: 'product.activated', audit: [{ action: 'product.activate', entity: 'product', entity_id: cur.id, detail: { code: cur.product_code, version: cur.version, retired } }] };
}

export function retireProduct(ctx: CommandCtx, a: { id: string }): HandlerOutput<ProductVersion> {
  const cur = ctx.repo.product(a.id);
  if (cur.status !== 'ACTIVE' && cur.status !== 'APPROVED') throw conflict('INVALID_TRANSITION', 'Solo versiones APROBADAS o ACTIVAS se pueden retirar');
  const next: ProductVersion = { ...cur, status: 'RETIRED', revision: cur.revision + 1 };
  ctx.repo.saveProduct(next);
  return { data: next, type: 'product.retired', audit: [{ action: 'product.retire', entity: 'product', entity_id: cur.id, detail: { code: cur.product_code, version: cur.version } }] };
}

export function listProducts(ctx: ReadCtx, q: { code?: string | undefined; status?: string | undefined }): ProductVersion[] {
  return ctx.repo.products()
    .filter((p) => (!q.code || p.product_code === q.code) && (!q.status || p.status === q.status))
    .sort((a, b) => a.product_code.localeCompare(b.product_code) || b.version - a.version);
}
