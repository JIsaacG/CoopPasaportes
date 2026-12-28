import type { CommandCtx, HandlerOutput, ReadCtx } from '../core/executor.js';
import { graceDays } from '../core/coop.js';
import { P } from '../core/repo.js';
import { paymentCalendar, summarize } from '../core/loanView.js';
import { looksLikeEmail, type MailMessage } from '../mail/mailer.js';
import { addDays, daysBetween } from '../util/dates.js';
import { ZERO, gt } from '../util/money.js';

/** Días antes del vencimiento en que se avisa al afiliado. */
export const REMINDER_DAYS = [10, 5, 1] as const;
/** Los registros de cuotas vencidas hace más de esto se descartan del historial de envíos. */
const LOG_KEEP_DAYS = 90;

export interface SentReminder { key: string; loan_id: string; loan_number: string; member_id: string; member_name: string; email: string; n: number; due_date: string; days_before: number; sent_at: string }
export interface ReminderRun { at: string; business_date: string; sent: number; failed: number; without_email: number; trigger: 'cron' | 'manual' }
export interface ReminderLog { sent: Record<string, SentReminder>; last_run: ReminderRun | null }

/** Una cuota que vence dentro de los próximos 10 días y el aviso que le corresponde hoy. */
export interface ReminderCandidate {
  key: string; loan_id: string; loan_number: string; member_id: string; member_name: string; email: string; has_email: boolean;
  n: number; due_date: string; payment: string; days_left: number; days_before: number;
  /** Lo que el préstamo ya tiene atrasado (se menciona en el correo). */
  arrears: string;
  /** Avisos de esta cuota que ya salieron (10, 5, 1). */
  sent_days: number[];
}

const readLog = (ctx: ReadCtx): ReminderLog => ctx.repo.ws.read<ReminderLog>(P.reminders) ?? { sent: {}, last_run: null };

/** El aviso que corresponde según los días que faltan: 6-10 → el de 10 días, 2-5 → el de 5, 1 → el de 1. Si un día no corre la tarea, el aviso sale al siguiente. */
export function reminderSlot(daysLeft: number): number | null {
  if (daysLeft < 1) return null;
  return [...REMINDER_DAYS].sort((a, b) => a - b).find((d) => daysLeft <= d) ?? null;
}

/** Por qué hoy no se envían recordatorios (null = se pueden enviar). */
export function pausedReason(ctx: ReadCtx): string | null {
  if (ctx.repo.settings().demo_as_of) return 'La fecha de trabajo está fija (demostración con datos históricos). Para no avisar a los socios sobre cuotas de esos datos, los recordatorios no se envían mientras siga así.';
  return null;
}

/** Cuotas sin pagar que vencen en los próximos 10 días, con el aviso que les toca hoy. */
export function reminderCandidates(ctx: ReadCtx): ReminderCandidate[] {
  const { repo, today } = ctx;
  const log = readLog(ctx);
  const grace = graceDays(repo);
  const members = new Map(repo.members().map((m) => [m.id, m]));
  const out: ReminderCandidate[] = [];
  for (const loan of repo.loans()) {
    if (loan.status !== 'DESEMBOLSADO') continue;
    const m = members.get(loan.member_id);
    if (!m) continue;
    for (const row of paymentCalendar(loan, today, grace)) {
      if (row.status === 'PAGADA') continue;
      const daysLeft = daysBetween(today, row.due_date);
      const slot = reminderSlot(daysLeft);
      if (slot === null) continue;
      const base = `${loan.id}:${row.n}:${row.due_date}`;
      const s = summarize(loan, today, grace);
      out.push({
        key: `${base}:${slot}`, loan_id: loan.id, loan_number: loan.number, member_id: m.id, member_name: `${m.first_names} ${m.last_names}`,
        email: m.email.trim(), has_email: looksLikeEmail(m.email), n: row.n, due_date: row.due_date, payment: row.payment,
        days_left: daysLeft, days_before: slot,
        arrears: s && s.overdue_days > 0 && gt(s.total_due, ZERO) ? s.total_due : ZERO,
        sent_days: REMINDER_DAYS.filter((d) => log.sent[`${base}:${d}`])});
    }
  }
  return out.sort((a, b) => a.due_date.localeCompare(b.due_date) || a.member_name.localeCompare(b.member_name));
}

/** Lo que muestra la pantalla de recordatorios. */
export function remindersStatus(ctx: ReadCtx, smtp: { configured: boolean; from: string | null; host: string | null }, cron: boolean) {
  const log = readLog(ctx);
  return {
    today: ctx.today, days: REMINDER_DAYS, smtp, cron, paused: pausedReason(ctx),
    upcoming: reminderCandidates(ctx),
    recent: Object.values(log.sent).sort((a, b) => b.sent_at.localeCompare(a.sent_at)).slice(0, 50),
    last_run: log.last_run};
}

/** Guarda los avisos enviados (para no repetirlos) y el resumen de la corrida. */
export function recordReminders(ctx: CommandCtx, p: { sent: SentReminder[]; run: ReminderRun }): HandlerOutput<ReminderRun> {
  const log = readLog(ctx);
  const cutoff = addDays(ctx.today, -LOG_KEEP_DAYS);
  const kept = Object.fromEntries(Object.entries(log.sent).filter(([, r]) => r.due_date >= cutoff));
  for (const r of p.sent) kept[r.key] = r;
  ctx.repo.ws.write(P.reminders, { sent: kept, last_run: p.run } satisfies ReminderLog);
  return {
    data: p.run, type: 'reminders.sent',
    audit: [{ action: 'reminders.sent', entity: 'reminders', entity_id: ctx.commandId, detail: { sent: p.run.sent, failed: p.run.failed, without_email: p.run.without_email, trigger: p.run.trigger } }]};
}

/* ───── Texto del correo ───── */

const money = (v: string): string => `L ${Number(v).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const longDate = (d: string): string => new Date(`${d}T12:00:00Z`).toLocaleDateString('es-HN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
const when = (days: number): string => (days === 1 ? 'mañana' : `en ${days} días`);

export function reminderMessage(c: ReminderCandidate, coop: string): MailMessage {
  const subject = `Recordatorio: su cuota vence ${when(c.days_left)} - Préstamo ${c.loan_number}`;
  const facts: [string, string][] = [
    ['Préstamo', c.loan_number],
    ['Cuota', `No. ${c.n}`],
    ['Fecha de pago', longDate(c.due_date)],
    ['Monto de la cuota', money(c.payment)]];
  const arrears = gt(c.arrears, ZERO) ? `Además, su préstamo tiene ${money(c.arrears)} atrasados. Le pedimos ponerse al día junto con esta cuota.` : null;
  const intro = `Le recordamos que la cuota de su préstamo vence ${when(c.days_left)}.`;
  const how = 'Puede pagar en nuestra oficina, por depósito o por transferencia. Si ya realizó el pago, no tome en cuenta este mensaje.';
  const text = [
    `Buen día, ${c.member_name}:`, '', intro, '',
    ...facts.map(([k, v]) => `- ${k}: ${v}`), '',
    ...(arrears ? [arrears, ''] : []),
    how, '', 'Atentamente,', coop, '',
    'Este es un mensaje automático; por favor no responda a este correo.'].join('\r\n');
  const html = `<!doctype html><html lang="es"><body style="margin:0;padding:24px;background:#f4f4f1;font-family:Arial,Helvetica,sans-serif;color:#1c2333">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;padding:28px;border:1px solid #e2e2dc">
<p style="margin:0 0 16px;font-size:16px">Buen día, <strong>${esc(c.member_name)}</strong>:</p>
<p style="margin:0 0 20px;font-size:16px">${esc(intro)}</p>
<table role="presentation" style="width:100%;border-collapse:collapse;font-size:15px;margin:0 0 20px">
${facts.map(([k, v]) => `<tr><td style="padding:8px 0;border-bottom:1px solid #eeeeea;color:#5a6172">${esc(k)}</td><td style="padding:8px 0;border-bottom:1px solid #eeeeea;text-align:right"><strong>${esc(v)}</strong></td></tr>`).join('\n')}
</table>
${arrears ? `<p style="margin:0 0 16px;padding:12px;background:#fbeaea;border-radius:6px;font-size:15px">${esc(arrears)}</p>` : ''}
<p style="margin:0 0 20px;font-size:15px">${esc(how)}</p>
<p style="margin:0;font-size:15px">Atentamente,<br><strong>${esc(coop)}</strong></p>
</div>
<p style="max-width:560px;margin:12px auto 0;font-size:12px;color:#7a8090;text-align:center">Este es un mensaje automático; por favor no responda a este correo.</p>
</body></html>`;
  return { to: c.email, subject, text, html };
}

export function testMessage(to: string, coop: string): MailMessage {
  const text = `Este es un correo de prueba de ${coop}. Si lo recibió, el servidor de correo quedó bien configurado y los recordatorios de pago podrán enviarse.`;
  return { to, subject: `Correo de prueba - ${coop}`, text, html: `<p style="font-family:Arial,Helvetica,sans-serif;font-size:15px">${esc(text)}</p>` };
}
