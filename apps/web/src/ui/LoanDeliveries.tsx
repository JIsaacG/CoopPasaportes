import { useEffect, useState } from 'react';
import type { LoanDraw, ProductCode, TreasuryAccount } from '@coopasaportes/contracts';
import { api, type LoanView } from '../api/endpoints';
import { useAuth } from '../auth';
import { cleanName } from '../lib/productText';
import { formatDate, formatMoney, fromCents, parseDecimalInput, toCents, todayIso } from '../lib/format';
import { useAsync } from '../lib/useAsync';
import { useProductScope } from '../lib/scope';
import { useSubmit } from '../lib/useSubmit';
import { Alert, Button, ErrorBox, Stat } from './basic';
import { ChoiceGroup } from './ChoiceGroup';
import { ConfirmSentence } from './ConfirmSentence';
import { TextAreaField, TextField } from './Field';
import { Modal } from './Modal';
import { Table } from './Table';
import { useToast } from './Toast';

/*
 * Préstamo entregado por partes (decisión del 4-dic-2026): la gerencia aprueba un monto y entrega lo que hay en caja; lo
 * demás se entrega después. El plazo queda fijo desde la primera entrega y el interés se cobra solo sobre lo entregado:
 * el mes de una entrega paga su interés por los días que la persona tuvo el dinero y desde el mes siguiente el mes completo.
 */

/** Las entregas vigentes (sin las anuladas), en orden. */
export const liveDraws = (loan: Pick<LoanView, 'draws'>): LoanDraw[] => (loan.draws ?? []).filter((d) => !d.reversal).sort((a, b) => a.seq - b.seq);
/** Lo entregado del préstamo: la suma de las entregas vigentes, o todo lo aprobado si se entregó completo. */
export const deliveredOf = (loan: Pick<LoanView, 'draws' | 'principal'>): string => {
  const live = liveDraws(loan);
  return live.length ? fromCents(live.reduce((t, d) => t + toCents(d.amount), 0n)) : loan.principal;
};
/** Último día para otra entrega: debe quedar al menos un mes completo (la entrega cae antes de la última cuota). */
export const lastDrawDate = (loan: Pick<LoanView, 'schedule'>): string | null => loan.schedule[loan.schedule.length - 2]?.due_date ?? null;
/** Monto con dos decimales escrito por la persona, o null si no es un monto válido. */
const amountOf = (s: string): string | null => {
  const v = parseDecimalInput(s);
  return v === null || !/^\d+(\.\d{1,2})?$/.test(v) ? null : fromCents(toCents(v));
};

type Action = 'draw' | 'reverse' | 'close' | null;

/** Tarjeta de las entregas de un préstamo entregado por partes, con sus acciones. */
export function LoanDeliveries({ loan, who, onChanged }: { loan: LoanView; who: string; onChanged: () => void }) {
  const { can, user } = useAuth();
  const [action, setAction] = useState<Action>(null);
  const accounts = useAccountNames();
  const draws = [...(loan.draws ?? [])].sort((a, b) => a.seq - b.seq);
  if (draws.length === 0) return null;
  const live = liveDraws(loan);
  const last = live[live.length - 1];
  const delivered = deliveredOf(loan);
  const pending = loan.delivery?.pending ?? '0.00';
  const closed = loan.draws_closed ?? null;
  const vigente = loan.status === 'DESEMBOLSADO';
  const deadline = lastDrawDate(loan);
  const tooLate = Boolean(deadline && deadline < (loan.summary?.as_of ?? todayIso()));
  const open = vigente && !closed && toCents(pending) > 0n;
  const canDraw = open && !tooLate && can('loans.disburse');
  const canReverse = vigente && user?.role === 'GERENTE' && Boolean(last && last.seq > 1);
  const canClose = open && can('loans.approve');
  return (
    <section className="card stack tight" aria-labelledby={`entregas-${loan.id}`}>
      <h2 id={`entregas-${loan.id}`} style={{ margin: 0 }}>Entregas del préstamo</h2>
      <div className="stats">
        <Stat label="Aprobado" value={formatMoney(loan.principal)} note={`${loan.installments} meses, plazo fijo desde la primera entrega`} />
        <Stat label="Entregado" value={formatMoney(delivered)} note="El interés se cobra solo sobre esto" tone="ok" />
        <Stat label={closed ? 'No se entregará' : 'Falta entregar'} value={formatMoney(closed ? fromCents(toCents(loan.principal) - toCents(delivered)) : pending)}
          tone={open ? 'warn' : undefined} note={closed ? closed.reason : open && deadline ? `Se puede entregar hasta el ${formatDate(deadline)}` : undefined} />
      </div>
      <Table<LoanDraw> caption="Entregas" rows={draws} rowKey={(d) => d.id} className="compact" columns={[
        { key: 'n', header: 'Entrega', render: (d) => (d.seq === 1 ? '1 (desembolso)' : d.seq) },
        { key: 'f', header: 'Fecha', render: (d) => formatDate(d.date) },
        { key: 'm', header: 'Monto', numeric: true, render: (d) => (d.reversal ? <s>{formatMoney(d.amount)}</s> : <strong>{formatMoney(d.amount)}</strong>) },
        { key: 'c', header: 'Salió de', render: (d) => accounts.get(d.account_id) ?? '—' },
        { key: 'i', header: 'Interés de los días', numeric: true, render: (d) => (d.seq === 1 ? '—' : formatMoney(d.interest ?? '0.00')) },
        { key: 'e', header: 'Estado', render: (d) => (d.reversal ? <span className="neg">Anulada: {d.reversal.reason}</span> : 'Vigente') }]} />
      <p className="muted small" style={{ margin: 0 }}>
        El mes de cada entrega paga el interés de lo entregado por los días desde la entrega hasta la fecha de la cuota; desde el mes siguiente, el mes completo.
        La cuota de los meses que faltan se recalcula con cada entrega y la fecha final no cambia.
      </p>
      {open && tooLate && <Alert tone="warn" title="Ya no se puede entregar más">Debe quedar al menos un mes completo de plazo. Si ya no se entregará lo que falta, regístrelo con «Ya no se entregará lo que falta».</Alert>}
      {(canDraw || canReverse || canClose) && (
        <div className="row no-print">
          {canDraw && <Button variant="primary" icon="cash" onClick={() => setAction('draw')}>Entregar otra parte</Button>}
          {canClose && <Button onClick={() => setAction('close')}>Ya no se entregará lo que falta</Button>}
          {canReverse && <Button variant="danger" onClick={() => setAction('reverse')}>Anular la última entrega</Button>}
        </div>
      )}
      {action === 'draw' && <DrawModal loan={loan} who={who} pending={pending} onClose={() => setAction(null)} onDone={() => { setAction(null); onChanged(); }} />}
      {action === 'reverse' && last && (
        <ReasonModal title="Anular la última entrega" tone="danger" confirm="Sí, anular la entrega" done="La entrega quedó anulada."
          sentence={`Va a anular la entrega ${last.seq} de ${formatMoney(last.amount)} del ${formatDate(last.date)}.`}
          extra="El dinero vuelve a la cuenta, el interés que causó deja de cobrarse y la cuota se recalcula sin ella. Solo se puede si no hay pagos desde ese día."
          send={(reason, k) => api.loanDrawReverse(loan.id, reason, k)} onClose={() => setAction(null)} onDone={() => { setAction(null); onChanged(); }} />
      )}
      {action === 'close' && (
        <ReasonModal title="Ya no se entregará lo que falta" confirm="Sí, dejar el préstamo por lo entregado" done="El préstamo quedó por lo entregado."
          sentence={`El préstamo de ${who} queda por ${formatMoney(delivered)}: los ${formatMoney(pending)} que faltaban ya no se entregarán.`}
          extra="Sale de los compromisos de la cooperativa y la garantía baja a la de lo entregado. No se puede deshacer."
          send={(reason, k) => api.loanDrawsClose(loan.id, reason, k)} onClose={() => setAction(null)} onDone={() => { setAction(null); onChanged(); }} />
      )}
    </section>
  );
}

function useAccountNames(): Map<string, string> {
  const q = useAsync(() => api.accounts(), []);
  return new Map((q.data ?? []).map((a) => [a.id, cleanName(a.name)]));
}

/** Cuentas desde las que esta persona puede entregar el dinero de este producto, con la caja primero. */
export function useDeliveryAccounts(productCode: ProductCode) {
  const accounts = useAsync(() => api.accounts(), []);
  const { accountsFor } = useProductScope();
  const list: TreasuryAccount[] = accountsFor((accounts.data ?? []).filter((a) => a.active), [productCode]);
  const [acc, setAcc] = useState('');
  useEffect(() => { if (!acc && list.length) setAcc((list.find((a) => a.kind === 'CAJA') ?? list[0])?.id ?? ''); }, [list, acc]);
  return { accounts, list, acc, setAcc, chosen: list.find((a) => a.id === acc) };
}

function DrawModal({ loan, who, pending, onClose, onDone }: { loan: LoanView; who: string; pending: string; onClose: () => void; onDone: () => void }) {
  const { accounts, list, acc, setAcc, chosen } = useDeliveryAccounts(loan.product_code);
  const [raw, setRaw] = useState('');
  const [tried, setTried] = useState(false);
  const s = useSubmit();
  const toast = useToast();
  const amount = amountOf(raw);
  const error = amount === null || toCents(amount) <= 0n ? 'Escriba el monto que entrega hoy.'
    : toCents(amount) > toCents(pending) ? `Solo falta entregar ${formatMoney(pending)}.`
    : chosen && toCents(chosen.balance) < toCents(amount) ? `${cleanName(chosen.name)} solo tiene ${formatMoney(chosen.balance)}.` : null;
  return (
    <Modal title="Entregar otra parte del préstamo" onClose={onClose} busy={s.pending} wide
      footer={<><Button onClick={onClose} disabled={s.pending}>Atrás</Button>
        <Button variant="primary" busy={s.pending} disabled={!acc} onClick={async () => {
          setTried(true);
          if (error || !amount) return;
          const r = await s.run((k) => api.loanDraw(loan.id, acc, amount, k));
          if (r) { toast.push('ok', 'La entrega quedó registrada.'); onDone(); }
        }}>Sí, entregar</Button></>}>
      <div className="stack">
        {accounts.error ? <ErrorBox error={accounts.error} onRetry={accounts.reload} /> : (
          <ChoiceGroup label="¿De qué cuenta sale el dinero?" value={acc} onChange={setAcc}
            options={list.map((a) => ({ value: a.id, label: cleanName(a.name), sub: `Tiene ${formatMoney(a.balance)}` }))} />
        )}
        <TextField label="¿Cuánto entrega hoy?" prefix="L" inputMode="decimal" value={raw} onChange={setRaw} required
          hint={`Falta entregar ${formatMoney(pending)}.`} error={tried || raw !== '' ? error ?? undefined : undefined} />
        <ConfirmSentence extra="Este mes paga el interés de lo entregado solo por los días que le quedan hasta la fecha de la cuota; desde el mes siguiente, el mes completo. La cuota de los meses que faltan se recalcula y la fecha final no cambia.">
          Va a entregar {amount && !error ? formatMoney(amount) : 'otra parte'} a {who}{chosen ? ` desde ${cleanName(chosen.name)}` : ''}.
        </ConfirmSentence>
        {s.error && <ErrorBox error={s.error} />}
      </div>
    </Modal>
  );
}

function ReasonModal({ title, sentence, extra, confirm, done, tone, send, onClose, onDone }: {
  title: string; sentence: string; extra: string; confirm: string; done: string; tone?: 'danger';
  send: (reason: string, key: string) => Promise<unknown>; onClose: () => void; onDone: () => void;
}) {
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const s = useSubmit();
  const toast = useToast();
  const short = reason.trim().length < 10;
  return (
    <Modal title={title} onClose={onClose} busy={s.pending}
      footer={<><Button onClick={onClose} disabled={s.pending}>Atrás</Button>
        <Button variant={tone ?? 'primary'} busy={s.pending} onClick={async () => {
          setTried(true);
          if (short) return;
          const r = await s.run((k) => send(reason.trim(), k));
          if (r) { toast.push('ok', done); onDone(); }
        }}>{confirm}</Button></>}>
      <div className="stack">
        <ConfirmSentence tone={tone} extra={extra}>{sentence}</ConfirmSentence>
        <TextAreaField label="¿Por qué?" required value={reason} onChange={setReason} error={tried && short ? 'Escriba el motivo (al menos 10 letras).' : undefined} />
        {s.error && <ErrorBox error={s.error} />}
      </div>
    </Modal>
  );
}
