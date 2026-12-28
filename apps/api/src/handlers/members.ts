import { MEMBER_DOC_LABELS, type Member, type MemberDocKind, type MemberInput, type MemberStatus } from '@coopasaportes/contracts';
import type { CommandCtx, HandlerOutput, ReadCtx } from '../core/executor.js';
import { isActiveStatus, loanView } from '../core/loanView.js';
import { D, P } from '../core/repo.js';
import { conflict, forbidden, notFound, unprocessable } from '../errors.js';
import { hasProductScope } from '../auth/scope.js';
import { decodeImageDataUrl } from '../util/image.js';
import { ZERO, add, max0, sub } from '../util/money.js';

export const normalizeKey = (v: string): string => v.replace(/[^0-9A-Za-z]/g, '').toUpperCase();
export const docKey = (type: string, number: string): string => `${type}:${normalizeKey(number)}`;

const REQUIRED_FOR_ACTIVATION: (keyof MemberInput)[] = ['first_names', 'last_names', 'doc_number', 'rtn', 'address', 'phone', 'email'];
const ACTIVATION_LABELS: Record<string, string> = {
  first_names: 'Nombres', last_names: 'Apellidos', doc_number: 'Identificación', rtn: 'RTN', address: 'Dirección', phone: 'Teléfono', email: 'Correo'};

export function createMember(ctx: CommandCtx, input: MemberInput): HandlerOutput<Member> {
  const { repo } = ctx;
  const idx = repo.memberIndex();
  const key = docKey(input.doc_type, input.doc_number);
  if (idx.doc_keys[key]) throw conflict('DUPLICATE_MEMBER', 'Ya existe un afiliado con ese documento de identidad');
  const rtnKey = input.rtn ? normalizeKey(input.rtn) : null;
  if (rtnKey && idx.rtn_keys[rtnKey]) throw conflict('DUPLICATE_RTN', 'Ya existe un afiliado con ese RTN');
  const id = ctx.newId();
  const code = `AF-${String(repo.nextCounter('member')).padStart(4, '0')}`;
  const member: Member = {
    ...input, id, code, status: 'BORRADOR', status_reason: '', doc_key: key,
    created_by: ctx.actor.id, created_at: ctx.now, updated_at: ctx.now, revision: 1};
  idx.doc_keys[key] = id;
  if (rtnKey) idx.rtn_keys[rtnKey] = id;
  repo.saveMember(member);
  repo.saveMemberIndex(idx);
  return { data: member, type: 'member.created', audit: [{ action: 'member.create', entity: 'member', entity_id: id, detail: { code, member_id: id } }] };
}

export function updateMember(ctx: CommandCtx, a: { id: string; patch: Partial<MemberInput>; revision?: number | undefined }): HandlerOutput<Member> {
  const { repo } = ctx;
  const cur = repo.member(a.id);
  if (a.revision !== undefined && a.revision !== cur.revision) throw conflict('STALE_REVISION', 'El expediente cambió; recargue antes de guardar');
  const next: Member = { ...cur, ...a.patch, updated_at: ctx.now, revision: cur.revision + 1 };
  const idx = repo.memberIndex();
  const key = docKey(next.doc_type, next.doc_number);
  const rtnOld = cur.rtn ? normalizeKey(cur.rtn) : null;
  const rtnNew = next.rtn ? normalizeKey(next.rtn) : null;
  if (key !== cur.doc_key && idx.doc_keys[key]) throw conflict('DUPLICATE_MEMBER', 'Ya existe un afiliado con ese documento de identidad');
  if (rtnNew && rtnNew !== rtnOld && idx.rtn_keys[rtnNew]) throw conflict('DUPLICATE_RTN', 'Ya existe un afiliado con ese RTN');
  const identityChanged = key !== cur.doc_key || rtnNew !== rtnOld;
  if (key !== cur.doc_key) {
    delete idx.doc_keys[cur.doc_key];
    idx.doc_keys[key] = cur.id;
  }
  if (rtnNew !== rtnOld) {
    if (rtnOld) delete idx.rtn_keys[rtnOld];
    if (rtnNew) idx.rtn_keys[rtnNew] = cur.id;
  }
  next.doc_key = key;
  repo.saveMember(next);
  repo.saveMemberIndex(idx);
  const changed = Object.keys(a.patch);
  return {
    data: next, type: 'member.updated',
    audit: [{ action: identityChanged ? 'member.update.identity' : 'member.update', entity: 'member', entity_id: cur.id, detail: { member_id: cur.id, fields: changed, ...(identityChanged ? { identity_changed: true } : {}) } }]};
}

function assertQuota(ctx: CommandCtx): void {
  const max = ctx.repo.settings().max_active_members;
  if (max !== null && ctx.repo.members().filter((m) => m.status === 'ACTIVO').length >= max) {
    throw conflict('MEMBER_QUOTA_EXCEEDED', `Se alcanzó el cupo máximo de ${max} afiliados activos`);
  }
}

export function activateMember(ctx: CommandCtx, a: { id: string }): HandlerOutput<Member> {
  const cur = ctx.repo.member(a.id);
  if (cur.status === 'ACTIVO') throw conflict('ALREADY_ACTIVE', 'El afiliado ya está activo');
  if (cur.status !== 'BORRADOR' && cur.status !== 'SUSPENDIDO') throw conflict('INVALID_TRANSITION', `No se puede activar desde ${cur.status}`);
  // Reactivar a quien gerencia suspendió es de gerencia; el administrador de un producto activa solo expedientes nuevos.
  if (cur.status === 'SUSPENDIDO' && hasProductScope(ctx.actor)) throw forbidden('Reactivar a un afiliado suspendido lo hace gerencia');
  const missing: Record<string, string> = {};
  for (const f of REQUIRED_FOR_ACTIVATION) {
    const v = cur[f];
    if (v === null || v === undefined || String(v).trim() === '') missing[f] = `${ACTIVATION_LABELS[f] ?? f} es obligatorio para activar`;
  }
  if (Object.keys(missing).length) throw unprocessable('MEMBER_INCOMPLETE', 'Faltan datos obligatorios para activar el expediente', missing);
  assertQuota(ctx);
  const next: Member = { ...cur, status: 'ACTIVO', status_reason: '', join_date: cur.join_date ?? ctx.today, updated_at: ctx.now, revision: cur.revision + 1 };
  ctx.repo.saveMember(next);
  return { data: next, type: 'member.activated', audit: [{ action: 'member.activate', entity: 'member', entity_id: cur.id, detail: { member_id: cur.id, from: cur.status } }] };
}

/** Guarda (o reemplaza) la foto carnet o la imagen de un documento. */
export function uploadMemberDocument(ctx: CommandCtx, a: { id: string; kind: MemberDocKind; data_url: string }): HandlerOutput<Member> {
  const cur = ctx.repo.member(a.id);
  const img = decodeImageDataUrl(a.data_url);
  if (!img) throw unprocessable('INVALID_IMAGE', 'El archivo no es una imagen válida', { data_url: 'El contenido no corresponde a una imagen JPG, PNG o WEBP' });
  const { contentType, bytes } = img;
  const prev = cur.documents?.[a.kind];
  const replaced = Boolean(prev);
  const path = D.memberDoc(cur, a.kind, contentType);
  const next: Member = {
    ...cur,
    documents: { ...cur.documents, [a.kind]: { content_type: contentType, size: bytes.length, uploaded_at: ctx.now, uploaded_by: ctx.actor.username, path } },
    updated_at: ctx.now, revision: cur.revision + 1};
  // Al reemplazar, el archivo anterior se borra si quedó en otra ruta (otro formato, nombre corregido o ruta antigua).
  const prevPath = prev ? (prev.path ?? P.memberDoc(cur.id, a.kind)) : null;
  if (prevPath && prevPath !== path) ctx.repo.ws.remove(prevPath);
  ctx.repo.ws.writeBlob(path, a.data_url);
  ctx.repo.saveMember(next);
  return {
    data: next, type: 'member.document.uploaded',
    audit: [{ action: replaced ? 'member.document.replace' : 'member.document.upload', entity: 'member', entity_id: cur.id, detail: { member_id: cur.id, kind: a.kind, label: MEMBER_DOC_LABELS[a.kind], size: bytes.length } }]};
}

export function deleteMemberDocument(ctx: CommandCtx, a: { id: string; kind: MemberDocKind }): HandlerOutput<Member> {
  const cur = ctx.repo.member(a.id);
  const meta = cur.documents?.[a.kind];
  if (!meta) throw notFound(MEMBER_DOC_LABELS[a.kind]);
  const { [a.kind]: _removed, ...rest } = cur.documents ?? {};
  const next: Member = { ...cur, documents: rest, updated_at: ctx.now, revision: cur.revision + 1 };
  ctx.repo.ws.remove(meta.path ?? P.memberDoc(cur.id, a.kind));
  ctx.repo.saveMember(next);
  return {
    data: next, type: 'member.document.deleted',
    audit: [{ action: 'member.document.delete', entity: 'member', entity_id: cur.id, detail: { member_id: cur.id, kind: a.kind, label: MEMBER_DOC_LABELS[a.kind] } }]};
}

const TRANSITIONS: Record<MemberStatus, MemberStatus[]> = {
  BORRADOR: [],
  ACTIVO: ['SUSPENDIDO', 'RETIRO_EN_TRAMITE', 'RETIRADO', 'FALLECIDO'],
  SUSPENDIDO: ['ACTIVO', 'RETIRO_EN_TRAMITE', 'RETIRADO', 'FALLECIDO'],
  RETIRO_EN_TRAMITE: ['ACTIVO', 'RETIRADO', 'FALLECIDO'],
  RETIRADO: [],
  FALLECIDO: []};

export function changeMemberStatus(ctx: CommandCtx, a: { id: string; status: MemberStatus; reason: string }): HandlerOutput<Member> {
  // El administrador de un producto activa afiliados nuevos, pero suspender o retirar a alguien afecta todos sus productos.
  if (hasProductScope(ctx.actor)) throw forbidden('Cambiar la situación de un afiliado (suspenderlo, retirarlo) lo hace gerencia');
  const cur = ctx.repo.member(a.id);
  if (!TRANSITIONS[cur.status].includes(a.status)) throw conflict('INVALID_TRANSITION', `Transición no permitida: ${cur.status} -> ${a.status}`);
  if (a.status === 'ACTIVO') assertQuota(ctx);
  const next: Member = { ...cur, status: a.status, status_reason: a.reason, updated_at: ctx.now, revision: cur.revision + 1 };
  ctx.repo.saveMember(next);
  return { data: next, type: 'member.status', audit: [{ action: 'member.status', entity: 'member', entity_id: cur.id, detail: { member_id: cur.id, from: cur.status, to: a.status, reason: a.reason } }] };
}

export function listMembers(ctx: ReadCtx, q: { q?: string | undefined; status?: string | undefined }): Member[] {
  const term = q.q ? normalizeKey(q.q) : '';
  // Sin tildes y palabra por palabra: «lopez maria» encuentra a «María López».
  const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const words = fold(q.q ?? '').split(/\s+/).filter(Boolean);
  return ctx.repo.members()
    .filter((m) => !q.status || m.status === q.status)
    .filter((m) => {
      if (words.length === 0) return true;
      const hay = fold(`${m.first_names} ${m.last_names} ${m.code}`);
      return words.every((w) => hay.includes(w)) || (term !== '' && (normalizeKey(m.doc_number).includes(term) || normalizeKey(m.rtn ?? '').includes(term)));
    })
    .sort((a, b) => a.code.localeCompare(b.code));
}

export function getMember(ctx: ReadCtx, id: string): Member {
  return ctx.repo.member(id);
}

export function memberProfile(ctx: ReadCtx, id: string) {
  const { repo, today } = ctx;
  const member = repo.member(id);
  const loans = repo.loans().filter((l) => l.member_id === id);
  const active = loans.filter((l) => isActiveStatus(l.status));
  const committed = add(...loans.filter((l) => l.status === 'APROBADO' || l.status === 'DESEMBOLSADO').map((l) => l.guarantee_reserved));
  const balance = repo.contributionBalance(id);
  const obligations = repo.allObligations().filter((o) => o.member_id === id).sort((a, b) => a.period.localeCompare(b.period));
  const pending = add(...obligations.map((o) => max0(sub(o.expected, o.paid))));
  const views = loans.map((l) => loanView(l, today));
  const disbursed = views.filter((v) => v.summary);
  const totals = {
    principal_outstanding: add(...disbursed.map((v) => v.summary?.outstanding ?? ZERO)),
    interest_accrued: add(...disbursed.map((v) => v.summary?.interest ?? ZERO)),
    late_due: add(...disbursed.map((v) => v.summary?.late ?? ZERO)),
    fees_due: add(...disbursed.map((v) => v.summary?.fees ?? ZERO))};
  const loanIds = new Set(loans.map((l) => l.id));
  const timeline = repo.auditEntries()
    .filter((a) => a.entity_id === id || a.detail?.member_id === id || loanIds.has(a.entity_id))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 200);
  return {
    member,
    contributions: { confirmed: balance, committed_as_guarantee: committed, free: sub(balance, committed), pending_ordinary: pending, obligations },
    credit: { active_loans: active.length, exposure: totals.principal_outstanding, ...totals },
    loans: views,
    receipts: repo.receipts().filter((r) => r.member_id === id).sort((a, b) => b.created_at.localeCompare(a.created_at)),
    timeline};
}
