import type { CommandResult } from '@coopasaportes/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z, ZodTypeAny } from 'zod';
import type { PermissionSpec } from '../auth/permissions.js';
import type { Sessions } from '../auth/sesiones.js';
import type { Config } from '../config.js';
import type { CommandCtx, CommandExecutor, HandlerOutput, ReadCtx } from '../core/executor.js';
import { ApiError } from '../errors.js';
import type { Mailer } from '../mail/mailer.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Usuario verificado y token de su sesión. */
    claims?: { sub: string; token: string; recentAuth?: boolean | undefined };
  }
}

export interface Deps {
  exec: CommandExecutor;
  config: Config;
  sessions: Sessions;
  /** null = SMTP sin configurar. */
  mailer: Mailer | null;
}

export const parse = <S extends ZodTypeAny>(schema: S, data: unknown): z.infer<S> => schema.parse(data ?? {});

export function uid(req: FastifyRequest): string {
  if (!req.claims) throw new ApiError(401, 'UNAUTHENTICATED', 'Inicie sesión');
  return req.claims.sub;
}

/** Token de la sesión: con PostgreSQL, cada transacción lo presenta a la base (ctx_open). */
export const sessionOf = (req: FastifyRequest): string | undefined => req.claims?.token;

const headerKey = (req: FastifyRequest): string | undefined => {
  const h = req.headers['idempotency-key'];
  return typeof h === 'string' && h.length >= 8 ? h : undefined;
};

/** Comandos que la base solo acepta con autenticación reciente (security_policy.recent_auth_window). */
const RECENT_AUTH = new Set(['settings.update', 'user.create', 'user.update', 'receipt.reverse', 'auth.change_password']);

/** Ejecuta un comando con actor, permiso e idempotencia opcional. */
export function command<P, T>(
  d: Deps, req: FastifyRequest,
  spec: { name: string; permission: PermissionSpec; payload: P; key?: string | undefined; handler: (ctx: CommandCtx, p: P) => HandlerOutput<T> },
): Promise<CommandResult<T>> {
  if (RECENT_AUTH.has(spec.name) && req.claims?.recentAuth === false) {
    throw new ApiError(403, 'REAUTH_REQUIRED', 'Por seguridad, escriba de nuevo su contraseña para continuar');
  }
  return d.exec.run({ name: spec.name, userId: uid(req), permission: spec.permission, payload: spec.payload, idempotencyKey: spec.key ?? headerKey(req), session: sessionOf(req), handler: spec.handler });
}

export async function query<T>(d: Deps, req: FastifyRequest, permission: PermissionSpec, fn: (ctx: ReadCtx) => T): Promise<{ ok: true; data: T; revision: string }> {
  const r = await d.exec.read(uid(req), permission, fn, sessionOf(req));
  return { ok: true, data: r.data, revision: r.revision };
}

export type Register = (app: FastifyInstance, d: Deps) => void;
