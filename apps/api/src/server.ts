import { buildApp } from './app.js';
import { createBackend, loadConfig } from './config.js';
import { SYSTEM_USER_ID } from './core/executor.js';
import { runReminders } from './mail/reminderJob.js';

const config = loadConfig();
const store = createBackend(config);
const { app, deps } = await buildApp({ store, config });
if (!config.production && config.sessionSecret.startsWith('dev-only')) console.warn('[api] SESSION_SECRET no definido: usando secreto de desarrollo');
await app.listen({ port: config.port, host: process.env.HOST ?? '127.0.0.1' });
console.log(`[api] coopasaportes API escuchando en http://127.0.0.1:${config.port} (store=${config.dataStore}) - ENTORNO DE PRUEBAS, DATOS FICTICIOS`);

// En un servidor propio (en Vercel lo hace el cron de vercel.json): revisa los recordatorios al arrancar y cada 6 horas.
// Los avisos ya enviados quedan anotados y no se repiten.
if (deps.mailer) {
  const tick = () => runReminders(deps.exec, deps.mailer, SYSTEM_USER_ID, 'cron')
    .then((r) => console.log(`[recordatorios] ${r.status}${r.run ? `: ${r.run.sent} enviado(s), ${r.run.failed} con error, ${r.run.without_email} sin correo` : r.message ? `: ${r.message}` : ''}`))
    .catch((e: unknown) => console.error('[recordatorios] error:', e instanceof Error ? e.message : e));
  setTimeout(tick, 60_000).unref();
  setInterval(tick, 6 * 3_600_000).unref();
}
