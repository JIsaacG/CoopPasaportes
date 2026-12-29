import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { DomainError } from '@coopasaportes/domain';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { DbSessions, TokenSessions, type Sessions } from './auth/sesiones.js';
import { TokenService } from './auth/token.js';
import type { Config } from './config.js';
import { CommandExecutor, SYSTEM_USER_ID } from './core/executor.js';
import { ApiError } from './errors.js';
import { createMailer, type Mailer } from './mail/mailer.js';
import { authRoutes } from './routes/auth.js';
import { creditRoutes } from './routes/credit.js';
import { financeRoutes } from './routes/finance.js';
import { memberRoutes } from './routes/members.js';
import { coopRoutes } from './routes/coop.js';
import { selfRoutes } from './routes/self.js';
import { paymentReportRoutes } from './routes/paymentReports.js';
import { loanRequestRoutes } from './routes/loanRequests.js';
import { reminderRoutes } from './routes/reminders.js';
import { userRoutes } from './routes/users.js';
import { activationRoutes } from './routes/activation.js';
import type { Deps } from './routes/kit.js';
import type { Backend } from './core/backend.js';
import { PgBackend } from './db/backend.js';
import type { DataStore } from './store/types.js';

export interface BuiltApp { app: FastifyInstance; deps: Deps }

// /api/cron/* no usa sesión: cada ruta valida la clave CRON_SECRET.
const PUBLIC_PATHS = new Set(['/api/auth/login', '/api/health', '/api/cron/reminders', '/api/auth/activate', '/api/auth/activate/otp', '/api/auth/activate/complete']);
const ALLOWED_WHEN_MUST_CHANGE = new Set(['/api/auth/me', '/api/auth/change-password', '/api/auth/logout']);

export async function buildApp(opts: { store: DataStore | Backend; config: Config; clock?: () => Date; exec?: CommandExecutor; mailer?: Mailer | null }): Promise<BuiltApp> {
  const app = Fastify({ logger: false, bodyLimit: 1_000_000, trustProxy: false });
  const exec = opts.exec ?? new CommandExecutor(opts.store, opts.clock ? { clock: opts.clock } : {});
  const sessions: Sessions = exec.backend instanceof PgBackend
    ? new DbSessions(exec.backend)
    : new TokenSessions(new TokenService(opts.config.sessionSecret, opts.config.sessionTtlSeconds), exec);
  const deps: Deps = {
    exec, config: opts.config, sessions,
    mailer: opts.mailer !== undefined ? opts.mailer : opts.config.mail ? createMailer(opts.config.mail) : null};

  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    try {
      done(null, body === '' ? {} : JSON.parse(body as string));
    } catch {
      done(new ApiError(400, 'BAD_JSON', 'El cuerpo no es JSON válido'), undefined);
    }
  });
  await app.register(cors, { origin: opts.config.corsOrigins, methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'], allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key'], maxAge: 600 });
  await app.register(rateLimit, { global: true, max: 600, timeWindow: '1 minute' });

  app.setErrorHandler((err: FastifyError | Error, req, reply) => {
    if (err instanceof ApiError) return reply.status(err.status).headers(err.headers ?? {}).send({ code: err.code, message: err.message, ...(err.fields ? { fields: err.fields } : {}) });
    if (err instanceof ZodError) {
      const fields = Object.fromEntries(err.issues.map((i) => [i.path.join('.') || '_', i.message]));
      return reply.status(400).send({ code: 'VALIDATION_ERROR', message: 'Datos inválidos', fields });
    }
    if (err instanceof DomainError) return reply.status(422).send({ code: err.code, message: err.message, ...(err.fields ? { fields: err.fields } : {}) });
    const status = (err as FastifyError).statusCode;
    if (status && status < 500) return reply.status(status).send({ code: status === 429 ? 'RATE_LIMITED' : 'BAD_REQUEST', message: status === 429 ? 'Demasiadas solicitudes' : err.message });
    req.log.error(err);
    console.error('[api] error interno:', err.message);
    return reply.status(500).send({ code: 'INTERNAL_ERROR', message: 'Error interno del servidor' });
  });
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ code: 'NOT_FOUND', message: 'Ruta no encontrada' }));

  app.addHook('preHandler', async (req) => {
    const path = req.url.split('?')[0] ?? '';
    if (PUBLIC_PATHS.has(path) || req.method === 'OPTIONS') return;
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : null;
    const v = token ? await sessions.verify(token) : null;
    if (!v || !token || v.userId === SYSTEM_USER_ID) throw new ApiError(401, 'UNAUTHENTICATED', 'Sesión no válida o expirada');
    req.claims = { sub: v.userId, token, recentAuth: v.recentAuth };
    const mustChange = v.mustChangePassword ?? (await exec.read(v.userId, null, (c) => c.actor.must_change_password)).data;
    if (mustChange && !ALLOWED_WHEN_MUST_CHANGE.has(path)) throw new ApiError(403, 'MUST_CHANGE_PASSWORD', 'Debe cambiar su contraseña antes de continuar');
  });

  app.get('/api/health', async () => {
    if (deps.exec.backend.kind === 'postgres') {
      const pg = (deps.exec.backend as import('./db/backend.js').PgBackend);
      await pg.db.tx(async (db) => { await db.query('SELECT 1'); }, { readOnly: true });
    }
    return { ok: true, data: { status: 'up' } };
  });
  authRoutes(app, deps);
  memberRoutes(app, deps);
  creditRoutes(app, deps);
  financeRoutes(app, deps);
  coopRoutes(app, deps);
  selfRoutes(app, deps);
  paymentReportRoutes(app, deps);
  loanRequestRoutes(app, deps);
  reminderRoutes(app, deps);
  userRoutes(app, deps);
  activationRoutes(app, deps);
  return { app, deps };
}
