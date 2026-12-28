import { describe, expect, it } from 'vitest';
import { reminderSlot } from './handlers/reminders.js';
import type { Mailer, MailMessage } from './mail/mailer.js';
import { addDays } from './util/dates.js';
import { makeHarness, type Harness } from './testkit.js';

type Any = Record<string, any>;

function fakeMailer(fail = false): Mailer & { outbox: MailMessage[] } {
  const outbox: MailMessage[] = [];
  return {
    outbox, from: 'coopasaportes <avisos@example.invalid>', host: 'smtp.example.invalid',
    async send(m) { if (fail) throw new Error('rechazado'); outbox.push(m); },
    async verify() {}};
}
/** Mueve el reloj al mediodía de Tegucigalpa del día indicado. */
const setDay = (h: Harness, day: string) => { h.deps.exec.clock = () => new Date(`${day}T18:00:00Z`); };

async function firstDue(h: Harness, admin: string): Promise<{ loan: Any; due: string; member: Any }> {
  const loans = (await h.call(admin, 'GET', '/loans')).body.data as Any[];
  const loan = loans.find((l) => l.status === 'DESEMBOLSADO' && l.summary?.next_due)!;
  const member = (await h.call(admin, 'GET', `/members/${loan.member_id}`)).body.data as Any;
  return { loan, due: loan.summary.next_due.due_date as string, member };
}

describe('recordatorios de pago por correo', () => {
  it('a cada día que falta le toca un solo aviso: 10, 5 o 1', () => {
    expect([0, 1, 2, 5, 6, 10, 11].map(reminderSlot)).toEqual([null, 1, 5, 5, 10, 10, null]);
  });

  it('avisa 10, 5 y 1 día antes al correo del expediente, sin repetir', async () => {
    const mail = fakeMailer();
    const h = await makeHarness({ mailer: mail });
    const admin = await h.login();
    const { loan, due, member } = await firstDue(h, admin);
    const mine = () => mail.outbox.filter((m) => m.to === member.email && m.subject.includes(loan.number));

    for (const [before, words] of [[10, 'en 10 días'], [5, 'en 5 días'], [1, 'mañana']] as const) {
      setDay(h, addDays(due, -before));
      const r = await h.call(admin, 'POST', '/reminders/run');
      expect(r.status).toBe(200);
      expect(r.body.data.status).toBe('DONE');
      expect(mine().at(-1)?.subject).toContain(words);
      // La misma corrida otra vez el mismo día no vuelve a enviar.
      const again = mine().length;
      await h.call(admin, 'POST', '/reminders/run');
      expect(mine().length).toBe(again);
    }
    expect(mine()).toHaveLength(3);
    expect(mine()[0]!.text).toContain(member.first_names);

    const status = (await h.call(admin, 'GET', '/reminders')).body.data as Any;
    expect(status.smtp.configured).toBe(true);
    expect(status.recent.filter((r: Any) => r.loan_id === loan.id).map((r: Any) => r.days_before).sort()).toEqual([1, 10, 5].sort());
    expect(status.last_run.trigger).toBe('manual');
  });

  it('el cron entra solo con su clave y se pausa con la fecha de demostración', async () => {
    const mail = fakeMailer();
    const h = await makeHarness({ mailer: mail });
    const admin = await h.login();
    const { due } = await firstDue(h, admin);
    setDay(h, addDays(due, -10));
    expect((await h.call(null, 'GET', '/cron/reminders')).status).toBe(401);
    expect((await h.call(null, 'GET', '/cron/reminders', undefined, { authorization: 'Bearer otra-clave' })).status).toBe(401);
    const ok = await h.call(null, 'GET', '/cron/reminders', undefined, { authorization: 'Bearer test-cron-secret' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.run.trigger).toBe('cron');
    expect(mail.outbox.length).toBeGreaterThan(0);

    expect((await h.call(admin, 'PUT', '/settings', { demo_as_of: addDays(due, -5) })).status).toBe(200);
    const sent = mail.outbox.length;
    const paused = await h.call(admin, 'POST', '/reminders/run');
    expect(paused.body.data.status).toBe('PAUSED');
    expect(mail.outbox.length).toBe(sent);
  });

  it('sin SMTP no envía y lo dice; un correo rechazado no se marca como enviado', async () => {
    const h = await makeHarness();
    const admin = await h.login();
    expect((await h.call(admin, 'POST', '/reminders/run')).body.data.status).toBe('NO_SMTP');
    expect((await h.call(admin, 'POST', '/reminders/test', { to: 'yo@example.invalid' })).body.code).toBe('SMTP_NOT_CONFIGURED');

    const bad = await makeHarness({ mailer: fakeMailer(true) });
    const a2 = await bad.login();
    const { due } = await firstDue(bad, a2);
    setDay(bad, addDays(due, -1));
    const r = (await bad.call(a2, 'POST', '/reminders/run')).body.data as Any;
    expect(r.run.failed).toBeGreaterThan(0);
    expect(r.run.sent).toBe(0);
    expect((await bad.call(a2, 'GET', '/reminders')).body.data.recent).toHaveLength(0);
  });
});
