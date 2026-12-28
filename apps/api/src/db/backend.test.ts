import { describe, expect, it } from 'vitest';
import { MemoryBlobStore } from '../store/blobs.js';
import { PgBackend, type TxRunner } from './backend.js';
import type { SqlClient } from './migrate.js';

// Conflictos de serialización fuera de los comandos: la web pide varias cosas a la vez con la misma sesión y cada petición
// extiende la inactividad (session_touch) sobre la misma fila. Con SERIALIZABLE, las que pierden se abortan con 40001.

const dbFailure = (code: string): Error => Object.assign(new Error('could not serialize access due to concurrent update'), { code });

/**
 * Cliente falso que responde a las consultas de authenticate. Las primeras `failures` consultas que contienen `on` abortan
 * su transacción con `code`, como haría la base.
 */
function fakeRunner(o: { on: string; failures: number; code?: string }): TxRunner & { txs: { readOnly: boolean }[]; touched: number } {
  let left = o.failures;
  const runner = {
    txs: [] as { readOnly: boolean }[],
    touched: 0,
    async tx<T>(fn: (db: SqlClient) => Promise<T>, opts: { readOnly: boolean }): Promise<T> {
      runner.txs.push(opts);
      return fn(db);
    },
    close: async () => undefined};
  const db: SqlClient = {
    exec: async () => undefined,
    batch: async () => [],
    query: async <T>(sql: string) => {
      if (sql.includes(o.on) && left > 0) { left--; throw dbFailure(o.code ?? '40001'); }
      if (sql.includes('ctx_open')) return [{ user_id: 'u1', mfa_ok: true, recent_auth: false }] as T[];
      if (sql.includes('must_change_password')) return [{ m: false }] as T[];
      if (sql.includes('session_touch')) runner.touched++;
      return [] as T[];
    }};
  return runner;
}

const backend = (db: TxRunner, maxAttempts?: number) => new PgBackend({ db, cipher: null, blobs: new MemoryBlobStore(), maxAttempts });
const SESSION = { userId: 'u1', mustChangePassword: false, mfaOk: true, recentAuth: false };

describe('PgBackend: validación de la sesión con peticiones simultáneas', () => {
  it('valida en una transacción de solo lectura y extiende la inactividad en otra', async () => {
    const db = fakeRunner({ on: 'nada', failures: 0 });
    await expect(backend(db).authenticate('t')).resolves.toEqual(SESSION);
    expect(db.txs).toEqual([{ readOnly: true }, { readOnly: false }]);
    expect(db.touched).toBe(1);
  });

  it('si la extensión choca con otra petición de la misma sesión (40001 o 40P01), la petición sigue', async () => {
    for (const code of ['40001', '40P01']) {
      const db = fakeRunner({ on: 'session_touch', failures: 1, code });
      await expect(backend(db).authenticate('t')).resolves.toEqual(SESSION);
      expect(db.touched).toBe(0);
    }
  });

  it('otro error al extender la inactividad no se oculta', async () => {
    const db = fakeRunner({ on: 'session_touch', failures: 1, code: '42501' });
    await expect(backend(db).authenticate('t')).rejects.toMatchObject({ code: '42501' });
  });

  it('reintenta la validación si la base la aborta por un conflicto de serialización', async () => {
    const db = fakeRunner({ on: 'ctx_open', failures: 2 });
    await expect(backend(db).authenticate('t')).resolves.toEqual(SESSION);
    expect(db.txs.filter((t) => t.readOnly)).toHaveLength(3);
  });

  it('se rinde tras el máximo de intentos con el error de la base, y no reintenta otros errores', async () => {
    const always = fakeRunner({ on: 'ctx_open', failures: 99 });
    await expect(backend(always, 3).authenticate('t')).rejects.toMatchObject({ code: '40001' });
    expect(always.txs).toHaveLength(3);
    const denied = fakeRunner({ on: 'ctx_open', failures: 1, code: '42501' });
    await expect(backend(denied).authenticate('t')).rejects.toMatchObject({ code: '42501' });
    expect(denied.txs).toHaveLength(1);
  });
});
