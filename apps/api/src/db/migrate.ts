import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Lo mínimo que necesita el ejecutor: sirve para pg (Neon) y para PGlite (pruebas). */
export interface SqlClient {
  /** Varias sentencias, sin parámetros. */
  exec(sql: string): Promise<void>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Varias consultas sin parámetros en una sola ida y vuelta (el resultado de cada una, en orden). */
  batch?(sqls: string[]): Promise<Record<string, unknown>[][]>;
}

export const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../db/migrations');

export interface Migration { version: string; name: string; sql: string; checksum: string }

export async function loadMigrations(dir = MIGRATIONS_DIR): Promise<Migration[]> {
  const files = (await readdir(dir)).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
  return Promise.all(files.map(async (f) => {
    const sql = await readFile(join(dir, f), 'utf8');
    return { version: f.slice(0, 4), name: f.slice(5, -4), sql, checksum: createHash('sha256').update(sql).digest('hex') };
  }));
}

/**
 * Aplica, en orden y cada una en su transacción, las migraciones pendientes. Una migración ya aplicada cuyo archivo
 * cambió detiene todo: las migraciones no se editan, se agrega una nueva.
 */
export async function migrate(db: SqlClient, migrations?: Migration[]): Promise<string[]> {
  const list = migrations ?? (await loadMigrations());
  await db.exec(`CREATE TABLE IF NOT EXISTS public.coopasaportes_schema_migrations (
    version text PRIMARY KEY, name text NOT NULL, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());
    REVOKE ALL ON public.coopasaportes_schema_migrations FROM PUBLIC;`);
  const applied = new Map((await db.query<{ version: string; checksum: string }>('SELECT version, checksum FROM public.coopasaportes_schema_migrations')).map((r) => [r.version, r.checksum]));
  const done: string[] = [];
  for (const m of list) {
    const prev = applied.get(m.version);
    if (prev) {
      if (prev !== m.checksum) throw new Error(`La migración ${m.version}_${m.name} ya aplicada fue modificada. Cree una migración nueva en lugar de editarla.`);
      continue;
    }
    await db.exec('BEGIN');
    try {
      await db.exec('SET LOCAL search_path = coopasaportes, pg_catalog');
      await db.exec(m.sql);
      await db.query('INSERT INTO public.coopasaportes_schema_migrations (version, name, checksum) VALUES ($1, $2, $3)', [m.version, m.name, m.checksum]);
      await db.exec('COMMIT');
    } catch (e) {
      await db.exec('ROLLBACK');
      throw new Error(`Falló la migración ${m.version}_${m.name}: ${(e as Error).message}`);
    }
    done.push(`${m.version}_${m.name}`);
  }
  return done;
}
