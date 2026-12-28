import type { PGlite } from '@electric-sql/pglite';
import { Mutex } from '../util/mutex.js';
import type { TxRunner } from './backend.js';
import type { SqlClient } from './migrate.js';

/** PGlite como SqlClient (pruebas y herramientas locales; sin red). */
export const liteClient = (lite: PGlite): SqlClient => ({
  exec: async (sql) => { await lite.exec(sql); },
  query: async <T>(sql: string, params?: unknown[]) => (await lite.query<T>(sql, params as never[])).rows,
  batch: async (sqls) => (sqls.length ? (await lite.exec(sqls.join(';\n'))).map((r) => r.rows as Record<string, unknown>[]) : [])});

/**
 * Transacciones sobre PGlite para las pruebas de la API. PGlite tiene una sola conexión y es superusuario: las transacciones
 * se hacen de a una y cada una asume el rol de la aplicación (coopasaportes_app), para que RLS y los privilegios apliquen como en Neon.
 */
export class PgliteRunner implements TxRunner {
  private readonly lock = new Mutex();
  constructor(private readonly lite: PGlite) {}

  tx<T>(fn: (db: SqlClient) => Promise<T>, o: { readOnly: boolean }): Promise<T> {
    return this.lock.run(async () => {
      await this.lite.exec(`BEGIN ISOLATION LEVEL SERIALIZABLE${o.readOnly ? ' READ ONLY' : ''}`);
      try {
        await this.lite.exec('SET LOCAL ROLE coopasaportes_app');
        const out = await fn(liteClient(this.lite));
        await this.lite.exec('COMMIT');
        return out;
      } catch (e) {
        await this.lite.exec('ROLLBACK').catch(() => undefined);
        throw e;
      }
    });
  }

  close(): Promise<void> {
    return this.lite.close();
  }
}
