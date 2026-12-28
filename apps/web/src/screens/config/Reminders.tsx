import { useState } from 'react';
import { api, type ReminderJobResult, type ReminderRow, type ReminderSent, type RemindersStatus } from '../../api/endpoints';
import { useAuth } from '../../auth';
import { formatDate, formatDateTime, formatMoney, toCents } from '../../lib/format';
import { href } from '../../lib/router';
import { useAsync } from '../../lib/useAsync';
import { useSubmit } from '../../lib/useSubmit';
import { Alert, Async, BackLink, Badge, Button, Card, ErrorBox, PageHead } from '../../ui/basic';
import { TextField } from '../../ui/Field';
import { Table } from '../../ui/Table';
import { useToast } from '../../ui/Toast';

const whenText = (days: number): string => (days === 1 ? 'mañana' : `en ${days} días`);
const beforeText = (days: number): string => (days === 1 ? '1 día antes' : `${days} días antes`);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Recordatorios de pago: 10, 5 y 1 día antes del vencimiento, al correo del expediente. */
export function RemindersScreen() {
  const q = useAsync(() => api.reminders(), []);
  return (
    <>
      <BackLink href={href('/more')}>Más opciones</BackLink>
      <PageHead title="Recordatorios de pago por correo" subtitle="El sistema avisa a cada persona, al correo de su expediente, 10 días, 5 días y 1 día antes de que venza su cuota." />
      <Async state={q}>{(s) => <RemindersBody s={s} onChanged={q.reload} />}</Async>
    </>
  );
}

function RemindersBody({ s, onChanged }: { s: RemindersStatus; onChanged: () => void }) {
  const { can } = useAuth();
  const manage = can('settings.write');
  const missing = s.upcoming.filter((r) => !r.has_email);
  return (
    <div className="stack">
      <Card title="Estado">
        <div className="stack tight">
          {s.smtp.configured
            ? <Alert tone="ok">El correo está listo. Los avisos salen desde <strong>{s.smtp.from}</strong> (servidor {s.smtp.host}).</Alert>
            : <Alert tone="warn" title="Falta configurar el servidor de correo">Mientras no se configure, no se envía ningún recordatorio. Quien administra el sistema debe cargar los datos SMTP en el servidor de la API (vea docs/CONFIGURACION_API_SECRETOS.md).</Alert>}
          {s.paused && <Alert tone="warn" title="Recordatorios en pausa">{s.paused}</Alert>}
          {!s.cron && <Alert tone="info">El envío automático diario en Vercel necesita la clave CRON_SECRET en el servidor. Mientras tanto puede enviarlos con el botón de abajo.</Alert>}
          <p style={{ margin: 0 }}>
            {s.last_run
              ? <>Última revisión: <strong>{formatDateTime(s.last_run.at)}</strong> ({s.last_run.trigger === 'cron' ? 'automática' : 'manual'}): {plural(s.last_run.sent, 'aviso enviado', 'avisos enviados')}{s.last_run.failed ? `, ${s.last_run.failed} con error` : ''}{s.last_run.without_email ? `, ${s.last_run.without_email} sin correo` : ''}.</>
              : 'Todavía no se ha enviado ningún recordatorio.'}
          </p>
        </div>
      </Card>

      {manage && <Actions s={s} onChanged={onChanged} />}

      <Card title="Cuotas que vencen en los próximos 10 días">
        <div className="stack tight">
          {missing.length > 0 && <Alert tone="warn">{plural(missing.length, 'persona no tiene', 'personas no tienen')} un correo válido en su expediente y no recibirán el aviso. Agréguelo desde sus datos.</Alert>}
          <Table<ReminderRow> caption="Cuotas próximas a vencer" rows={s.upcoming} rowKey={(r) => r.key} emptyTitle="Ninguna cuota vence en los próximos 10 días" columns={[
            { key: 'p', header: 'Persona', render: (r) => <a href={href(`/members/${r.member_id}`)}>{r.member_name}</a> },
            { key: 'l', header: 'Préstamo', render: (r) => <a href={href(`/loans/${r.loan_id}`)}>{r.loan_number}</a> },
            { key: 'd', header: 'Vence', render: (r) => <>{formatDate(r.due_date)} <span className="muted">({whenText(r.days_left)})</span></> },
            { key: 'm', header: 'Cuota', numeric: true, render: (r) => <>{formatMoney(r.payment)}{toCents(r.arrears) > 0n && <div className="muted small">+ {formatMoney(r.arrears)} atrasado</div>}</> },
            { key: 'e', header: 'Correo', render: (r) => (r.has_email ? r.email : <><Badge tone="warn">Sin correo</Badge> <a href={href(`/members/${r.member_id}`)}>Agregar</a></>) },
            { key: 'a', header: 'Avisos', render: (r) => (
              <span className="row" style={{ gap: '.3rem' }}>
                {s.days.map((d) => <Badge key={d} tone={r.sent_days.includes(d) ? 'ok' : d === r.days_before ? 'info' : 'neutral'}>{d === 1 ? '1 día' : `${d} días`}{r.sent_days.includes(d) ? ' ✓' : ''}</Badge>)}
              </span>
            ) }]} />
          <p className="muted small" style={{ margin: 0 }}>Verde: aviso ya enviado. Azul: el aviso que toca ahora.</p>
        </div>
      </Card>

      <Card title="Últimos avisos enviados">
        <Table<ReminderSent> caption="Últimos avisos enviados" rows={s.recent} rowKey={(r) => r.key} emptyTitle="Todavía no se ha enviado ningún aviso" columns={[
          { key: 't', header: 'Enviado', render: (r) => formatDateTime(r.sent_at) },
          { key: 'p', header: 'Persona', render: (r) => r.member_name },
          { key: 'l', header: 'Préstamo', render: (r) => `${r.loan_number} · cuota ${r.n}` },
          { key: 'd', header: 'Aviso', render: (r) => `${beforeText(r.days_before)} del ${formatDate(r.due_date)}` },
          { key: 'e', header: 'Correo', render: (r) => r.email }]} />
      </Card>
    </div>
  );
}

function Actions({ s, onChanged }: { s: RemindersStatus; onChanged: () => void }) {
  const [to, setTo] = useState('');
  const [result, setResult] = useState<ReminderJobResult | null>(null);
  const test = useSubmit();
  const run = useSubmit();
  const toast = useToast();
  const disabled = !s.smtp.configured;
  return (
    <Card title="Enviar">
      <div className="stack">
        <form className="row" style={{ alignItems: 'flex-end' }} noValidate onSubmit={async (e) => {
          e.preventDefault();
          const r = await test.run((k) => api.remindersTest(to.trim(), k));
          if (r) toast.push('ok', `Correo de prueba enviado a ${r.to}. Revise la bandeja de entrada (y la de correo no deseado).`);
        }}>
          <TextField label="Probar el correo: enviar un mensaje de prueba a" type="email" value={to} onChange={setTo} placeholder="nombre@correo.com" error={test.error?.fields?.to} />
          <Button type="submit" icon="mail" busy={test.pending} disabled={disabled || !to.trim()}>Enviar correo de prueba</Button>
        </form>
        {test.error && !test.error.fields && <ErrorBox error={test.error} />}

        <div className="stack tight">
          <p style={{ margin: 0 }}>Los recordatorios se envían solos una vez al día. Si quiere, puede enviar ahora los que tocan hoy; los que ya salieron no se repiten.</p>
          <div><Button variant="primary" icon="mail" busy={run.pending} disabled={disabled || Boolean(s.paused)} onClick={async () => {
            const r = await run.run((k) => api.remindersRun(k));
            if (r) { setResult(r); onChanged(); }
          }}>Enviar ahora los recordatorios de hoy</Button></div>
          {run.error && <ErrorBox error={run.error} />}
          {result?.message && <Alert tone="warn">{result.message}</Alert>}
          {result?.run && <Alert tone={result.run.failed ? 'warn' : 'ok'}>
            {result.run.sent ? `Listo: ${plural(result.run.sent, 'aviso enviado', 'avisos enviados')}.` : 'No había avisos pendientes para hoy.'}
            {result.errors.length > 0 && <> No se pudieron enviar {result.errors.length}: {result.errors.map((e) => `${e.member_name} (${e.email})`).join(', ')}. Se intentará de nuevo en la próxima revisión.</>}
          </Alert>}
        </div>
      </div>
    </Card>
  );
}
