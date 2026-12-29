/**
 * Vacía una rama de Neon para volver a migrarla: borra el esquema coopasaportes (tablas, datos, funciones y permisos sobre ellos) y
 * el registro de migraciones. Los roles (coopasaportes_app, coopasaportes_lectura y el login coopasaportes_api con su contraseña) se conservan:
 * la DATABASE_URL_APP que ya usa el sitio sigue valiendo después de migrar de nuevo.
 *   cd apps/api && npx tsx --env-file=../../.env.neon.importacion src/db/vaciar.ts
 * Después: aplicar.ts (sin --guardar-en, para no cambiar la contraseña del login) y, si corresponde, importar.ts.
 *
 * Irreversible: en main exige --confirmo-main y un ensayo previo en otra rama (CLAUDE.md, BASE_DE_DATOS.md §4). Antes de vaciar
 * main conviene una copia en el tiempo de Neon (una rama desde main) por si hay que volver atrás.
 */
import pg from 'pg';
import { neonClientConfig, sqlClient } from './neon.js';

const branch = process.env.NEON_BRANCH;
const direct = process.env.DATABASE_URL_UNPOOLED;
if (!branch) throw new Error('Falta NEON_BRANCH');
if (!direct) throw new Error('Falta DATABASE_URL_UNPOOLED (conexión directa del propietario)');
if ((branch === 'main' || branch === 'production') && !process.argv.includes('--confirmo-main')) throw new Error(`NEON_BRANCH=${branch}: vaciar producción exige --confirmo-main`);

const client = new pg.Client(neonClientConfig(direct));
await client.connect();
try {
  const db = sqlClient(client);
  const [s] = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_namespace WHERE nspname = 'coopasaportes'");
  await db.exec('BEGIN');
  await db.exec('DROP SCHEMA IF EXISTS coopasaportes CASCADE; DROP TABLE IF EXISTS public.coopasaportes_schema_migrations;');
  await db.exec('COMMIT');
  console.log(`[${branch}] ${s?.n ? 'esquema coopasaportes y registro de migraciones borrados' : 'no había esquema coopasaportes'}; roles conservados`);
} catch (e) {
  await client.query('ROLLBACK').catch(() => undefined);
  throw e;
} finally {
  await client.end();
}
