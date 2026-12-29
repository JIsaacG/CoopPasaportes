/**
 * Pruebas que solo valen contra Neon real: el login de la API por el pooler (PgBouncer en modo transacción) y dos conexiones
 * simultáneas. Se saltan si falta DATABASE_URL_APP; nunca corren con NEON_BRANCH=main. Datos ficticios con sufijo aleatorio.
 *   node --env-file=.env.neon.pruebas node_modules/vitest/vitest.mjs run apps/api/src/db/neon.pooler.test.ts
 */
import { randomInt, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_LOGIN, neonClientConfig } from './neon.js';

const APP_URL = process.env.DATABASE_URL_APP;
const OWNER_URL = process.env.DATABASE_URL_UNPOOLED;
const HASH = '$argon2id$v=19$m=19456,t=2,p=1$c2FsdGRlcHJ1ZWJh$aGFzaGRlcHJ1ZWJh';

describe.skipIf(!APP_URL || !OWNER_URL)('Neon: login de la API por el pooler', () => {
  let owner: pg.Client;
  let pool: pg.Pool;
  const run = randomInt(100000, 999999);
  const member = { a: randomUUID(), b: randomUUID() };
  const tok: Record<string, string> = {};

  /** Una transacción de la API: abre el contexto con el token (si hay) y ejecuta `fn` en la misma conexión del pool. */
  async function tx<T>(token: string | null, fn: (c: pg.PoolClient) => Promise<T>, client?: pg.PoolClient): Promise<T> {
    const c = client ?? (await pool.connect());
    try {
      await c.query('BEGIN');
      if (token) await c.query('SELECT * FROM coopasaportes.ctx_open($1)', [token]);
      const out = await fn(c);
      await c.query('COMMIT');
      return out;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      if (!client) c.release();
    }
  }
  const visibleMembers = (token: string | null) => tx(token, async (c) => (await c.query<{ id: string }>('SELECT id FROM coopasaportes.member WHERE id = ANY($1)', [[member.a, member.b]])).rows.map((r) => r.id).sort());

  beforeAll(async () => {
    const branch = process.env.NEON_BRANCH;
    if (!branch || branch === 'main' || branch === 'production') throw new Error('Estas pruebas escriben datos: NEON_BRANCH debe ser una rama de pruebas, nunca producción');
    owner = new pg.Client(neonClientConfig(OWNER_URL!));
    await owner.connect();
    await owner.query('SET search_path = coopasaportes, public');
    await owner.query(`INSERT INTO member (id, code, status, first_names, last_names, doc_type, doc_key, join_date, created_by, synthetic) VALUES
      ($1, $3, 'ACTIVO', 'Prueba', 'Pooler A', 'DNI', $5, '2024-01-01', 'vitest', true),
      ($2, $4, 'ACTIVO', 'Prueba', 'Pooler B', 'DNI', $6, '2024-01-01', 'vitest', true)`,
    [member.a, member.b, `PA-${run}`, `PB-${run}`, `DNI:pool-a-${run}`, `DNI:pool-b-${run}`]);
    const user = async (name: string, role: string, memberId: string | null) => {
      const id = randomUUID();
      await owner.query('INSERT INTO app_user (id, username, display_name, role, extra_permissions, password_hash, member_id) VALUES ($1, $2, $2, $3, $4, $5, $6)',
        [id, `${name}.${run}`, role, [], HASH, memberId]);
      return (await owner.query<{ t: string }>('SELECT session_create($1, true, $2, $3) AS t', [id, '127.0.0.1', 'vitest-pooler'])).rows[0]!.t;
    };
    tok.a = await user('socio.a', 'SOCIO', member.a);
    tok.b = await user('socio.b', 'SOCIO', member.b);
    tok.staff = await user('cajero', 'OPERADOR', null);
    pool = new pg.Pool({ ...neonClientConfig(APP_URL!), max: 8 });
  }, 60_000);
  afterAll(async () => { await pool?.end(); await owner?.end(); });

  it('entra como el login de la API, que no es propietario ni salta RLS', async () => {
    const r = (await pool.query("SELECT current_user AS u, r.rolsuper, r.rolbypassrls, pg_has_role(current_user, 'coopasaportes_app', 'MEMBER') AS app FROM pg_roles r WHERE r.rolname = current_user")).rows[0];
    expect(r).toEqual({ u: APP_LOGIN, rolsuper: false, rolbypassrls: false, app: true });
    await expect(pool.query('CREATE TABLE coopasaportes.intrusa (x int)')).rejects.toThrow(/permission denied/);
    await expect(pool.query('SELECT count(*) FROM coopasaportes.user_session')).rejects.toThrow(/permission denied/);
  });

  it('60 transacciones en paralelo por el pooler: cada una ve solo lo de su token, sin fugas entre conexiones', async () => {
    const plan = Array.from({ length: 60 }, (_, i) => (['a', 'b', null] as const)[i % 3]!);
    const seen = await Promise.all(plan.map((k) => visibleMembers(k ? tok[k]! : null)));
    plan.forEach((k, i) => expect(seen[i]).toEqual(k ? [member[k]] : []));
  });

  it('un contexto fijado a nivel de sesión no sobrevive a la transacción, aunque el pooler reutilice la conexión', async () => {
    await tx(null, async (c) => {
      await c.query("SELECT set_config('coopasaportes.session_token', $1, false)", [tok.a]);
      await c.query("SELECT set_config('coopasaportes.session_tx', pg_backend_pid()::text || '@' || ((extract(epoch FROM now()) * 1000000)::bigint)::text, false)");
    });
    const after = await Promise.all(Array.from({ length: 16 }, () => visibleMembers(null)));
    for (const v of after) expect(v).toEqual([]);
  });

  it('dos conexiones simultáneas con la misma revisión: solo una actualización tiene efecto', async () => {
    const rev = (await owner.query<{ revision: number }>('SELECT revision FROM member WHERE id = $1', [member.a])).rows[0]!.revision;
    const c1 = await pool.connect();
    const c2 = await pool.connect();
    try {
      const update = (c: pg.PoolClient, note: string) => c.query('UPDATE coopasaportes.member SET notes = $1 WHERE id = $2 AND revision = $3', [note, member.a, rev]);
      await c1.query('BEGIN');
      await c1.query('SELECT * FROM coopasaportes.ctx_open($1)', [tok.staff]);
      const first = await update(c1, 'escritura 1');
      // La segunda espera el bloqueo de la fila; al confirmarse la primera, la revisión ya cambió y no afecta filas.
      const second = tx(tok.staff!, (c) => update(c, 'escritura 2'), c2);
      await new Promise((r) => setTimeout(r, 500));
      await c1.query('COMMIT');
      expect(first.rowCount).toBe(1);
      expect((await second).rowCount).toBe(0);
    } finally {
      c1.release();
      c2.release();
    }
    const row = (await owner.query<{ notes: string; revision: number }>('SELECT notes, revision FROM member WHERE id = $1', [member.a])).rows[0]!;
    expect(row).toEqual({ notes: 'escritura 1', revision: rev + 1 });
  });
});
