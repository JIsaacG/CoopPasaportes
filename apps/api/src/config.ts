import { resolve } from 'node:path';
import { FsDataStore } from './store/fs.js';
import { GithubDataStore } from './store/github.js';
import { BlobOffloadStore, HostingerBlobs } from './store/hostinger.js';
import type { DataStore } from './store/types.js';
import { DocBackend, type Backend } from './core/backend.js';
import { PgBackend, PgPoolRunner } from './db/backend.js';
import { PiiCipher, piiKeysFrom } from './db/cifrado.js';
import { FsBlobStore, HostingerBlobStore, PrefixedBlobStore, type BlobStore } from './store/blobs.js';
import { mailConfigFrom, type MailConfig } from './mail/mailer.js';

export interface Config {
  port: number;
  corsOrigins: string[];
  sessionSecret: string;
  /** Clave del sello de los documentos de préstamo. Si falta se usa SESSION_SECRET. Cambiarla invalida los sellos impresos. */
  sealSecret: string;
  sessionTtlSeconds: number;
  /** postgres = Neon (DATABASE_URL_APP, login de la API por el pooler); fs y github = documentos JSON. */
  dataStore: 'fs' | 'github' | 'postgres';
  dataDir: string;
  production: boolean;
  /** Servidor SMTP de los recordatorios por correo. null = sin configurar (no se envía nada). */
  mail: MailConfig | null;
  /** Clave con la que el cron de Vercel llama a /api/cron/reminders. null = la ruta queda cerrada. */
  cronSecret: string | null;
  /** Dirección pública del sitio para los enlaces de los correos (APP_URL). null = la de la página desde la que se pidió. */
  appUrl: string | null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === 'production';
  const secret = env.SESSION_SECRET;
  if (production && (!secret || secret.length < 32)) throw new Error('SESSION_SECRET (>= 32 caracteres) es obligatorio en producción');
  return {
    port: Number(env.PORT ?? 8787),
    corsOrigins: (env.CORS_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173').split(',').map((s) => s.trim()).filter(Boolean),
    sessionSecret: secret ?? 'dev-only-secret-change-me-dev-only-secret',
    sealSecret: env.SEAL_SECRET || (secret ?? 'dev-only-secret-change-me-dev-only-secret'),
    sessionTtlSeconds: 8 * 3600,
    dataStore: env.DATA_STORE === 'github' || env.DATA_STORE === 'postgres' ? env.DATA_STORE : 'fs',
    dataDir: resolve(env.DATA_DIR ?? '.data'),
    production,
    mail: mailConfigFrom(env),
    cronSecret: env.CRON_SECRET || null,
    appUrl: env.APP_URL?.trim().replace(/\/+$/, '') || null};
}

/**
 * Almacén de datos de la API. Con DATA_STORE=postgres: PostgreSQL con sesiones en la base, RLS y datos personales cifrados
 * (PII_KEY, PII_INDEX_KEY); los adjuntos van a Hostinger, o a DATA_DIR/adjuntos fuera de producción.
 */
export function createBackend(config: Config, env: NodeJS.ProcessEnv = process.env): Backend {
  if (config.dataStore !== 'postgres') return new DocBackend(createStore(config, env));
  const url = env.DATABASE_URL_APP;
  if (!url) throw new Error('Falta DATABASE_URL_APP (login de la API por el pooler) para DATA_STORE=postgres');
  if (/\/\/(neondb_owner|postgres)[:@]/.test(url)) throw new Error('DATABASE_URL_APP debe usar el login de la API (coopasaportes_api), nunca el propietario');
  const keys = piiKeysFrom(env);
  if (!keys) throw new Error('Faltan PII_KEY y PII_INDEX_KEY para DATA_STORE=postgres (cifrado de datos personales)');
  return new PgBackend({ db: new PgPoolRunner(url), cipher: new PiiCipher(keys), blobs: createBlobStore(config, env) });
}

/** BLOB_PREFIX: carpeta propia para los adjuntos de un entorno de pruebas (datos ficticios) dentro del mismo almacén. */
export function createBlobStore(config: Config, env: NodeJS.ProcessEnv = process.env): BlobStore {
  const base = baseBlobStore(config, env);
  return env.BLOB_PREFIX ? new PrefixedBlobStore(base, env.BLOB_PREFIX) : base;
}

function baseBlobStore(config: Config, env: NodeJS.ProcessEnv): BlobStore {
  const url = env.HOSTINGER_STORAGE_URL;
  const token = env.HOSTINGER_STORAGE_TOKEN;
  if (url && token) {
    if (!url.startsWith('https://')) throw new Error('HOSTINGER_STORAGE_URL debe usar https');
    return new HostingerBlobStore(new HostingerBlobs({ url, token }));
  }
  if (url || token) throw new Error('HOSTINGER_STORAGE_URL y HOSTINGER_STORAGE_TOKEN deben configurarse juntas');
  if (config.production) throw new Error('En producción los adjuntos van al almacén privado de Hostinger');
  return new FsBlobStore(resolve(config.dataDir, 'adjuntos'));
}

/** Con HOSTINGER_STORAGE_URL y HOSTINGER_STORAGE_TOKEN, los adjuntos van al almacén privado de Hostinger; si no, al almacén de datos. */
export function createStore(config: Config, env: NodeJS.ProcessEnv = process.env): DataStore {
  const inner = createDataStore(config, env);
  const url = env.HOSTINGER_STORAGE_URL;
  const token = env.HOSTINGER_STORAGE_TOKEN;
  if (!url && !token) return inner;
  if (!url || !token) throw new Error('HOSTINGER_STORAGE_URL y HOSTINGER_STORAGE_TOKEN deben configurarse juntas');
  if (!url.startsWith('https://')) throw new Error('HOSTINGER_STORAGE_URL debe usar https');
  return new BlobOffloadStore(inner, new HostingerBlobs({ url, token }));
}

function createDataStore(config: Config, env: NodeJS.ProcessEnv): DataStore {
  if (config.dataStore === 'postgres') throw new Error('DATA_STORE=postgres no es un almacén de documentos: use createBackend');
  if (config.dataStore === 'fs') return new FsDataStore(config.dataDir);
  const need = (k: string): string => {
    const v = env[k];
    if (!v) throw new Error(`Falta la variable ${k} para DATA_STORE=github`);
    return v;
  };
  return new GithubDataStore({ owner: need('GITHUB_OWNER'), repo: need('GITHUB_REPO'), branch: env.GITHUB_BRANCH ?? 'coopasaportes-data', token: need('GITHUB_TOKEN') });
}
