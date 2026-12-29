import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { hashPassword, passwordPolicyError } from '../auth/password.js';
import { ApiError, unprocessable } from '../errors.js';
import { normalizeKey, docKey } from '../handlers/members.js';
import { newId } from '../util/hash.js';
import { parse, type Deps, type Register } from './kit.js';
import type { PgBackend } from '../db/backend.js';
import type { PiiCipher } from '../db/cifrado.js';

const sha256 = (v: string): Buffer => createHash('sha256').update(v, 'utf8').digest();
const generateOtp = (): string => String(randomInt(100000, 999999));

const IdentityInput = z.object({
  doc_number: z.string().min(5).max(30).transform((v) => normalizeKey(v)),
});

const OtpRequestInput = z.object({
  doc_number: z.string().min(5).max(30).transform((v) => normalizeKey(v)),
  email: z.string().trim().min(5).max(160).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Escriba un correo válido'),
});

const CompleteInput = z.object({
  doc_number: z.string().min(5).max(30).transform((v) => normalizeKey(v)),
  otp: z.string().length(6).regex(/^\d{6}$/, 'El código debe ser de 6 dígitos'),
  password: z.string().min(1),
  email: z.string().trim().min(5).max(160),
});

function otpEmailHtml(otp: string, name: string): { subject: string; text: string; html: string } {
  const subject = `${otp} — Código de verificación · COOPASAPORTES`;
  const text = `Hola ${name},\n\nSu código de verificación es: ${otp}\n\nEste código vence en 10 minutos.\n\nSi usted no solicitó este código, ignórelo.\n\nCOOPASAPORTES`;
  const html = `<!DOCTYPE html><html><body style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:24px">
<h2 style="color:#1a365d">COOPASAPORTES</h2>
<p>Hola <strong>${name}</strong>,</p>
<p>Su código de verificación es:</p>
<p style="font-size:32px;letter-spacing:8px;font-weight:bold;color:#2b6cb0;text-align:center;margin:24px 0">${otp}</p>
<p>Este código vence en <strong>10 minutos</strong>.</p>
<hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0">
<p style="font-size:12px;color:#718096">Si usted no solicitó este código, ignórelo. Nadie puede acceder a su cuenta sin él.</p>
</body></html>`;
  return { subject, text, html };
}

export const activationRoutes: Register = (app, d) => {
  const pg = (d.exec.backend as PgBackend | undefined);
  if (!pg || pg.kind !== 'postgres') return;
  const cipher = pg.cipher;
  if (!cipher) return;

  const blindDoc = (doc_number: string): string => cipher.blindIndex('doc', docKey('DNI', doc_number));

  /** Paso 1: verificar identidad. Busca el socio por número de identidad y valida que pueda activarse. */
  app.post('/api/auth/activate', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const { doc_number } = parse(IdentityInput, req.body);
    const key = blindDoc(doc_number);

    const member = await pg.db.tx(async (db) => {
      const [m] = await db.query<{ id: string; first_names: string; last_names: string; status: string; activation_locked_at: string | null }>(
        `SELECT id::text AS id, first_names, last_names, status, activation_locked_at::text
         FROM coopasaportes.member WHERE doc_key = $1`, [key]);
      return m ?? null;
    }, { readOnly: true });

    if (!member) throw new ApiError(404, 'MEMBER_NOT_FOUND', 'No se encontró un afiliado con ese número de identidad');
    if (member.status !== 'ACTIVO') throw unprocessable('MEMBER_NOT_ACTIVE', 'Su cuenta de afiliado no está activa. Contacte a la administración.');
    if (member.activation_locked_at) throw new ApiError(403, 'ACTIVATION_LOCKED', 'La activación de su cuenta está bloqueada. Contacte a la administración para desbloquearla.');

    const hasAccount = await pg.db.tx(async (db) => {
      const [u] = await db.query<{ id: string }>(`SELECT id::text AS id FROM coopasaportes.app_user WHERE member_id = $1 AND active = true AND role = 'SOCIO'`, [member.id]);
      return Boolean(u);
    }, { readOnly: true });
    if (hasAccount) throw unprocessable('ALREADY_ACTIVATED', 'Su cuenta del portal ya fue activada. Inicie sesión con su correo y contraseña.');

    return { ok: true, data: { member_id: member.id, name: `${member.first_names} ${member.last_names}` } };
  });

  /** Paso 2: enviar OTP al correo indicado. */
  app.post('/api/auth/activate/otp', { config: { rateLimit: { max: 5, timeWindow: '2 minutes' } } }, async (req) => {
    const { doc_number, email } = parse(OtpRequestInput, req.body);
    if (!d.mailer) throw unprocessable('SMTP_NOT_CONFIGURED', 'El servidor de correo no está configurado. Contacte a la administración.');

    const key = blindDoc(doc_number);
    const member = await pg.db.tx(async (db) => {
      const [m] = await db.query<{ id: string; first_names: string; last_names: string; status: string; activation_locked_at: string | null }>(
        `SELECT id::text AS id, first_names, last_names, status, activation_locked_at::text
         FROM coopasaportes.member WHERE doc_key = $1`, [key]);
      return m ?? null;
    }, { readOnly: true });

    if (!member) throw new ApiError(404, 'MEMBER_NOT_FOUND', 'No se encontró un afiliado con ese número de identidad');
    if (member.activation_locked_at) throw new ApiError(403, 'ACTIVATION_LOCKED', 'La activación de su cuenta está bloqueada.');

    const otp = generateOtp();
    const otpHash = sha256(otp);

    await pg.db.tx(async (db) => {
      await db.query(
        `INSERT INTO coopasaportes.activation_otp (member_id, email, otp_hash, attempts, expires_at)
         VALUES ($1, $2, $3, 0, now() + interval '10 minutes')
         ON CONFLICT (member_id) DO UPDATE SET email = $2, otp_hash = $3, attempts = 0, created_at = now(), expires_at = now() + interval '10 minutes'`,
        [member.id, email, otpHash]);
    }, { readOnly: false });

    const name = member.first_names.split(' ')[0] ?? member.first_names;
    const mail = otpEmailHtml(otp, name);
    try {
      await d.mailer.send({ to: email, ...mail });
    } catch (e) {
      throw unprocessable('MAIL_FAILED', `No se pudo enviar el correo a ${email}. Verifique la dirección e intente de nuevo.`);
    }

    return { ok: true, data: { sent: true, email_masked: email.replace(/^(.{2})(.*)(@.*)$/, '$1***$3') } };
  });

  /** Paso 3: verificar OTP y crear cuenta. */
  app.post('/api/auth/activate/complete', { config: { rateLimit: { max: 10, timeWindow: '5 minutes' } } }, async (req) => {
    const { doc_number, otp, password, email } = parse(CompleteInput, req.body);
    const err = passwordPolicyError(password);
    if (err) throw unprocessable('WEAK_PASSWORD', err, { password: err });

    const key = blindDoc(doc_number);
    const otpHash = sha256(otp);

    const result = await pg.db.tx(async (db) => {
      const [m] = await db.query<{ id: string; first_names: string; last_names: string; activation_locked_at: string | null }>(
        `SELECT id::text AS id, first_names, last_names, activation_locked_at::text
         FROM coopasaportes.member WHERE doc_key = $1`, [key]);
      if (!m) throw new ApiError(404, 'MEMBER_NOT_FOUND', 'No se encontró el afiliado');
      if (m.activation_locked_at) throw new ApiError(403, 'ACTIVATION_LOCKED', 'La activación está bloqueada.');

      const [pending] = await db.query<{ otp_hash: Buffer; email: string; attempts: number; expires_at: string }>(
        `SELECT otp_hash, email, attempts, expires_at::text FROM coopasaportes.activation_otp WHERE member_id = $1`, [m.id]);

      if (!pending) throw unprocessable('NO_OTP', 'No hay un código pendiente. Solicite uno nuevo.');
      if (new Date(pending.expires_at) < new Date()) {
        await db.query('DELETE FROM coopasaportes.activation_otp WHERE member_id = $1', [m.id]);
        await db.query(`UPDATE coopasaportes.member SET activation_locked_at = now(), activation_locked_reason = 'Código expirado' WHERE id = $1`, [m.id]);
        throw unprocessable('OTP_EXPIRED', 'El código expiró. Contacte a la administración para desbloquear su cuenta.');
      }
      if (pending.attempts >= 3) {
        await db.query('DELETE FROM coopasaportes.activation_otp WHERE member_id = $1', [m.id]);
        await db.query(`UPDATE coopasaportes.member SET activation_locked_at = now(), activation_locked_reason = 'Demasiados intentos fallidos' WHERE id = $1`, [m.id]);
        throw new ApiError(403, 'ACTIVATION_LOCKED', 'Demasiados intentos fallidos. Contacte a la administración.');
      }
      if (!timingSafeEqual(Buffer.from(pending.otp_hash), otpHash)) {
        await db.query('UPDATE coopasaportes.activation_otp SET attempts = attempts + 1 WHERE member_id = $1', [m.id]);
        const left = 2 - pending.attempts;
        throw unprocessable('INVALID_OTP', `Código incorrecto. ${left > 0 ? `Le quedan ${left + 1} intento(s).` : 'Último intento.'}`);
      }

      const passwordHash = await hashPassword(password);
      const userId = newId();
      const username = email.trim().toLowerCase();

      const [existing] = await db.query<{ id: string }>(`SELECT id::text AS id FROM coopasaportes.app_user WHERE lower(username) = $1`, [username]);
      if (existing) throw unprocessable('DUPLICATE_USER', 'Ya existe una cuenta con ese correo. Use otro o contacte a la administración.');

      await db.query(
        `INSERT INTO coopasaportes.app_user (id, username, display_name, role, extra_permissions, password_hash, active, must_change_password, member_id, product_scope)
         VALUES ($1, $2, $3, 'SOCIO'::coopasaportes.rol_usuario, '{}', $4, true, false, $5, '{}')`,
        [userId, username, `${m.first_names} ${m.last_names}`, passwordHash, m.id]);

      await db.query('DELETE FROM coopasaportes.activation_otp WHERE member_id = $1', [m.id]);
      await db.query(`UPDATE coopasaportes.member SET activation_locked_at = now(), activation_locked_reason = 'Cuenta activada exitosamente' WHERE id = $1`, [m.id]);

      return { userId, username, display_name: `${m.first_names} ${m.last_names}` };
    }, { readOnly: false });

    return { ok: true, data: { activated: true, username: result.username, display_name: result.display_name } };
  });

  /** Admin: desbloquear la activación de un afiliado. */
  app.put('/api/members/:id/unlock-activation', async (req) => {
    const { id } = parse(z.object({ id: z.string().min(1) }), req.params);
    if (!req.claims) throw new ApiError(401, 'UNAUTHENTICATED', 'Inicie sesión');

    const isAdmin = await pg.db.tx(async (db) => {
      const [u] = await db.query<{ role: string; extra_permissions: string[] }>(
        `SELECT role::text AS role, extra_permissions FROM coopasaportes.app_user WHERE id = $1 AND active = true`, [req.claims!.sub]);
      return u && (u.role === 'GERENTE' || u.role === 'ADMIN_TECNICO' || u.extra_permissions.includes('users.manage'));
    }, { readOnly: true });
    if (!isAdmin) throw new ApiError(403, 'FORBIDDEN', 'Solo la administración puede desbloquear activaciones');

    await pg.db.tx(async (db) => {
      const [m] = await db.query<{ id: string }>(`SELECT id::text AS id FROM coopasaportes.member WHERE id = $1`, [id]);
      if (!m) throw new ApiError(404, 'NOT_FOUND', 'Afiliado no encontrado');

      await db.query('DELETE FROM coopasaportes.activation_otp WHERE member_id = $1', [id]);

      const [existingUser] = await db.query<{ id: string }>(`SELECT id::text AS id FROM coopasaportes.app_user WHERE member_id = $1 AND role = 'SOCIO' AND active = true`, [id]);
      if (existingUser) {
        await db.query('UPDATE coopasaportes.app_user SET active = false WHERE id = $1', [existingUser.id]);
      }

      await db.query(`UPDATE coopasaportes.member SET activation_locked_at = NULL, activation_locked_reason = NULL WHERE id = $1`, [id]);
    }, { readOnly: false });

    return { ok: true, data: { unlocked: true } };
  });
};
