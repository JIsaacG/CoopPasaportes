import pg from 'pg';
import type { Backend, Change, Principal } from '../core/backend.js';
import { RetryLimitError } from '../core/backend.js';
import { SYSTEM_USER_ID } from '../core/executor.js';
import { ApiError } from '../errors.js';
import type { BlobStore } from '../store/blobs.js';
import { BLOB_ROOT } from '../store/types.js';
import type { PiiCipher } from './cifrado.js';
import { applyOps, loadCatalog, loadDocs, plan, StaleRowError, type Catalog, type Loaded } from './mapa.js';
import type { SqlClient } from './migrate.js';
import { neonClientConfig, sqlClient } from './neon.js';

/** Transacciones SERIALIZABLE contra la base. Cada una es independiente (con el pooler de Neon, puede ir por otra conexión). */
export interface TxRunner {
  tx<T>(fn: (db: SqlClient) => Promise<T>, o: { readOnly: boolean }): Promise<T>;
  close(): Promise<void>;
}

/** node-postgres con TLS verify-full (Neon). La URL es la del login de la API por el pooler (DATABASE_URL_APP). */
export class PgPoolRunner implements TxRunner {
  private readonly pool: pg.Pool;
  constructor(url: string, max = 5) {
    this.pool = new pg.Pool({ ...neonClientConfig(url), max, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 15_000 });
  }
  async tx<T>(fn: (db: SqlClient) => Promise<T>, o: { readOnly: boolean }): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query(`BEGIN ISOLATION LEVEL SERIALIZABLE${o.readOnly ? ' READ ONLY' : ''}`);
      const out = await fn(sqlClient(c));
      await c.query('COMMIT');
      return out;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }
  close(): Promise<void> {
    return this.pool.end();
  }
}

export interface SessionInfo { userId: string; mustChangePassword: boolean; mfaOk: boolean; recentAuth: boolean }
export interface LoginUser { id: string; password_hash: string; active: boolean; must_change_password: boolean; role: string }

const RETRYABLE = new Set(['40001', '40P01']);
const pgCode = (e: unknown): string | undefined => (e as { code?: string } | null)?.code;
/** Espera breve y al azar antes de reintentar, para que las transacciones que chocaron no vuelvan a coincidir. */
const backoff = (attempt: number): Promise<void> => new Promise((r) => setTimeout(r, Math.random() * 20 * attempt));

/** Errores de la base que corresponden a una regla de negocio o de acceso: se informan al usuario; el resto es error interno. */
export function dbError(e: unknown): unknown {
  const code = pgCode(e);
  if (!code || e instanceof ApiError) return e;
  const message = (e as Error).message;
  if (code === '42501') return new ApiError(403, 'DB_FORBIDDEN', `La base de datos rechazó la operación: ${message}`);
  if (code.startsWith('23') || code === 'P0001') return new ApiError(409, 'DB_INTEGRITY', message);
  return e;
}

/**
 * Datos en PostgreSQL: cada consulta y cada comando es una transacción que empieza con ctx_open(token), así que la base
 * deriva el usuario de la sesión y aplica RLS. Las lecturas se guardan en caché por usuario y versión de datos.
 */
export class PgBackend implements Backend {
  readonly kind = 'postgres' as const;
  private catalog: Promise<Catalog> | null = null;
  private readonly cache = new Map<string, { version: string; files: Map<string, string> }>();

  constructor(private readonly o: { db: TxRunner; cipher: PiiCipher | null; blobs: BlobStore; maxAttempts?: number }) {}

  get db(): TxRunner {
    return this.o.db;
  }

  get cipher(): PiiCipher | null {
    return this.o.cipher;
  }

  /**
   * Transacción que no es un comando, reintentada si la base la aborta por un conflicto de serialización (40001) o un
   * interbloqueo (40P01): p. ej. varias peticiones simultáneas de la misma sesión extienden su inactividad sobre la misma fila.
   * Una transacción abortada no dejó nada confirmado, así que repetirla es seguro.
   */
  private async tx<T>(fn: (db: SqlClient) => Promise<T>, o: { readOnly: boolean }): Promise<T> {
    const max = this.o.maxAttempts ?? 5;
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.o.db.tx(fn, o);
      } catch (e) {
        if (attempt >= max || !RETRYABLE.has(pgCode(e) ?? '')) throw e;
        await backoff(attempt);
      }
    }
  }

  /** Abre el contexto de la transacción. La tarea automática usa una sesión propia del usuario SISTEMA, que se cierra al terminar. */
  private async open(db: SqlClient, who: Principal): Promise<{ userId: string; key: string; close: () => Promise<void> }> {
    let token = who.token;
    let system = false;
    if (!token && who.userId === SYSTEM_USER_ID) {
      const [u] = await db.query<LoginUser>('SELECT id::text AS id, role::text AS role, active FROM coopasaportes.auth_user_for_login($1)', ['sistema']);
      if (!u || u.role !== 'SISTEMA' || !u.active) throw new Error('Falta el usuario SISTEMA en la base (lo crea la siembra)');
      token = (await db.query<{ t: string }>('SELECT coopasaportes.session_create($1, true, NULL, $2) AS t', [u.id, 'tarea automática']))[0]!.t;
      system = true;
    }
    if (!token) throw new ApiError(401, 'UNAUTHENTICATED', 'Inicie sesión');
    const [row] = await db.query<{ user_id: string; mfa_ok: boolean }>('SELECT user_id::text AS user_id, mfa_ok FROM coopasaportes.ctx_open($1)', [token]);
    if (!row) throw new ApiError(401, 'UNAUTHENTICATED', 'Sesión no válida o expirada');
    const t = token;
    return {
      userId: system ? SYSTEM_USER_ID : row.user_id, key: `${row.user_id}:${row.mfa_ok}`,
      close: async () => { if (system) await db.query('SELECT coopasaportes.session_revoke($1, $2)', [t, 'Fin de la tarea automática']); }};
  }

  async view<T>(who: Principal, fn: (files: ReadonlyMap<string, string>, userId: string) => T): Promise<{ data: T; revision: string }> {
    // Con la sesión de la tarea automática hay que escribir (crearla y cerrarla): no puede ser de solo lectura.
    const readOnly = who.userId !== SYSTEM_USER_ID || Boolean(who.token);
    try {
      const { files, userId, version } = await this.tx(async (db) => {
        const s = await this.open(db, who);
        const [v] = await db.query<{ v: string }>('SELECT coopasaportes.data_version()::text AS v');
        const version = v?.v ?? '0';
        let hit = this.cache.get(s.key);
        if (!hit || hit.version !== version) {
          hit = { version, files: (await loadDocs(db, this.o.cipher)).files };
          this.cache.delete(s.key);
          this.cache.set(s.key, hit);
          while (this.cache.size > 8) this.cache.delete(this.cache.keys().next().value as string);
        }
        await s.close();
        return { files: hit.files, userId: s.userId, version };
      }, { readOnly });
      return { data: fn(files, userId), revision: version };
    } catch (e) {
      throw dbError(e);
    }
  }

  async change<T>(who: Principal, fn: (files: ReadonlyMap<string, string>, userId: string, revision: string) => Change<T>) {
    const max = this.o.maxAttempts ?? 5;
    for (let attempt = 1; attempt <= max; attempt++) {
      const created: string[] = [];
      let removals: string[] = [];
      try {
        const out = await this.o.db.tx(async (db) => {
          const s = await this.open(db, who);
          const base = await loadDocs(db, this.o.cipher);
          const c = fn(base.files, s.userId, base.version);
          if (!Object.keys(c.changes).length) {
            await s.close();
            return { result: c.result, revision: base.version, committed: false };
          }
          // Adjuntos primero; si la transacción falla se borran los recién creados.
          const blobs = new Map<string, string>();
          for (const [p, content] of Object.entries(c.changes)) {
            if (!p.startsWith(`${BLOB_ROOT}/`)) continue;
            if (content === null) { removals.push(p); continue; }
            blobs.set(p, content);
            if (!(await this.o.blobs.exists(p))) created.push(p);
            await this.o.blobs.put(p, content);
          }
          const ops = plan(base, c.changes, {
            cipher: this.o.cipher, sessionUserId: s.userId === SYSTEM_USER_ID ? null : s.userId, actorName: c.actorName, blobs,
            receiptByFolio: () => receiptsByFolio(base, c.changes)});
          await applyOps(db, await this.cat(db), ops, c.actorName);
          const [v] = await db.query<{ v: string }>('SELECT coopasaportes.data_version()::text AS v');
          await s.close();
          return { result: c.result, revision: v?.v ?? base.version, committed: true };
        }, { readOnly: false });
        // El cambio ya quedó: si un borrado falla, solo queda un archivo huérfano (privado, sin referencia).
        await Promise.allSettled(removals.map((p) => this.o.blobs.delete(p)));
        return out;
      } catch (e) {
        await Promise.allSettled(created.map((p) => this.o.blobs.delete(p)));
        removals = [];
        if (e instanceof StaleRowError || RETRYABLE.has(pgCode(e) ?? '')) { await backoff(attempt); continue; }
        throw dbError(e);
      }
    }
    throw new RetryLimitError();
  }

  readFile(path: string): Promise<string | null> {
    return this.o.blobs.get(path);
  }

  private cat(db: SqlClient): Promise<Catalog> {
    this.catalog ??= loadCatalog(db).catch((e: unknown) => { this.catalog = null; throw e; });
    return this.catalog;
  }

  /* ───── Sesiones (las funciones de la base que no necesitan contexto) ───── */

  /**
   * Valida el token, extiende la inactividad y devuelve el usuario. null si la sesión no vale.
   * La validación es de solo lectura; la extensión va aparte porque la web hace varias peticiones a la vez con la misma
   * sesión y todas escriben la misma fila: si choca con otra (40001/40P01), esa otra ya extendió la inactividad.
   */
  async authenticate(token: string): Promise<SessionInfo | null> {
    const info = await this.tx(async (db) => {
      const [s] = await db.query<{ user_id: string; mfa_ok: boolean; recent_auth: boolean }>('SELECT user_id::text AS user_id, mfa_ok, recent_auth FROM coopasaportes.ctx_open($1)', [token]);
      if (!s) return null;
      const [u] = await db.query<{ m: boolean }>('SELECT must_change_password AS m FROM coopasaportes.app_user WHERE id = $1', [s.user_id]);
      return { userId: s.user_id, mustChangePassword: u?.m ?? false, mfaOk: s.mfa_ok, recentAuth: s.recent_auth };
    }, { readOnly: true });
    if (!info) return null;
    try {
      await this.o.db.tx((db) => db.query('SELECT coopasaportes.session_touch($1)', [token]), { readOnly: false });
    } catch (e) {
      if (!RETRYABLE.has(pgCode(e) ?? '')) throw e;
    }
    return info;
  }

  async loginUser(username: string): Promise<LoginUser | null> {
    const [u] = await this.tx((db) => db.query<LoginUser>(
      'SELECT id::text AS id, password_hash, active, must_change_password, role::text AS role FROM coopasaportes.auth_user_for_login($1)', [username]), { readOnly: true });
    return u ?? null;
  }

  async retryAfter(key: string): Promise<number> {
    const [r] = await this.tx((db) => db.query<{ s: number }>('SELECT coopasaportes.auth_retry_after($1) AS s', [key]), { readOnly: true });
    return r?.s ?? 0;
  }

  async recordAttempt(key: string, success: boolean): Promise<void> {
    await this.tx((db) => db.query('SELECT coopasaportes.auth_record_attempt($1, $2)', [key, success]), { readOnly: false });
  }

  /** Crea la sesión; la base genera el token y guarda solo su hash. */
  async createSession(userId: string, ip: string | null, userAgent: string | null): Promise<{ token: string; expires_at: string }> {
    return this.tx(async (db) => {
      const [r] = await db.query<{ t: string; secs: number }>(
        `SELECT coopasaportes.session_create($1, false, $2, $3) AS t, extract(epoch FROM p.session_absolute_timeout)::int AS secs FROM coopasaportes.security_policy p`, [userId, ip, userAgent]);
      return { token: r!.t, expires_at: new Date(Date.now() + r!.secs * 1000).toISOString() };
    }, { readOnly: false });
  }

  async revoke(token: string, reason: string): Promise<void> {
    await this.tx((db) => db.query('SELECT coopasaportes.session_revoke($1, $2)', [token, reason]), { readOnly: false });
  }

  /** Autenticación reciente (la aplicación ya verificó la contraseña). */
  async reauth(token: string): Promise<boolean> {
    const [r] = await this.tx((db) => db.query<{ ok: boolean }>('SELECT coopasaportes.session_reauth($1, false) AS ok', [token]), { readOnly: false });
    return r?.ok ?? false;
  }
}

function receiptsByFolio(base: Loaded, changes: Record<string, string | null>): Map<string, string> {
  const out = new Map<string, string>();
  const take = (path: string, content: string | null | undefined): void => {
    if (!path.startsWith('receipts/') || !content) return;
    const r = JSON.parse(content) as { id: string; folio: string };
    out.set(r.folio, r.id);
  };
  for (const [p, c] of base.files) take(p, c);
  for (const [p, c] of Object.entries(changes)) take(p, c);
  return out;
}
