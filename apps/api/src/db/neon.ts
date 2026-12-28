import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import type { SqlClient } from './migrate.js';

/** Rol de login de la API: miembro de coopasaportes_app, sin propiedad ni BYPASSRLS. Se crea por SQL (la consola de Neon concedería neon_superuser). */
export const APP_LOGIN = 'coopasaportes_api';

/** TLS con verificación del certificado y del nombre del servidor, sin importar el sslmode que traiga la URL. */
export function neonClientConfig(url: string): pg.ClientConfig {
  const u = new URL(url);
  u.searchParams.set('sslmode', 'verify-full');
  return { connectionString: u.toString() };
}

export function sqlClient(c: pg.Client): SqlClient {
  return {
    exec: async (sql) => { await c.query(sql); },
    query: async <T>(sql: string, params?: unknown[]) => (await c.query(sql, params)).rows as T[],
    batch: async (sqls) => {
      if (!sqls.length) return [];
      const r = (await c.query(sqls.join(';\n'))) as unknown as pg.QueryResult | pg.QueryResult[];
      return (Array.isArray(r) ? r : [r]).map((x) => x.rows);
    }};
}

/**
 * Crea (o, si ya existe, cambia la contraseña de) el login de la API. Devuelve la contraseña nueva, generada aquí.
 * Neon reenvía los cambios de roles a su plano de control y solo acepta la contraseña en claro (rechaza un verificador SCRAM),
 * así que viaja por la conexión TLS verificada; nunca se imprime.
 */
export async function ensureAppLogin(db: SqlClient): Promise<string> {
  // base64url: solo [A-Za-z0-9_-], se puede escribir como literal sin riesgo de inyección.
  const password = randomBytes(24).toString('base64url');
  const exists = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = $1', [APP_LOGIN]))[0]!.n > 0;
  if (!exists) await db.exec(`CREATE ROLE ${APP_LOGIN} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 40`);
  await db.exec(`ALTER ROLE ${APP_LOGIN} PASSWORD '${password}'`);
  await db.exec(`GRANT coopasaportes_app TO ${APP_LOGIN}`);
  // Por rol y no por sesión: el pooler de Neon no conserva los SET de sesión entre transacciones.
  await db.exec(`ALTER ROLE ${APP_LOGIN} SET search_path = coopasaportes, pg_catalog`);
  return password;
}

/**
 * Login del respaldo nocturno (pg_dump): miembro de coopasaportes_respaldo (solo SELECT, migración 0012), con BYPASSRLS porque
 * pg_dump se niega a copiar tablas filtradas por RLS y el atributo no se hereda del grupo. Sus transacciones son de solo
 * lectura por omisión y admite 2 conexiones. Devuelve la contraseña nueva; nunca se imprime.
 */
export const BACKUP_LOGIN = 'coopasaportes_respaldo_login';

export async function ensureBackupLogin(db: SqlClient): Promise<string> {
  const password = randomBytes(24).toString('base64url');
  const exists = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = $1', [BACKUP_LOGIN]))[0]!.n > 0;
  if (!exists) await db.exec(`CREATE ROLE ${BACKUP_LOGIN} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS CONNECTION LIMIT 2`);
  await db.exec(`ALTER ROLE ${BACKUP_LOGIN} PASSWORD '${password}'`);
  await db.exec(`GRANT coopasaportes_respaldo TO ${BACKUP_LOGIN}`);
  await db.exec(`ALTER ROLE ${BACKUP_LOGIN} SET default_transaction_read_only = on`);
  return password;
}

/** Conexión directa (sin pooler: pg_dump necesita una sola sesión) con el login del respaldo. */
export function backupDirectUrl(ownerDirectUrl: string, password: string): string {
  const u = new URL(ownerDirectUrl);
  u.username = BACKUP_LOGIN;
  u.password = password;
  return u.toString();
}

/** URL del pooler con el login de la API, a partir de la URL del propietario. */
export function appPooledUrl(ownerPooledUrl: string, password: string): string {
  const u = new URL(ownerPooledUrl);
  u.username = APP_LOGIN;
  u.password = password;
  return u.toString();
}
