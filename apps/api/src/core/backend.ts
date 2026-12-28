import { ConflictError, type DataStore, type Snapshot } from '../store/types.js';

/**
 * Quién ejecuta: el usuario de la sesión, la tarea automática o (solo almacenes de documentos) un id de usuario sin sesión.
 * Con PostgreSQL el usuario sale SIEMPRE del token verificado por la base, nunca de lo que diga la aplicación.
 */
export interface Principal { userId: string; token?: string | undefined }

export interface Change<T> {
  result: T;
  /** ruta -> contenido (null = borrar). Vacío = nada que confirmar. */
  changes: Record<string, string | null>;
  message: string;
  actorName: string;
  /** Archivos resultantes (caché del almacén de documentos). */
  materialize: () => Map<string, string>;
}

/** Dónde viven los datos. El ejecutor de comandos (executor.ts) es el mismo para todos. */
export interface Backend {
  readonly kind: 'documentos' | 'postgres';
  /** Consulta sobre la foto visible para `who`. `userId` = usuario verificado. */
  view<T>(who: Principal, fn: (files: ReadonlyMap<string, string>, userId: string) => T): Promise<{ data: T; revision: string }>;
  /** Comando: `fn` calcula los cambios sobre una foto; se confirman de forma atómica y se reintenta si hubo cambios concurrentes. */
  change<T>(who: Principal, fn: (files: ReadonlyMap<string, string>, userId: string, revision: string) => Change<T>): Promise<{ result: T; revision: string; committed: boolean }>;
  /** Adjunto (data URL) o null. */
  readFile(path: string): Promise<string | null>;
}

export class RetryLimitError extends Error {}

/** Almacén de documentos (disco, memoria o GitHub): commit con revisión esperada y reintento si otro escritor avanzó. */
export class DocBackend implements Backend {
  readonly kind = 'documentos' as const;
  private cache: Snapshot | null = null;
  private loading: Promise<Snapshot> | null = null;

  constructor(readonly store: DataStore, private readonly maxAttempts = 5) {}

  async snapshot(): Promise<Snapshot> {
    const head = await this.store.head();
    if (this.cache && this.cache.rev === head) return this.cache;
    if (!this.loading) {
      this.loading = this.store.readAll(head).then((s) => {
        this.cache = s;
        return s;
      }).finally(() => {
        this.loading = null;
      });
    }
    const s = await this.loading;
    return s.rev === head ? s : this.snapshot();
  }

  async view<T>(who: Principal, fn: (files: ReadonlyMap<string, string>, userId: string) => T): Promise<{ data: T; revision: string }> {
    const snap = await this.snapshot();
    return { data: fn(snap.files, who.userId), revision: snap.rev };
  }

  async change<T>(who: Principal, fn: (files: ReadonlyMap<string, string>, userId: string, revision: string) => Change<T>) {
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      const snap = await this.snapshot();
      const c = fn(snap.files, who.userId, snap.rev);
      if (!Object.keys(c.changes).length) return { result: c.result, revision: snap.rev, committed: false };
      try {
        const { rev } = await this.store.commit({ expectedRev: snap.rev, changes: c.changes, message: c.message });
        this.cache = { rev, files: c.materialize() };
        return { result: c.result, revision: rev, committed: true };
      } catch (e) {
        if (!(e instanceof ConflictError)) throw e;
        this.cache = null;
      }
    }
    throw new RetryLimitError();
  }

  readFile(path: string): Promise<string | null> {
    return this.store.readFile(path);
  }
}
