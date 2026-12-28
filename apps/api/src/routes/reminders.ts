import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { SYSTEM_USER_ID } from '../core/executor.js';
import { ApiError, unprocessable } from '../errors.js';
import { remindersStatus, testMessage } from '../handlers/reminders.js';
import { looksLikeEmail } from '../mail/mailer.js';
import { runReminders } from '../mail/reminderJob.js';
import { parse, query, sessionOf, uid, type Register } from './kit.js';

const sameSecret = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Recordatorios de pago por correo: estado, envío manual, correo de prueba y la llamada diaria del cron. */
export const reminderRoutes: Register = (app, d) => {
  const smtp = () => ({ configured: d.mailer !== null, from: d.mailer?.from ?? null, host: d.mailer?.host ?? null });

  app.get('/api/reminders', async (req) => query(d, req, 'loans.read', (c) => remindersStatus(c, smtp(), d.config.cronSecret !== null)));

  app.post('/api/reminders/run', async (req) => ({ ok: true, data: await runReminders(d.exec, d.mailer, uid(req), 'manual', sessionOf(req)) }));

  app.post('/api/reminders/test', async (req) => {
    const { to } = parse(z.object({ to: z.string().trim() }), req.body);
    if (!looksLikeEmail(to)) throw unprocessable('INVALID_EMAIL', 'Escriba un correo válido', { to: 'Escriba un correo válido, por ejemplo nombre@correo.com' });
    const { data: coop } = await d.exec.read(uid(req), 'settings.write', (c) => c.repo.settings().name, sessionOf(req));
    if (!d.mailer) throw unprocessable('SMTP_NOT_CONFIGURED', 'Falta configurar el servidor de correo (SMTP)');
    try {
      await d.mailer.send(testMessage(to, coop));
    } catch (e) {
      throw unprocessable('SMTP_FAILED', `El servidor de correo rechazó el envío: ${e instanceof Error ? e.message : String(e)}`);
    }
    return { ok: true, data: { to } };
  });

  // Vercel Cron llama con «Authorization: Bearer <CRON_SECRET>». Ruta pública (sin sesión), protegida por esa clave.
  app.get('/api/cron/reminders', async (req) => {
    const secret = d.config.cronSecret;
    const header = req.headers.authorization ?? '';
    if (!secret || !sameSecret(header, `Bearer ${secret}`)) throw new ApiError(401, 'UNAUTHENTICATED', 'Clave del cron no válida');
    return { ok: true, data: await runReminders(d.exec, d.mailer, SYSTEM_USER_ID, 'cron') };
  });
};
