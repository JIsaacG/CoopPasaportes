import type { Member } from '@coopasaportes/contracts';
import { api, type LoanView } from '../api/endpoints';
import { useAuth } from '../auth';
import { formatDate, formatMoney, fullName, todayIso, toCents } from '../lib/format';
import { href } from '../lib/router';
import { useAsync } from '../lib/useAsync';
import { Icon } from './icons';

const looksLikeEmail = (s: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());

/** Texto del aviso de cuota atrasada (asunto y cuerpo). */
export function overdueMessage(loan: LoanView, member: Member, coop: string, sender: string): { subject: string; body: string } {
  const s = loan.summary;
  const days = s?.overdue_days ?? 0;
  const lines = [
    `Buen día, ${fullName(member)}:`,
    '',
    `Le escribimos de ${coop} para avisarle que la cuota de su préstamo ${loan.number} está atrasada.`,
    '',
    `- Días de atraso: ${days}`,
    `- Monto a pagar hoy (${formatDate(todayIso())}): ${formatMoney(s?.total_due ?? '0')}`,
    ...(s && toCents(s.late) > 0n ? [`  (incluye ${formatMoney(s.late)} de recargo por atraso)`] : []),
    ...(s?.next_due ? [`- Próxima cuota: ${formatMoney(s.next_due.payment)} el ${formatDate(s.next_due.due_date)}`] : []),
    '',
    'Le pedimos ponerse al día lo antes posible para evitar más recargos. Puede pagar en nuestra oficina, por depósito o por transferencia.',
    'Si ya hizo el pago, por favor responda este correo con el comprobante y no tome en cuenta este aviso.',
    '',
    'Atentamente,',
    sender,
    coop];
  return { subject: `Aviso de cuota atrasada - Préstamo ${loan.number}`, body: lines.join('\r\n') };
}

/**
 * Botón «Enviar aviso por correo»: abre el programa de correo de quien atiende con el destinatario,
 * el asunto y el mensaje ya escritos (no requiere servidor de correo). Solo hay que pulsar «Enviar».
 */
export function OverdueEmailButton({ loan, member }: { loan: LoanView; member: Member | null }) {
  const { user } = useAuth();
  const settings = useAsync(() => api.settingsGet().catch(() => null), []);
  const email = member?.email?.trim() ?? '';

  if (!member || !looksLikeEmail(email)) {
    return (
      <span className="muted">
        <Icon name="mail" /> No se puede enviar el aviso por correo: {member ? `${fullName(member)} no tiene un correo registrado` : 'no se encontró a la persona'}.
        {member && <> <a href={href(`/members/${member.id}`)}>Agregar el correo en sus datos</a>.</>}
      </span>
    );
  }
  const { subject, body } = overdueMessage(loan, member, settings.data?.name || 'coopasaportes', user?.display_name ?? '');
  const mailto = `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  return (
    <div className="stack tight">
      <a className="btn lg" href={mailto}>
        <Icon name="mail" /> Enviar aviso de atraso por correo
      </a>
      <span className="muted small">Se abre su programa de correo con el mensaje listo para {email}. Revíselo y pulse «Enviar».</span>
    </div>
  );
}
