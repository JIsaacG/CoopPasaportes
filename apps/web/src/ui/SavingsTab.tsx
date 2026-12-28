import { useState } from 'react';
import { MOVEMENT_PRODUCT, type TreasuryAccount } from '@coopasaportes/contracts';
import { coopApi, type SavingsView } from '../api/coop';
import { api } from '../api/endpoints';
import { useAuth } from '../auth';
import { useAsync } from '../lib/useAsync';
import { useSubmit } from '../lib/useSubmit';
import { useProductScope } from '../lib/scope';
import { cleanName } from '../lib/productText';
import { formatDate, formatMoney, label, parseDecimalInput, todayIso } from '../lib/format';
import { href } from '../lib/router';
import { Alert, Async, Button, Empty, ErrorBox, LinkButton, Stat } from './basic';
import { ChoiceGroup } from './ChoiceGroup';
import { CsvButton, Diff } from './Compare';
import { ConfirmSentence } from './ConfirmSentence';
import { Disclosure } from './Disclosure';
import { TextField } from './Field';
import { Modal } from './Modal';
import { Table } from './Table';
import { useToast } from './Toast';
import { ChipFilter, ListTools } from './ListFilters';
import { ProofByReceipt } from './ReceiptProof';
import { proofIsPending } from '@coopasaportes/contracts';
import { SelectField } from './Field';

const MOVES = [['todos', 'Todos'], ['APORTE', 'Depósitos'], ['RETIRO', 'Retiros'], ['DIVIDENDO', 'Capitalizaciones']] as const;
type Move = (typeof MOVES)[number][0];

/** «Registro de cuenta» del socio: aportes, retiros, dividendos capitalizados y aportaciones. */
export function SavingsTab({ memberId, retired, onChanged }: { memberId: string; retired: boolean; onChanged: () => void }) {
  const { can } = useAuth();
  const q = useAsync(() => coopApi.savings(memberId), [memberId]);
  // Recibos con el comprobante pendiente de subsanar: su fila va subrayada en rojo.
  const recs = useAsync(() => api.receiptsOf(memberId).catch(() => []), [memberId]);
  const pendingIds = new Set((recs.data ?? []).filter(proofIsPending).map((r) => r.id));
  const isPending = (r: { receipt_id?: string | undefined }) => Boolean(r.receipt_id && pendingIds.has(r.receipt_id));
  const pendingRow = (r: { receipt_id?: string | undefined }) => (isPending(r) ? 'pending-proof' : undefined);
  const proofCell = (r: { receipt_id?: string | undefined }) => (
    <ProofByReceipt receiptId={r.receipt_id} pending={isPending(r)} onChanged={() => { recs.reload(); onChanged(); }} />
  );
  const [modal, setModal] = useState<'withdraw' | 'liquidate' | null>(null);
  const [move, setMove] = useState<Move>('todos');
  const [year, setYear] = useState('');
  return (
    <Async state={q}>
      {(s: SavingsView) => {
        const regular = s.rows.filter((r) => r.kind !== && r.kind !== );
        const years = [...new Set(regular.map((r) => r.date.slice(0, 4)))].sort().reverse();
        const inYear = regular.filter((r) => !year || r.date.startsWith(year));
        const shown = inYear.filter((r) => move === 'todos' || r.kind === move);
        const nav = s.rows.filter((r) => r.kind === || r.kind === );
        const puro = (Number(s.balances.aportes) - Number(s.balances.retiros)).toFixed(2);
        return (
          <div className="stack">
            <div className="stats">
              <Stat label="Saldo de su cuenta" value={formatMoney(s.balances.regular)} note="Aportes + dividendos − retiros" tone="ok" />
              <Stat label="Aportes puros" value={formatMoney(puro)} note={`Aportó ${formatMoney(s.balances.aportes)}; retiró ${formatMoney(s.balances.retiros)}`} />
              <Stat label="Dividendos capitalizados" value={formatMoney(s.balances.dividendos)} note="Desde que es socio" />
              <Stat label="aportaciones" value={formatMoney(s.balances.aportaciones)} note="Aparte de sus aportes" />
            </div>
            {s.open_period && (
              <Alert tone="info" title={`Dividendo que lleva ganado en el período abierto: ${formatMoney(s.open_period.estimate)}`}>
                Desde el último cierre ({formatDate(s.open_period.start)}) hasta hoy, a {Number(s.open_period.monthly_rate) * 100} % mensual por día. {s.open_period.note}
              </Alert>
            )}
            {(can('receipts.write') || can('treasury.write')) && !retired && (
              <div className="row">
                {can('receipts.write') && <LinkButton href={href(`/contributions/new?member=${memberId}`)} variant="primary" icon="coins">Registrar una aportación</LinkButton>}
                {can('treasury.write') && <>
                <Button icon="cash" onClick={() => setModal('withdraw')}>Registrar un retiro parcial</Button>
                <Button variant="danger" icon="logout" onClick={() => setModal('liquidate')}>Liquidar al socio (retiro definitivo)</Button>
                </>}
              </div>
            )}
            <section className="stack tight">
              <div className="row between"><h2 style={{ margin: 0 }}>Registro de cuenta</h2>
                <CsvButton name={`registro-cuenta-${s.member_code}`} rows={regular.map((r) => ({ fecha: r.date, depositos: r.kind === 'APORTE' ? r.amount : '', retiros: r.kind === 'RETIRO' ? r.amount : '', capitalizacion: r.kind === 'DIVIDENDO' ? r.amount : '', saldo: r.balance, observaciones: r.note }))} /></div>
              {regular.length > 0 && (
                <ListTools>
                  <ChipFilter label="Tipo de movimiento" value={move} onChange={setMove} options={MOVES} count={(id) => inYear.filter((r) => id === 'todos' || r.kind === id).length} />
                  {years.length > 1 && <SelectField label="Año" value={year} onChange={setYear} placeholder="Todos los años" options={years.map((y) => ({ value: y, label: y }))} />}
                </ListTools>
              )}
              {regular.length === 0 ? <Empty title="Todavía no tiene movimientos" /> : (
                <Table caption="Registro de cuenta" rows={shown} rowClassName={pendingRow} emptyTitle="Ningún movimiento coincide" rowKey={(r) => r.id} stackOnMobile={false}
                  columns={[
                    { key: 'f', header: 'Fecha', render: (r) => <span style={{ whiteSpace: 'nowrap' }}>{formatDate(r.date)}</span> },
                    { key: 'd', header: 'Depósitos', numeric: true, render: (r) => (r.kind === 'APORTE' ? formatMoney(r.amount) : '') },
                    { key: 'r', header: 'Retiros', numeric: true, render: (r) => (r.kind === 'RETIRO' ? formatMoney(r.amount) : '') },
                    { key: 'c', header: 'Capitalización de beneficios', numeric: true, render: (r) => (r.kind === 'DIVIDENDO' ? formatMoney(r.amount) : '') },
                    { key: 's', header: 'Saldo', numeric: true, render: (r) => <strong>{formatMoney(r.balance)}</strong> },
                    { key: 'o', header: 'Observaciones', render: (r) => <span className="small">{r.note || label(r.kind)}{r.source === 'IMPORTADO' ? '' : ' · sistema'}</span> },
                    { key: 'p', header: 'Comprobante', render: proofCell }]} />
              )}
            </section>
            {s.closings.length > 0 && (
              <section className="stack tight">
                <h2 style={{ margin: 0 }}>Dividendos por período</h2>
                {[...s.closings].reverse().map((c) => (
                  <Disclosure key={c.closing_id} title={<span>{c.label}: <strong>{formatMoney(c.adjusted)}</strong>{c.official != null && Number(c.theoretical) > 0 && <> · directiva {formatMoney(c.official)} <Diff system={c.adjusted} official={c.official} /></>}</span>}>
                    {c.detail.length === 0 ? <p>Repartido con el método anterior; cifra oficial {formatMoney(c.official)}.</p> : (
                      <>
                        <Table caption={`Cálculo ${c.label}`} rows={c.detail} rowKey={(d, i) => `${d.date}-${i}`} stackOnMobile={false}
                          columns={[
                            { key: 'f', header: 'Desde', render: (d) => formatDate(d.date) },
                            { key: 'l', header: 'Concepto', render: (d) => d.label },
                            { key: 'm', header: 'Monto', numeric: true, render: (d) => formatMoney(d.amount) },
                            { key: 'd', header: 'Días', numeric: true, render: (d) => d.days },
                            { key: 'i', header: 'Interés', numeric: true, render: (d) => formatMoney(d.interest), footer: <strong>{formatMoney(c.theoretical)}</strong> }]} />
                        <p className="small" style={{ margin: 0 }}>Teórico {formatMoney(c.theoretical)} × factor de ajuste {Number(c.factor).toFixed(4)} = <strong>{formatMoney(c.adjusted)}</strong>.</p>
                      </>
                    )}
                  </Disclosure>
                ))}
              </section>
            )}
            {nav.length > 0 && (
              <section className="stack tight">
                <h2 style={{ margin: 0 }}>aportaciones</h2>
                <Table caption="aportaciones" rows={nav} rowClassName={pendingRow} rowKey={(r) => r.id} stackOnMobile={false}
                  columns={[
                    { key: 'f', header: 'Fecha', render: (r) => formatDate(r.date) },
                    { key: 'k', header: 'Movimiento', render: (r) => label(r.kind === ? 'aportaciones_AHORRO' : r.kind) },
                    { key: 'm', header: 'Monto', numeric: true, render: (r) => formatMoney(r.amount) },
                    { key: 's', header: 'Saldo', numeric: true, render: (r) => <strong>{formatMoney(r.aportaciones_balance)}</strong> },
                    { key: 'p', header: 'Comprobante', render: proofCell }]} />
              </section>
            )}
            {modal === 'withdraw' && <WithdrawModal s={s} onClose={() => setModal(null)} onDone={() => { setModal(null); q.reload(); onChanged(); }} />}
            {modal === 'liquidate' && <LiquidateModal s={s} onClose={() => setModal(null)} onDone={() => { setModal(null); q.reload(); onChanged(); }} />}
          </div>
        );
      }}
    </Async>
  );
}

function useAccounts() {
  const a = useAsync(() => api.accounts(), []);
  const list: TreasuryAccount[] = (a.data ?? []).filter((x) => x.active);
  return { a, list };
}

function WithdrawModal({ s, onClose, onDone }: { s: SavingsView; onClose: () => void; onDone: () => void }) {
  const { list: all } = useAccounts();
  const { inScope, accountsFor } = useProductScope();
  // Una cuenta por producto retira solo de su producto y desde la cuenta de ese producto.
  const kinds = ([
    { value: 'RETIRO', product: MOVEMENT_PRODUCT.CONTRIBUTION, label: 'De sus aportaciones', sub: `Disponible ${formatMoney(s.balances.regular)}` },
    { value: product: MOVEMENT_PRODUCT.aportaciones, label: 'Del aportaciones', sub: `Disponible ${formatMoney(s.balances.aportaciones)}` }] as const).filter((k) => inScope(k.product));
  const [picked, setKind] = useState<'RETIRO' | >(kinds[0]?.value ?? 'RETIRO');
  const kind = kinds.some((k) => k.value === picked) ? picked : kinds[0]?.value ?? picked;
  const list = accountsFor(all, [kind === 'RETIRO' ? MOVEMENT_PRODUCT.CONTRIBUTION : MOVEMENT_PRODUCT.aportaciones]);
  const [amount, setAmount] = useState('');
  const [acc, setAcc] = useState('');
  const [reason, setReason] = useState('');
  const sub = useSubmit();
  const toast = useToast();
  const value = parseDecimalInput(amount);
  const account = list.some((a) => a.id === acc) ? acc : list[0]?.id || '';
  return (
    <Modal title="Retiro parcial" onClose={onClose} busy={sub.pending}
      footer={<><Button onClick={onClose} disabled={sub.pending}>Atrás</Button>
        <Button variant="primary" busy={sub.pending} disabled={!value || reason.trim().length < 3 || !account} onClick={async () => {
          const r = await sub.run((k) => coopApi.savingsWithdraw(s.member_id, { kind, amount: value as string, date: todayIso(), account_id: account, reason: reason.trim() }, k));
          if (r) { toast.push('ok', 'El retiro quedó registrado.'); onDone(); }
        }}>Registrar el retiro</Button></>}>
      <div className="stack">
        <ChoiceGroup label="¿De dónde retira?" value={kind} onChange={(v) => setKind(v as 'RETIRO' | )}
          options={kinds.map(({ value, label, sub }) => ({ value, label, sub }))} />
        <TextField label="Monto" prefix="L" inputMode="decimal" value={amount} onChange={setAmount} required />
        <ChoiceGroup label="¿De qué cuenta sale el dinero?" value={account} onChange={setAcc} options={list.map((a) => ({ value: a.id, label: cleanName(a.name), sub: `Tiene ${formatMoney(a.balance)}` }))} />
        <TextField label="Motivo o acta que lo autoriza" value={reason} onChange={setReason} required hint="Por ejemplo: «Autorizado por la asamblea, acta No. 5»." />
        {sub.error && <ErrorBox error={sub.error} />}
      </div>
    </Modal>
  );
}

function LiquidateModal({ s, onClose, onDone }: { s: SavingsView; onClose: () => void; onDone: () => void }) {
  const { list } = useAccounts();
  const [acc, setAcc] = useState('');
  const [reason, setReason] = useState('');
  const sub = useSubmit();
  const toast = useToast();
  const account = acc || list[0]?.id || '';
  const est = s.open_period?.estimate ?? '0.00';
  return (
    <Modal title={`Liquidar a ${s.member_name}`} onClose={onClose} busy={sub.pending} wide
      footer={<><Button onClick={onClose} disabled={sub.pending}>Atrás</Button>
        <Button variant="danger" busy={sub.pending} disabled={reason.trim().length < 3 || !account} onClick={async () => {
          const r = await sub.run((k) => coopApi.liquidate(s.member_id, { date: todayIso(), account_id: account, reason: reason.trim() }, k));
          if (r) { toast.push('ok', `Liquidación registrada: se pagan ${formatMoney(r.total)} (incluye ${formatMoney(r.interest)} de interés del período).`); onDone(); }
        }}>Sí, liquidar</Button></>}>
      <div className="stack">
        <ConfirmSentence tone="danger" extra="Como en la carta de liquidación: se paga el ahorro más el interés del período en curso a la tasa diaria, sin ajuste. El socio queda retirado.">
          Se pagarán aproximadamente {formatMoney((Number(s.balances.regular) + Number(est)).toFixed(2))} ({formatMoney(s.balances.regular)} de su cuenta + {formatMoney(est)} de interés){Number(s.balances.aportaciones) > 0 ? ` y ${formatMoney(s.balances.aportaciones)} de aportaciones` : ''}.
        </ConfirmSentence>
        <ChoiceGroup label="¿De qué cuenta sale el dinero?" value={account} onChange={setAcc} options={list.map((a) => ({ value: a.id, label: cleanName(a.name), sub: `Tiene ${formatMoney(a.balance)}` }))} />
        <TextField label="Motivo" value={reason} onChange={setReason} required hint="Por ejemplo: «Retiro voluntario, carta del 9 de diciembre»." />
        {sub.error && <ErrorBox error={sub.error} />}
      </div>
    </Modal>
  );
}
