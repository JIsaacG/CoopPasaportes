import { LoginInput } from '@coopasaportes/contracts';
import { z } from 'zod';
import { passwordPolicyError, hashPassword } from '../auth/password.js';
import { ApiError, unprocessable } from '../errors.js';
import { setOwnPassword, toPublicUser } from '../handlers/admin.js';
import { command, parse, query, sessionOf, uid, type Register } from './kit.js';

const ChangePassword = z.object({ current_password: z.string().min(1), new_password: z.string().min(1) });
const Reauth = z.object({ password: z.string().min(1) });
const agent = (h: string | string[] | undefined): string | null => (typeof h === 'string' ? h.slice(0, 300) : null);

export const authRoutes: Register = (app, d) => {
  app.post('/api/auth/login', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const { username, password } = parse(LoginInput, req.body);
    const session = await d.sessions.login(username, password, req.ip, agent(req.headers['user-agent']));
    await d.exec.run({
      name: 'auth.login', userId: session.userId, permission: null, payload: {}, session: session.token, handler: (ctx) => ({
        data: true, type: 'auth.login', audit: [{ action: 'auth.login', entity: 'user', entity_id: ctx.actor.id, detail: { ip: req.ip } }]})});
    const { data: user } = await d.exec.read(session.userId, null, (c) => c.actor, session.token);
    return { ok: true, data: { token: session.token, expires_at: session.expires_at, user: toPublicUser(user), must_change_password: user.must_change_password } };
  });

  app.post('/api/auth/logout', async (req) => {
    uid(req);
    const token = sessionOf(req);
    if (token) await d.sessions.logout(token);
    return { ok: true, data: { logged_out: true } };
  });

  app.get('/api/auth/me', async (req) => query(d, req, null, (c) => ({ ...toPublicUser(c.actor), must_change_password: c.actor.must_change_password })));

  /** Autenticación reciente: algunas acciones (usuarios, ajustes, anular cobros) la exigen; se pide de nuevo la contraseña. */
  app.post('/api/auth/reauth', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const { password } = parse(Reauth, req.body);
    const { data: actor } = await d.exec.read(uid(req), null, (c) => c.actor, sessionOf(req));
    if (!(await d.sessions.reauth(sessionOf(req) ?? '', actor, password))) throw new ApiError(401, 'INVALID_CREDENTIALS', 'La contraseña no es correcta');
    return { ok: true, data: { reauthenticated: true } };
  });

  app.post('/api/auth/change-password', async (req) => {
    const body = parse(ChangePassword, req.body);
    const current = await d.exec.read(uid(req), null, (c) => c.actor, sessionOf(req));
    if (!(await d.sessions.checkPassword(current.data, body.current_password))) throw unprocessable('INVALID_CREDENTIALS', 'La contraseña actual no es correcta', { current_password: 'Incorrecta' });
    const err = passwordPolicyError(body.new_password);
    if (err) throw unprocessable('WEAK_PASSWORD', err, { new_password: err });
    if (body.new_password === body.current_password) throw unprocessable('SAME_PASSWORD', 'La nueva contraseña debe ser distinta', { new_password: 'Debe ser distinta' });
    const password_hash = await hashPassword(body.new_password);
    const r = await command(d, req, { name: 'auth.change_password', permission: null, payload: { password_hash }, handler: setOwnPassword });
    // Con sesiones en la base, el cambio cerró todas las sesiones del usuario: se entrega una nueva para seguir trabajando.
    const fresh = await d.sessions.afterOwnPasswordChange(uid(req), req.ip, agent(req.headers['user-agent']));
    return fresh ? { ...r, data: { ...r.data, token: fresh.token, expires_at: fresh.expires_at } } : r;
  });

  app.get('/api/sync/status', async (req) => {
    const r = await query(d, req, null, (c) => ({ test_environment: c.repo.settings().test_environment }));
    return { ...r, data: { ...r.data, store: d.config.dataStore, head: r.revision, connected: true, checked_at: new Date().toISOString() } };
  });
};
