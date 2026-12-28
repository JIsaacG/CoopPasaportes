import { useState } from 'react';
import { api, type LoanView, type PayoffQuote } from '../api/endpoints';
import { ApiException } from '../api/client';
import { useAsync } from '../lib/useAsync';
import { useSubmit } from '../lib/useSubmit';
import { cleanName, pct } from '../lib/productText';
import { formatDate, formatDateTime, formatMoney, fromCents, fullName, label, parseDecimalInput, sumMoney, todayIso, toCents } from '../lib/format';
import { href, navigate } from '../lib/router';
import { useAuth } from '../auth';
import { Alert, Async, BackLink, Button, ErrorBox, LinkButton, Money, PageHead, Stat, StatusBadge, SummaryLine } from '../ui/basic';
import { ChoiceGroup } from '../ui/ChoiceGroup';
import { ConfirmSentence } from '../ui/ConfirmSentence';
import { Disclosure } from '../ui/Disclosure';
import { TextAreaField, TextField } from '../ui/Field';
import { Modal } from '../ui/Modal';
import { OverdueEmailButton } from '../ui/OverdueNotice';
import { LoanSentences, ScheduleTable } from '../ui/SimulationView';
import { CoopLoanPanel, isCoopLoan } from '../ui/CoopLoan';
import { LoanDeliveries, useDeliveryAccounts } from '../ui/LoanDeliveries';
import { useToast } from '../ui/Toast';

type Action = 'approve' | 'reject' | 'disburse' | null;

export function LoanDetail({ id }: { id: string }) {
  const { can, user } = useAuth();
  const q = useAsync(async () => {
    const loan = await api.loanGet(id);
    const member = await api.memberGet(loan.member_id).catch(() => null);
    return { loan, member };
  }, [id]);
  const [action, setAction] = useState<Action>(null);

  return (
    <Async state={q}>
      {({ loan, member }) => {
        const c = loan.contract;
        const sched = loan.schedule.length ? loan.schedule : c?.simulation.rows ?? [];
        const who = member ? fullName(member) : 'el afiliado';
        const open = ['SOLICITADO', 'EN_REVISION'].includes(loan.status);
        // Quien solicitó el préstamo (o ya dio su aprobación) no lo aprueba: debe hacerlo otra persona.
        const ownRequest = loan.origin !== 'IMPORTADO' && Boolean(user) && loan.requested_by === user?.id;
        const alreadyApproved = Boolean(user) && (loan.approvals ?? []).includes(user?.id ?? '');
        const canApprove = can('loans.approve') && !ownRequest && !alreadyApproved;
        const late = loan.status === 'DESEMBOLSADO' && (loan.summary?.overdue_days ?? 0) > 0;
        return (
          <>
            <BackLink href={href('/loans')}>Todos los préstamos</BackLink>
            <PageHead title={`Préstamo de ${formatMoney(loan.principal)}${loan.delivery ? ` (entregados ${formatMoney(loan.delivery.delivered)})` : ''}`}
              subtitle={<span>{member ? <a href={href(`/members/${member.id}`)}>{who}</a> : who} · Préstamo {label(loan.product_code)} · {loan.number} · <StatusBadge status={loan.status} /></span>}
              actions={<>
                {open && can('loans.approve') && <>
                  <Button variant="danger" size="lg" onClick={() => setAction('reject')}>Rechazar</Button>
                  {canApprove && <Button variant="success" size="lg" icon="check" onClick={() => setAction('approve')}>Aprobar</Button>}
                </>}
                {loan.status === 'APROBADO' && can('loans.disburse') && <Button variant="primary" size="lg" icon="cash" onClick={() => setAction('disburse')}>Entregar el dinero</Button>}
                {loan.status === 'DESEMBOLSADO' && can('receipts.write') && <LinkButton href={href(`/collections?member=${loan.member_id}`)} variant="primary" size="lg" icon="cash">Registrar un pago</LinkButton>}
                <LinkButton href={href(`/loans/${loan.id}/print`)} size="lg" icon="print">Documento imprimible</LinkButton>
                {loan.status === 'CANCELADO_POR_PAGO' && <LinkButton href={href(`/loans/${loan.id}/finiquito`)} size="lg" icon="shield">Certificado de finiquito</LinkButton>}
              </>} />
            <div className="stack">
              {open && <Alert tone="info" title="Esta solicitud espera una decisión">{canApprove ? 'Revise las condiciones y pulse «Aprobar» o «Rechazar».'
                : ownRequest ? 'Usted registró esta solicitud: la debe aprobar otra persona (el gerente u otro administrador de este producto).'
                : alreadyApproved ? 'Usted ya la aprobó: falta la segunda aprobación de otra persona.'
                : 'Una persona con permiso de aprobar debe decidir.'}</Alert>}
              {loan.status === 'APROBADO' && <Alert tone="warn" title="Aprobado, pero todavía no se entregó el dinero">{can('loans.disburse') ? 'Cuando entregue el dinero a la persona, pulse «Entregar el dinero».' : 'Una persona con permiso debe entregar el dinero.'}</Alert>}
              {late && (
                <Alert tone="danger" title={`Lleva ${loan.summary?.overdue_days} ${loan.summary?.overdue_days === 1 ? 'día' : 'días'} de atraso`}>
                  <div className="stack tight">
                    <span>Puede registrar un pago con el botón de arriba, o avisarle a {who} que tiene la cuota atrasada.</span>
                    <OverdueEmailButton loan={loan} member={member} />
                  </div>
                </Alert>
              )}

              {(loan.draws?.length ?? 0) > 0 && <LoanDeliveries loan={loan} who={who} onChanged={q.reload} />}
              {isCoopLoan(loan) ? <CoopLoanPanel loan={loan} /> : (<>
              {loan.status === 'DESEMBOLSADO' && loan.summary ? (
                <div className="stats">
                  <Stat label="Debe pagar hoy" value={formatMoney(loan.summary.total_due)} tone={late ? 'warn' : 'ok'} note={late ? 'Incluye lo atrasado' : toCents(loan.summary.total_due) > 0n ? 'Ya venció' : 'Nada vencido por ahora'} />
                  <Stat label="Falta pagar del préstamo" value={formatMoney(loan.summary.outstanding)} note="Sin contar intereses futuros" />
                  <Stat label="Próxima cuota" value={loan.summary.next_due ? formatMoney(loan.summary.next_due.payment) : 'Ninguna'} note={loan.summary.next_due ? `El ${formatDate(loan.summary.next_due.due_date)}` : undefined} />
                </div>
              ) : null}

              <Conditions loan={loan} />

              <Disclosure title="Ver detalle">
                <div className="stack tight">
                  <h3>Fechas</h3>
                  <SummaryLine label="Pedido">{formatDateTime(loan.requested_at)}</SummaryLine>
                  <SummaryLine label="Aprobado">{loan.approved_at ? formatDateTime(loan.approved_at) : 'Todavía no'}</SummaryLine>
                  <SummaryLine label="Dinero entregado">{loan.disbursed_at ? formatDateTime(loan.disbursed_at) : 'Todavía no'}</SummaryLine>
                  <SummaryLine label="Para qué es">{loan.purpose}</SummaryLine>
                  {c && <SummaryLine label="Interés">{pct(c.rate)} al año</SummaryLine>}
                  {c && <p className="muted small">Las condiciones quedaron fijas al aprobar el préstamo. Si después cambian las tasas, este préstamo no cambia.</p>}
                  {loan.summary && (
                    <>
                      <h3 className="mt">Lo que debe hoy</h3>
                      <SummaryLine label="Abono al préstamo"><Money value={loan.summary.capital} /></SummaryLine>
                      <SummaryLine label="Intereses acumulados"><Money value={loan.summary.interest} /></SummaryLine>
                      <SummaryLine label="Gastos"><Money value={loan.summary.fees} /></SummaryLine>
                      <SummaryLine label="Recargo por atraso"><Money value={loan.summary.late} /></SummaryLine>
                      <SummaryLine label="Total" total><Money value={loan.summary.total_due} /></SummaryLine>
                    </>
                  )}
                  <h3 className="mt">Lo que ya pagó</h3>
                  <SummaryLine label="Total pagado"><Money value={sumMoney([loan.paid.capital, loan.paid.interest, loan.paid.fees, loan.paid.late])} /></SummaryLine>
                  <SummaryLine label="Abono al préstamo"><Money value={loan.paid.capital} /></SummaryLine>
                  <SummaryLine label="Intereses"><Money value={loan.paid.interest} /></SummaryLine>
                  <h3 className="mt">Respaldo</h3>
                  <SummaryLine label="Aportaciones que respaldan este préstamo"><Money value={loan.guarantee_reserved} /></SummaryLine>
                  {loan.exceptions.length > 0 && <Alert tone="warn" title="Excepciones">{loan.exceptions.map((e) => `${e.rule}: ${e.reason}`).join('; ')}</Alert>}
                </div>
              </Disclosure>
              {sched.length > 0 && <Disclosure title="Ver tabla de pagos"><ScheduleTable rows={sched} /></Disclosure>}
              </>)}
              {loan.status === 'DESEMBOLSADO' && <Payoff id={id} />}
            </div>
            {action === 'approve' && <ApproveModal loan={loan} who={who} onClose={() => setAction(null)} onDone={() => { setAction(null); navigate(`/loans/${loan.id}/print?event=aprobado`); }} />}
            {action === 'reject' && <RejectModal loan={loan} who={who} onClose={() => setAction(null)} onDone={() => { setAction(null); q.reload(); }} />}
            {action === 'disburse' && <DisburseModal loan={loan} who={who} onClose={() => setAction(null)} onDone={() => { setAction(null); navigate(`/loans/${loan.id}/print?event=entregado`); }} />}
          </>
        );
      }}
    </Async>
  );
}

/** Las tres frases del préstamo: las fijadas al aprobar, o un cálculo del servidor si todavía es solicitud. */
function Conditions({ loan }: { loan: LoanView }) {
  const frozen = loan.contract?.simulation;
  const est = useAsync(async () => {
    if (frozen) return null;
    return api.simulate({ product_id: loan.product_id, principal: loan.principal, installments: loan.installments > 1 ? loan.installments : undefined, disbursement_date: todayIso() });
  }, [loan.id, Boolean(frozen)]);
  const sim = frozen ?? est.data;
  if (!sim) return est.error ? null : <div className="card"><span className="muted">Calculando las condiciones…</span></div>;
  return (
    <div className="card stack tight">
      <h2 style={{ margin: 0 }}>{frozen ? 'Condiciones del préstamo' : 'Condiciones calculadas hoy'}</h2>
      <LoanSentences sim={sim} />
      {!frozen && <p className="muted small" style={{ margin: 0 }}>Quedarán fijas cuando el préstamo se apruebe.</p>}
    </div>
  );
}

function ApproveModal({ loan, who, onClose, onDone }: { loan: LoanView; who: string; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const s = useSubmit();
  const toast = useToast();
  return (
    <Modal title="Aprobar el préstamo" onClose={onClose} busy={s.pending}
      footer={<><Button onClick={onClose} disabled={s.pending}>Atrás</Button>
        <Button variant="success" busy={s.pending} onClick={async () => { const r = await s.run((k) => api.loanApprove(loan.id, note.trim(), k)); if (r) { toast.push('ok', 'El préstamo quedó aprobado.'); onDone(); } }}>Sí, aprobar</Button></>}>
      <div className="stack">
        <ConfirmSentence extra="Al aprobar, quedan fijas la tasa y los gastos de este préstamo. Todavía no se entrega el dinero.">
          Va a aprobar el préstamo de {formatMoney(loan.principal)} para {who}.
        </ConfirmSentence>
        <Disclosure title="Agregar una nota (opcional)"><TextAreaField label="Nota" value={note} onChange={setNote} /></Disclosure>
        {s.error && <ErrorBox error={s.error} />}
      </div>
    </Modal>
  );
}

function RejectModal({ loan, who, onClose, onDone }: { loan: LoanView; who: string; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const s = useSubmit();
  const toast = useToast();
  const short = reason.trim().length < 3;
  return (
    <Modal title="Rechazar la solicitud" onClose={onClose} busy={s.pending}
      footer={<><Button onClick={onClose} disabled={s.pending}>Atrás</Button>
        <Button variant="danger" busy={s.pending} onClick={async () => {
          setTried(true);
          if (short) return;
          const r = await s.run((k) => api.loanReject(loan.id, reason.trim(), k));
          if (r) { toast.push('ok', 'La solicitud quedó rechazada.'); onDone(); }
        }}>Sí, rechazar</Button></>}>
      <div className="stack">
        <ConfirmSentence tone="danger">Va a rechazar la solicitud de {formatMoney(loan.principal)} de {who}.</ConfirmSentence>
        <TextAreaField label="¿Por qué la rechaza?" required value={reason} onChange={setReason} error={tried && short ? 'Escriba el motivo en pocas palabras.' : undefined} />
        {s.error && <ErrorBox error={s.error} />}
      </div>
    </Modal>
  );
}

function DisburseModal({ loan, who, onClose, onDone }: { loan: LoanView; who: string; onClose: () => void; onDone: () => void }) {
  const { accounts, list, acc, setAcc, chosen } = useDeliveryAccounts(loan.product_code);
  const [how, setHow] = useState<'ALL' | 'PART'>('ALL');
  const [raw, setRaw] = useState('');
  const [tried, setTried] = useState(false);
  const s = useSubmit();
  const toast = useToast();
  const sim = loan.contract?.simulation;
  const refinanced = sumMoney((loan.refinances ?? []).map((r) => r.amount));
  const upfront = sim ? sumMoney(sim.fees_at_disbursement.map((f) => f.amount)) : '0.00';
  // Entrega por partes (decisión del 4-dic-2026): solo método coopasaportes, sin gastos descontados y con más de un mes de plazo.
  const canSplit = isCoopLoan(loan) && toCents(upfront) === 0n && loan.installments > 1;
  const part = canSplit && how === 'PART';
  const typed = parseDecimalInput(raw);
  const amount = typed !== null && /^\d+(\.\d{1,2})?$/.test(typed) ? fromCents(toCents(typed)) : null;
  const partError = !part ? null
    : amount === null || toCents(amount) <= 0n ? 'Escriba el monto que entrega hoy.'
    : toCents(amount) >= toCents(loan.principal) ? `Debe ser menos de lo aprobado (${formatMoney(loan.principal)}); si entrega todo, escoja «Todo lo aprobado».`
    : toCents(amount) < toCents(refinanced) ? `Debe alcanzar para cancelar los préstamos anteriores (${formatMoney(refinanced)}).` : null;
  const given = part ? (amount ?? '0.00') : (sim?.net_disbursed ?? loan.principal);
  const net = fromCents(toCents(given) - toCents(refinanced));
  const short = chosen ? toCents(chosen.balance) < toCents(net) : false;
  const pending = part && amount ? fromCents(toCents(loan.principal) - toCents(amount)) : null;
  return (
    <Modal title="Entregar el dinero" onClose={onClose} busy={s.pending} wide
      footer={<><Button onClick={onClose} disabled={s.pending}>Atrás</Button>
        <Button variant="primary" busy={s.pending} disabled={!acc || (short && !partError)} onClick={async () => {
          setTried(true);
          if (partError) return;
          const r = await s.run((k) => api.loanDisburse(loan.id, acc, k, part ? amount! : undefined));
          if (r) { toast.push('ok', part ? 'La primera entrega quedó registrada.' : 'El dinero quedó entregado.'); onDone(); }
        }}>{part ? 'Sí, entregar esta parte' : 'Sí, entregar el dinero'}</Button></>}>
      <div className="stack">
        {canSplit && (
          <ChoiceGroup label="¿Cuánto entrega hoy?" value={how} onChange={(v) => setHow(v as 'ALL' | 'PART')} options={[
            { value: 'ALL', label: `Todo lo aprobado (${formatMoney(loan.principal)})` },
            { value: 'PART', label: 'Solo una parte', sub: 'No hay dinero suficiente: lo demás se entrega después' }]} />
        )}
        {part && (
          <TextField label="¿Cuánto entrega hoy?" prefix="L" inputMode="decimal" value={raw} onChange={setRaw} required
            hint={`Aprobado: ${formatMoney(loan.principal)}.`} error={tried || raw !== '' ? partError ?? undefined : undefined} />
        )}
        {accounts.error ? <ErrorBox error={accounts.error} onRetry={accounts.reload} /> : (
          <ChoiceGroup label="¿De qué cuenta sale el dinero?" value={acc} onChange={setAcc}
            options={list.map((a) => ({ value: a.id, label: cleanName(a.name), sub: `Tiene ${formatMoney(a.balance)}` }))} />
        )}
        {short && !partError && <Alert tone="danger" title="Esa cuenta no tiene suficiente dinero">{canSplit && !part ? 'Escoja otra cuenta, registre primero el ingreso o entregue solo una parte.' : 'Escoja otra cuenta o registre primero el ingreso.'}</Alert>}
        {chosen && !short && !partError && <p className="muted" style={{ margin: 0 }}>A {cleanName(chosen.name)} le quedarán {formatMoney(fromCents(toCents(chosen.balance) - toCents(net)))}.</p>}
        {toCents(refinanced) > 0n && <Alert tone="info" title="Refinanciamiento">De los {formatMoney(given)}, {formatMoney(refinanced)} cancelan {(loan.refinances ?? []).map((r) => r.number).join(', ')} (saldo + interés del mes). En efectivo se entregan {formatMoney(net)}.</Alert>}
        {part ? (
          <ConfirmSentence extra={`El plazo de ${loan.installments} meses queda fijo desde hoy y el interés se cobra solo sobre lo entregado. Lo que falta se entrega con «Entregar otra parte» cuando haya dinero; la cuota se recalcula con cada entrega.`}>
            Va a entregar {amount && !partError ? formatMoney(net) : 'una parte'} a {who}{chosen ? ` desde ${cleanName(chosen.name)}` : ''}{pending && !partError ? `; quedan ${formatMoney(pending)} por entregar` : ''}.
          </ConfirmSentence>
        ) : (
          <ConfirmSentence extra="Esto solo se puede hacer una vez.">
            Va a entregar {formatMoney(net)} a {who}{chosen ? ` desde ${cleanName(chosen.name)}` : ''}{Number(upfront) > 0 ? ` (se descuentan ${formatMoney(upfront)} de gastos administrativos)` : ''}.
          </ConfirmSentence>
        )}
        {s.error && <ErrorBox error={s.error} />}
      </div>
    </Modal>
  );
}

function Payoff({ id }: { id: string }) {
  const [date, setDate] = useState(todayIso());
  const [quote, setQuote] = useState<PayoffQuote | null>(null);
  const [err, setErr] = useState<ApiException | null>(null);
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true); setErr(null);
    try { setQuote(await api.loanPayoff(id, date)); } catch (e) { setErr(ApiException.from(e)); setQuote(null); } finally { setBusy(false); }
  }
  return (
    <Disclosure title="Pagar todo el préstamo de una vez">
      <div className="stack tight">
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <TextField label="¿En qué fecha lo pagaría?" type="date" value={date} onChange={setDate} />
          <Button busy={busy} onClick={() => void go()}>Calcular</Button>
        </div>
        {err && <ErrorBox error={err} />}
        {quote && (
          <div>
            {Object.entries(quote.parts).map(([k, v]) => <SummaryLine key={k} label={label(k.toUpperCase())}><Money value={v} /></SummaryLine>)}
            <SummaryLine label="Total para cancelar el préstamo" total><Money value={quote.total} /></SummaryLine>
            <p className="muted small">No incluye intereses futuros. Para cobrarlo, use «Registrar un pago» con ese monto.</p>
          </div>
        )}
      </div>
    </Disclosure>
  );
}
