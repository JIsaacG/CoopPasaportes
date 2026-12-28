import type { CommandExecutor } from '../core/executor.js';
import { pausedReason, recordReminders, reminderCandidates, reminderMessage, type ReminderRun, type SentReminder } from '../handlers/reminders.js';
import { Mutex } from '../util/mutex.js';
import type { Mailer } from './mailer.js';

export interface ReminderJobResult {
  status: 'DONE' | 'PAUSED' | 'NO_SMTP';
  message: string | null;
  run: ReminderRun | null;
  errors: { loan_number: string; member_name: string; email: string; error: string }[];
}

// Una corrida a la vez por proceso: evita que el cron y un clic manual envíen el mismo aviso dos veces.
const mutex = new Mutex();

/** Envía los recordatorios que tocan hoy (10, 5 y 1 día antes) y los anota para no repetirlos. */
export function runReminders(exec: CommandExecutor, mailer: Mailer | null, userId: string, trigger: ReminderRun['trigger'], session?: string): Promise<ReminderJobResult> {
  return mutex.run(async () => {
    const { data } = await exec.read(userId, 'settings.write', (c) => ({ paused: pausedReason(c), coop: c.repo.settings().name, today: c.today, list: reminderCandidates(c) }), session);
    if (data.paused) return { status: 'PAUSED', message: data.paused, run: null, errors: [] };
    if (!mailer) return { status: 'NO_SMTP', message: 'Falta configurar el servidor de correo (SMTP).', run: null, errors: [] };

    const due = data.list.filter((c) => !c.sent_days.includes(c.days_before));
    const sent: SentReminder[] = [];
    const errors: ReminderJobResult['errors'] = [];
    for (const c of due.filter((x) => x.has_email)) {
      try {
        await mailer.send(reminderMessage(c, data.coop));
        sent.push({ key: c.key, loan_id: c.loan_id, loan_number: c.loan_number, member_id: c.member_id, member_name: c.member_name, email: c.email, n: c.n, due_date: c.due_date, days_before: c.days_before, sent_at: exec.clock().toISOString() });
      } catch (e) {
        errors.push({ loan_number: c.loan_number, member_name: c.member_name, email: c.email, error: e instanceof Error ? e.message : String(e) });
      }
    }
    const run: ReminderRun = { at: exec.clock().toISOString(), business_date: data.today, sent: sent.length, failed: errors.length, without_email: due.filter((x) => !x.has_email).length, trigger };
    // Solo se confirma un cambio en los datos si hubo algo que anotar.
    if (sent.length || errors.length) await exec.run({ name: 'reminders.record', userId, permission: 'settings.write', payload: { sent, run }, handler: recordReminders, session });
    if (errors.length) console.error(`[recordatorios] ${errors.length} correo(s) no se pudieron enviar:`, errors.map((e) => `${e.email}: ${e.error}`).join('; '));
    return { status: 'DONE', message: null, run, errors };
  });
}
