import type { AuditEntry, CommandResult, JournalEntry, JournalLine, Permission, UserRecord } from '@coopasaportes/contracts';
import { effectivePermissions, hasPermission, type PermissionSpec } from '../auth/permissions.js';
import { ApiError, conflict, forbidden } from '../errors.js';
import type { DataStore } from '../store/types.js';
import { DocBackend, RetryLimitError, type Backend, type Change } from './backend.js';
import { businessToday, monthOf } from '../util/dates.js';
import { newId, sha256, stableStringify } from '../util/hash.js';
import { assertBalanced, compact } from './ledger.js';
import { P, Repo } from './repo.js';
import type { EventRecord } from './types.js';
import { Workspace } from './workspace.js';

export interface AuditSpec { action: string; entity: string; entity_id: string; detail?: Record<string, unknown> }
export interface HandlerOutput<T> { data: T; type: string; audit: AuditSpec[] }

export interface ReadCtx {
  repo: Repo;
  actor: UserRecord;
  permissions: Permission[];
  now: string;
  today: string;
}
export interface CommandCtx extends ReadCtx {
  commandId: string;
  newId: () => string;
  /**
   * Registra un asiento (se valida el balance al confirmar). Devuelve null si todas las líneas son cero.
   * `reverses`: el asiento que este revierte (debe ser su espejo exacto), con su motivo.
   */
  entry: (date: string, description: string, lines: JournalLine[], reverses?: { id: string; reason: string }) => JournalEntry | null;
}

export interface CommandSpec<P, T> {
  name: string;
  userId: string;
  permission: PermissionSpec;
  payload: P;
  idempotencyKey?: string | undefined;
  /** Token de la sesión (obligatorio con PostgreSQL: la base deriva de él el usuario y aplica RLS). */
  session?: string | undefined;
  handler: (ctx: CommandCtx, payload: P) => HandlerOutput<T>;
}

export interface ExecutorOptions {
  clock?: () => Date;
  maxAttempts?: number;
}

/** Actor de las tareas automáticas (recordatorios por correo): no tiene cuenta ni puede iniciar sesión. */
export const SYSTEM_USER_ID = 'sistema';
const SYSTEM_ACTOR: UserRecord = {
  id: SYSTEM_USER_ID, username: 'sistema', display_name: 'Tarea automática', role: 'GERENTE', extra_permissions: [],
  password_hash: '', active: true, must_change_password: false, created_at: '1970-01-01T00:00:00.000Z'};

/** Fecha de negocio: la fija de la demostración (si está configurada) o la de hoy en Tegucigalpa. */
export function workingDay(repo: Repo, now: Date): string {
  return (repo.initialized ? repo.settings().demo_as_of : undefined) ?? businessToday(now);
}

/** Idempotencia + reintento por conflicto de revisión + commit único (evento, asientos, auditoría, estado). */
export class CommandExecutor {
  clock: () => Date;
  readonly backend: Backend;

  constructor(store: DataStore | Backend, opts: ExecutorOptions = {}) {
    this.clock = opts.clock ?? (() => new Date());
    this.backend = 'change' in store ? store : new DocBackend(store, opts.maxAttempts ?? 5);
  }

  /** Foto completa del almacén de documentos (sin sesión: solo siembra, importación y pruebas). */
  snapshot() {
    if (!(this.backend instanceof DocBackend)) throw new Error('snapshot() solo existe con un almacén de documentos');
    return this.backend.snapshot();
  }

  readFile(path: string): Promise<string | null> {
    return this.backend.readFile(path);
  }

  private resolveActor(repo: Repo, userId: string, required: PermissionSpec): { actor: UserRecord; permissions: Permission[] } {
    const actor = userId === SYSTEM_USER_ID ? SYSTEM_ACTOR : repo.user(userId);
    if (!actor || !actor.active) throw new ApiError(401, 'UNAUTHENTICATED', 'Sesión no válida');
    const permissions = effectivePermissions(actor);
    if (!hasPermission(permissions, required)) throw forbidden();
    return { actor, permissions };
  }

  /** Con PostgreSQL, el usuario verificado por la base debe ser el mismo que el de la petición. */
  private static same(expected: string, verified: string): void {
    if (expected !== verified) throw new ApiError(401, 'UNAUTHENTICATED', 'Sesión no válida');
  }

  /** Consulta sin efectos (el devengo en consultas es transitorio y no se persiste). */
  async read<T>(userId: string, permission: PermissionSpec, fn: (ctx: ReadCtx) => T, session?: string): Promise<{ data: T; revision: string }> {
    return this.backend.view({ userId, token: session }, (files, verified) => {
      CommandExecutor.same(userId, verified);
      const repo = new Repo(new Workspace(files));
      const { actor, permissions } = this.resolveActor(repo, userId, permission);
      const now = this.clock();
      return fn({ repo, actor, permissions, now: now.toISOString(), today: workingDay(repo, now) });
    });
  }

  async run<P, T>(spec: CommandSpec<P, T>): Promise<CommandResult<T>> {
    let replay: CommandResult<T> | null = null;
    let done: Omit<CommandResult<T>, 'revision'> | null = null;
    try {
      const out = await this.backend.change({ userId: spec.userId, token: spec.session }, (files, verified, rev): Change<null> => {
        CommandExecutor.same(spec.userId, verified);
        replay = null;
        const ws = new Workspace(files);
        const repo = new Repo(ws);
        const { actor, permissions } = this.resolveActor(repo, spec.userId, spec.permission);
        const hash = sha256(stableStringify(spec.payload));
        const scope = spec.idempotencyKey ? `${spec.userId}:${spec.name}:${spec.idempotencyKey}` : null;
        const nothing = { result: null, changes: {}, message: '', actorName: actor.username, materialize: () => new Map(files) };

        if (scope) {
          const prev = repo.idempotency()[scope];
          if (prev) {
            if (prev.hash !== hash) throw conflict('IDEMPOTENCY_KEY_REUSED', 'La clave de idempotencia ya se usó con contenido distinto');
            replay = { ok: true, data: prev.data as T, command_id: prev.command_id, revision: rev, committed_at: prev.committed_at };
            return nothing;
          }
        }

        const nowDate = this.clock();
        const now = nowDate.toISOString();
        const commandId = newId();
        const journals: JournalEntry[] = [];
        const ctx: CommandCtx = {
          repo, actor, permissions, now, today: workingDay(repo, nowDate), commandId, newId,
          entry: (date, description, lines, reverses) => {
            const clean = compact(lines);
            if (clean.length === 0) return null;
            const e: JournalEntry = { id: newId(), date, event_id: commandId, description, lines: clean, ...(reverses ? { reverses: reverses.id, reversal_reason: reverses.reason } : {}) };
            journals.push(e);
            return e;
          }};
        const out = spec.handler(ctx, spec.payload);
        assertBalanced(journals);

        const month = monthOf(now);
        const audits: AuditEntry[] = out.audit.map((a) => ({
          id: newId(), at: now, actor: actor.username, action: a.action, entity: a.entity, entity_id: a.entity_id, command_id: commandId,
          ...(a.detail ? { detail: a.detail } : {})}));
        if (audits.length) ws.write(P.audit(month), [...(ws.read<AuditEntry[]>(P.audit(month)) ?? []), ...audits]);
        if (journals.length) ws.write(P.journal(month, commandId), journals);
        const event: EventRecord = {
          id: commandId, type: out.type, actor: actor.id, at: now, business_date: ctx.today, prev_rev: rev, payload_hash: hash,
          journal_entry_ids: journals.map((j) => j.id), audit_ids: audits.map((a) => a.id), idempotency_key: spec.idempotencyKey ?? null};
        ws.write(P.event(month, commandId), event);
        if (scope) repo.saveIdempotency({ ...repo.idempotency(), [scope]: { hash, command_id: commandId, committed_at: now, data: out.data } });
        done = { ok: true, data: out.data, command_id: commandId, committed_at: now };
        return { result: null, changes: ws.changes(), message: `${out.type} (${actor.username}) ${commandId}`, actorName: actor.username, materialize: () => ws.materialize() };
      });
      if (replay) return replay;
      return { ...(done as unknown as Omit<CommandResult<T>, 'revision'>), revision: out.revision };
    } catch (e) {
      if (e instanceof RetryLimitError) throw conflict('REVISION_CONFLICT', 'No se pudo confirmar por actualizaciones concurrentes; reintente');
      throw e;
    }
  }
}
