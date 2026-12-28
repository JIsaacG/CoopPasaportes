import type { UserRecord } from '@coopasaportes/contracts';
import { Repo } from '../core/repo.js';
import { Workspace } from '../core/workspace.js';
import type { CommandExecutor } from '../core/executor.js';
import type { PgBackend } from '../db/backend.js';
import { ApiError } from '../errors.js';
import { hashPassword, verifyPassword } from './password.js';
import { LoginLimiter } from './loginLimiter.js';
import type { TokenService } from './token.js';

export interface Verified {
  userId: string;
  /** null = hay que consultarlo (almacén de documentos). */
  mustChangePassword: boolean | null;
  /** false = la base exigirá volver a escribir la contraseña para usuarios, ajustes y anulaciones. Sin dato = no aplica. */
  recentAuth?: boolean;
}
export interface Issued { token: string; expires_at: string; userId: string }

/**
 * Sesiones de la API. Con PostgreSQL viven en la base (user_session: revocación compartida entre instancias, límite de intentos
 * compartido, vencimiento por inactividad); con el almacén de documentos, tokens firmados y estado en memoria (solo pruebas y local).
 */
export interface Sessions {
  readonly kind: 'tokens' | 'base';
  login(username: string, password: string, ip: string, userAgent: string | null): Promise<Issued>;
  verify(token: string): Promise<Verified | null>;
  logout(token: string): Promise<void>;
  /** ¿Es correcta la contraseña de este usuario? */
  checkPassword(user: Pick<UserRecord, 'id' | 'username' | 'password_hash'>, password: string): Promise<boolean>;
  /** Cambiar la propia contraseña cierra todas las sesiones del usuario en la base: devuelve una nueva. */
  afterOwnPasswordChange(userId: string, ip: string, userAgent: string | null): Promise<Omit<Issued, 'userId'> | null>;
  /** Vuelve a pedir la contraseña para las acciones que exigen autenticación reciente. */
  reauth(token: string, user: Pick<UserRecord, 'id' | 'username' | 'password_hash'>, password: string): Promise<boolean>;
}

let dummyHash: Promise<string> | null = null;
const getDummy = (): Promise<string> => (dummyHash ??= hashPassword('no-such-user-placeholder'));
const invalid = (): ApiError => new ApiError(401, 'INVALID_CREDENTIALS', 'Usuario o contraseña incorrectos');
const locked = (wait: number): ApiError => new ApiError(429, 'LOGIN_LOCKED', `Demasiados intentos fallidos. Intente de nuevo en ${Math.ceil(wait / 60)} minuto(s)`, undefined, { 'Retry-After': String(wait) });

export class TokenSessions implements Sessions {
  readonly kind = 'tokens' as const;
  private readonly limiter = new LoginLimiter();
  constructor(private readonly tokens: TokenService, private readonly exec: CommandExecutor) {}

  async login(username: string, password: string, ip: string): Promise<Issued> {
    const wait = this.limiter.retryAfter(username, ip);
    if (wait > 0) throw locked(wait);
    const snap = await this.exec.snapshot();
    const user = new Repo(new Workspace(snap.files)).userByName(username);
    const ok = await verifyPassword(password, user?.password_hash ?? (await getDummy()));
    if (!user || !user.active || !ok) {
      this.limiter.recordFailure(username, ip);
      throw invalid();
    }
    this.limiter.reset(username, ip);
    return { ...this.tokens.issue(user.id), userId: user.id };
  }
  async verify(token: string): Promise<Verified | null> {
    const c = this.tokens.verify(token);
    return c ? { userId: c.sub, mustChangePassword: null } : null;
  }
  async logout(token: string): Promise<void> {
    const c = this.tokens.verify(token);
    if (c) this.tokens.revoke(c);
  }
  checkPassword(user: Pick<UserRecord, 'password_hash'>, password: string): Promise<boolean> {
    return verifyPassword(password, user.password_hash);
  }
  async afterOwnPasswordChange(): Promise<null> {
    return null;
  }
  reauth(_token: string, user: Pick<UserRecord, 'password_hash'>, password: string): Promise<boolean> {
    return verifyPassword(password, user.password_hash);
  }
}

export class DbSessions implements Sessions {
  readonly kind = 'base' as const;
  constructor(private readonly pg: PgBackend) {}

  async login(username: string, password: string, ip: string, userAgent: string | null): Promise<Issued> {
    // La clave del límite es usuario + IP; la base solo guarda su hash.
    const key = `${username.trim().toLowerCase()}|${ip}`;
    const wait = await this.pg.retryAfter(key);
    if (wait > 0) throw locked(wait);
    const user = await this.pg.loginUser(username.trim());
    const ok = await verifyPassword(password, user?.password_hash ?? (await getDummy()));
    // El usuario de las tareas automáticas nunca inicia sesión.
    if (!user || !user.active || !ok || user.role === 'SISTEMA') {
      await this.pg.recordAttempt(key, false);
      throw invalid();
    }
    await this.pg.recordAttempt(key, true);
    return { ...(await this.pg.createSession(user.id, ip, userAgent)), userId: user.id };
  }
  async verify(token: string): Promise<Verified | null> {
    const s = await this.pg.authenticate(token);
    return s ? { userId: s.userId, mustChangePassword: s.mustChangePassword, recentAuth: s.recentAuth } : null;
  }
  logout(token: string): Promise<void> {
    return this.pg.revoke(token, 'Cierre de sesión');
  }
  /** La aplicación no puede leer password_hash: lo entrega auth_user_for_login (SECURITY DEFINER). */
  async checkPassword(user: Pick<UserRecord, 'username'>, password: string): Promise<boolean> {
    const u = await this.pg.loginUser(user.username);
    return Boolean(u) && verifyPassword(password, u!.password_hash);
  }
  async afterOwnPasswordChange(userId: string, ip: string, userAgent: string | null): Promise<Omit<Issued, 'userId'>> {
    return this.pg.createSession(userId, ip, userAgent);
  }
  async reauth(token: string, user: Pick<UserRecord, 'username'>, password: string): Promise<boolean> {
    if (!(await this.checkPassword(user, password))) return false;
    return this.pg.reauth(token);
  }
}
