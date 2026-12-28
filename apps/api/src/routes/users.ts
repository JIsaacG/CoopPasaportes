import type { FastifyRequest } from 'fastify';
import { Permission, ProductCode, Role, profileLabel, type ProductCode as Product, type Role as RoleT } from '@coopasaportes/contracts';
import { z } from 'zod';
import { accountPurpose, createUser, listUsers, prepareUserCreate, updateUser } from '../handlers/admin.js';
import { hashPassword, passwordPolicyError } from '../auth/password.js';
import { unprocessable } from '../errors.js';
import { looksLikeEmail } from '../mail/mailer.js';
import { temporaryPassword, welcomeMessage, type WelcomeAccount } from '../mail/welcome.js';
import { command, parse, query, sessionOf, uid, type Deps, type Register } from './kit.js';

const Id = z.object({ id: z.string().min(1) });
const Username = z.string().trim().min(3).max(80).regex(/^[A-Za-z0-9._@+-]+$/, 'Solo letras, números, punto, guion o un correo');
const Email = z.string().trim().max(160).optional().transform((v) => v || undefined)
  .refine((v) => v === undefined || looksLikeEmail(v), 'Escriba un correo válido, por ejemplo nombre@correo.com');

/** Resultado del envío, para que la pantalla avise si la cuenta quedó creada pero el correo no salió. */
type MailOutcome = { sent: true; to: string } | { sent: false; to: string; error: string };

/** Dirección del sitio para el botón del correo: APP_URL o el origen de la página que pidió (solo si es este mismo sitio). */
function siteUrl(d: Deps, req: FastifyRequest): string | null {
  if (d.config.appUrl) return d.config.appUrl;
  const origin = req.headers.origin;
  if (typeof origin !== 'string') return null;
  try {
    const u = new URL(origin);
    const forwarded = req.headers['x-forwarded-host'];
    const host = (Array.isArray(forwarded) ? forwarded[0] : forwarded) ?? req.headers.host;
    return u.host === host || d.config.corsOrigins.includes(u.origin) ? u.origin : null;
  } catch {
    return null;
  }
}

/** Antes de crear o cambiar nada: si se pidió correo, que haya servidor SMTP. */
function requireMailer(d: Deps) {
  if (!d.mailer) throw unprocessable('SMTP_NOT_CONFIGURED', 'Falta configurar el servidor de correo (SMTP): escriba usted la contraseña y entréguela en persona', { welcome_email: 'Sin servidor de correo' });
  return d.mailer;
}

async function deliver(d: Deps, to: string, build: () => Parameters<typeof welcomeMessage>[0]): Promise<MailOutcome> {
  try {
    await requireMailer(d).send(welcomeMessage(build()));
    return { sent: true, to };
  } catch (e) {
    return { sent: false, to, error: e instanceof Error ? e.message : String(e) };
  }
}

const staffAccount = (role: RoleT, scope: Product[] | undefined, username: string, password: string): WelcomeAccount => ({
  title: role === 'SOCIO' ? 'Su cuenta de socio' : 'Cuenta de trabajo', profile: role === 'SOCIO' ? 'Consulta de su cuenta en la cooperativa' : profileLabel(role, scope),
  purpose: accountPurpose(role, scope), username, password});

/**
 * Usuarios: solo quien tiene `users.manage`. La contraseña temporal puede escribirla la administración o generarla el servidor y
 * enviarla por correo (nunca vuelve al navegador ni queda en la bitácora). En los dos casos el sistema obliga a cambiarla al entrar.
 */
export const userRoutes: Register = (app, d) => {
  app.get('/api/users', async (req) => query(d, req, 'users.manage', listUsers));

  app.post('/api/users', async (req) => {
    const body = parse(z.object({
      username: Username, display_name: z.string().trim().min(2), role: Role, extra_permissions: z.array(Permission).default([]),
      /** Vacía = la genera el servidor (exige `welcome_email`). */
      password: z.string().optional().transform((v) => v || undefined),
      member_id: z.string().min(1).optional(), product_scope: z.array(ProductCode).max(4).optional(),
      /** La persona del personal también es socia: se le abre además su cuenta del portal. */
      portal_member_id: z.string().min(1).optional(), portal_username: Username.optional(),
      welcome_email: Email}), req.body);
    const { welcome_email, portal_member_id, portal_username, ...user } = body;
    if (welcome_email) requireMailer(d);
    if (!body.password && !welcome_email) throw unprocessable('PASSWORD_REQUIRED', 'Escriba una contraseña para empezar o envíe una temporal por correo', { password: 'Escriba una contraseña o envíela por correo' });
    if (portal_member_id && !welcome_email) throw unprocessable('EMAIL_REQUIRED', 'Para abrir también la cuenta del portal escriba el correo al que se enviarán las dos contraseñas', { welcome_email: 'Escriba el correo' });
    if (portal_member_id && !portal_username) throw unprocessable('PORTAL_USERNAME_REQUIRED', 'Escriba el nombre de usuario de la cuenta del portal', { portal_username: 'Escriba el nombre de usuario' });
    const password = body.password ?? temporaryPassword();
    const portalPassword = portal_member_id ? temporaryPassword() : null;
    const payload = await prepareUserCreate({ ...user, password });
    const portal = portal_member_id && portal_username && portalPassword ? { username: portal_username, member_id: portal_member_id, password_hash: await hashPassword(portalPassword) } : undefined;
    const r = await command(d, req, { name: 'user.create', permission: 'users.manage', payload: { ...payload, portal, welcome_email: Boolean(welcome_email) }, handler: createUser });
    if (!welcome_email) return r;
    const { data: coop } = await d.exec.read(uid(req), 'users.manage', (c) => c.repo.settings().name, sessionOf(req));
    const created = r.data;
    const mail = await deliver(d, welcome_email, () => ({
      to: welcome_email, name: created.display_name, coop, appUrl: siteUrl(d, req),
      accounts: [
        staffAccount(created.role, created.product_scope, created.username, password),
        ...(created.portal && portalPassword ? [staffAccount('SOCIO', undefined, created.portal.username, portalPassword)] : [])]}));
    return { ...r, data: { ...created, welcome: mail } };
  });

  app.put('/api/users/:id', async (req) => {
    const { id } = parse(Id, req.params);
    const { password, send_temporary_to, ...rest } = parse(z.object({
      display_name: z.string().min(2).optional(), role: Role.optional(), extra_permissions: z.array(Permission).optional(),
      active: z.boolean().optional(), password: z.string().optional(), member_id: z.string().min(1).optional(),
      product_scope: z.array(ProductCode).max(4).optional(),
      /** Genera una contraseña temporal nueva y la envía a este correo. */
      send_temporary_to: Email}), req.body);
    if (send_temporary_to) requireMailer(d);
    const plain = send_temporary_to ? temporaryPassword() : password || undefined;
    let password_hash: string | undefined;
    if (plain) {
      const err = passwordPolicyError(plain);
      if (err) throw unprocessable('WEAK_PASSWORD', err, { password: err });
      password_hash = await hashPassword(plain);
    }
    const r = await command(d, req, { name: 'user.update', permission: 'users.manage', payload: { id, ...rest, password_hash }, handler: updateUser });
    if (!send_temporary_to || !plain) return r;
    const { data: coop } = await d.exec.read(uid(req), 'users.manage', (c) => c.repo.settings().name, sessionOf(req));
    const u = r.data;
    const mail = await deliver(d, send_temporary_to, () => ({
      to: send_temporary_to, name: u.display_name, coop, appUrl: siteUrl(d, req), kind: 'reset',
      accounts: [staffAccount(u.role, u.product_scope, u.username, plain)]}));
    return { ...r, data: { ...u, welcome: mail } };
  });
};
