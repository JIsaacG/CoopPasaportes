import { useState } from 'react';
import type { JournalEntry, TreasuryAccount } from '@coopasaportes/contracts';
import { api } from '../api/endpoints';
import { useAsync } from '../lib/useAsync';
import { useSubmit } from '../lib/useSubmit';
import { formatDate, formatMoney, label, parseDecimalInput } from '../lib/format';
import { useAuth } from '../auth';
import { href, navigate } from '../lib/router';
import { Alert, Async, BackLink, Button, ErrorBox, Kpi, LinkButton, Money, PageHead } from '../ui/basic';
import { Tabs } from '../ui/Tabs';
import { Table } from '../ui/Table';
import { Modal } from '../ui/Modal';
import { Check, SelectField, TextField } from '../ui/Field';
import { useToast } from '../ui/Toast';
import { ChipFilter, DateRange, FilterSummary, ListTools, SearchBox } from '../ui/ListFilters';
import { inDateRange, matchesText } from '../lib/search';

const ACCOUNT_STATES = [['todas', 'Todas'], ['activas', 'Activas'], ['inactivas', 'Inactivas']] as const;
type AccountState = (typeof ACCOUNT_STATES)[number][0];
const isState = (s: AccountState, a: TreasuryAccount) => (s === 'activas' ? a.active : s === 'inactivas' ? !a.active : true);

export function Treasury() {
  const { can } = useAuth();
  const [tab, setTab] = useState('cuentas');
  const accounts = useAsync(() => api.accounts(), []);
  const journal = useAsync(() => api.journal(), []);
  const [creating, setCreating] = useState(false);
  const [merging, setMerging] = useState(false);
  const [moving, setMoving] = useState(false);
  const refresh = () => { accounts.reload(); journal.reload(); };
  const [aq, setAq] = useState('');
  const [aState, setAState] = useState<AccountState>('activas');
  const [jq, setJq] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  return (
    <>
      <BackLink href={href('/more')}>Más opciones</BackLink>
      <PageHead title="Caja y bancos" subtitle="Sus cuentas, cuánto dinero tienen y sus movimientos contables."
        actions={can('treasury.write') ? <>
          <Button icon="list" onClick={() => setMerging(true)}>Unificar cuentas</Button>
          <Button icon="swap" onClick={() => setMoving(true)}>Trasladar dinero</Button>
          <Button variant="primary" size="lg" icon="plus" onClick={() => setCreating(true)}>Agregar una cuenta</Button>
        </> : undefined} />
      <Tabs active={tab} onChange={setTab} tabs={[{ id: 'cuentas', label: 'Cuentas' }, { id: 'asientos', label: 'Movimientos contables' }]}>
        {tab === 'cuentas' ? (
          <Async state={accounts}>{(rows) => (
            <div className="stack">
              <div className="grid cols-3">{rows.filter((a) => a.active).map((a) => (
                <a key={a.id} href={href(`/treasury/${a.id}`)} className="kpi-link" aria-label={`Ver los movimientos y recibos de ${a.name}`}>
                  <Kpi label={`${label(a.kind)} · ${a.code}`} value={<Money value={a.balance} />} note={<>{a.name} · <span className="link-like">Ver movimientos</span></>} tone="primary" />
                </a>
              ))}</div>
              <ListTools>
                <SearchBox label="Buscar una cuenta" value={aq} onChange={setAq} placeholder="Código o nombre" />
                <ChipFilter label="Estado de la cuenta" value={aState} onChange={setAState} options={ACCOUNT_STATES}
                  count={(id) => rows.filter((a) => isState(id, a) && matchesText(aq, a.code, a.name, label(a.kind))).length} />
              </ListTools>
              <Table<TreasuryAccount> caption="Cuentas" rows={rows.filter((a) => isState(aState, a) && matchesText(aq, a.code, a.name, label(a.kind)))} rowKey={(a) => a.id} onRowClick={(a) => navigate(`/treasury/${a.id}`)} emptyTitle={rows.length ? 'Ninguna cuenta coincide' : 'No hay cuentas'} columns={[
                { key: 'c', header: 'Código', render: (a) => <span className="mono">{a.code}</span> }, { key: 'n', header: 'Nombre', render: (a) => a.name },
                { key: 'k', header: 'Tipo', render: (a) => label(a.kind) }, { key: 'o', header: 'Saldo inicial', numeric: true, render: (a) => <Money value={a.opening_balance} /> },
                { key: 'b', header: 'Saldo actual', numeric: true, render: (a) => <Money value={a.balance} strong /> }, { key: 'a', header: 'Estado', render: (a) => (a.active ? 'Activa' : 'Inactiva') },
                { key: 'm', header: '', render: (a) => <LinkButton size="sm" href={href(`/treasury/${a.id}`)}>Ver movimientos</LinkButton> }]} />
            </div>
          )}</Async>
        ) : (
          <Async state={journal}>{(all) => {
            const rows = all.filter((j) => inDateRange(j.date, from, to) && matchesText(jq, j.description, ...j.lines.map((l) => l.account)));
            return (
            <div className="stack">
            <ListTools>
              <SearchBox label="Buscar en los movimientos" value={jq} onChange={setJq} placeholder="Por ejemplo: desembolso, recibo o código de cuenta" />
              <DateRange from={from} to={to} onFrom={setFrom} onTo={setTo} />
            </ListTools>
            <FilterSummary shown={rows.length} total={all.length} active={Boolean(jq.trim() || from || to)} onClear={() => { setJq(''); setFrom(''); setTo(''); }} />
            <Table<JournalEntry> caption="Movimientos contables" rows={rows} rowKey={(j) => j.id} emptyTitle={all.length ? 'Ningún movimiento coincide' : 'Aún no hay movimientos contables'} emptyHint={all.length ? 'Cambie la búsqueda o las fechas.' : 'Aparecen al entregar un préstamo o registrar un pago.'} columns={[
              { key: 'd', header: 'Fecha', render: (j) => formatDate(j.date) }, { key: 'x', header: 'Qué pasó', render: (j) => j.description },
              { key: 'l', header: 'Cuentas afectadas', render: (j) => (
                <ul style={{ margin: 0, paddingLeft: '1rem' }}>{j.lines.map((l, i) => <li key={i}><span className="mono">{l.account}</span> {Number(l.debit) > 0 ? `Debe ${formatMoney(l.debit)}` : `Haber ${formatMoney(l.credit)}`}</li>)}</ul>
              ) }]} />
            </div>
            );
          }}</Async>
        )}
      </Tabs>
      {creating && <AccountModal onClose={() => setCreating(false)} onDone={() => { setCreating(false); accounts.reload(); }} />}
      {merging && <MergeModal accounts={(accounts.data ?? []).filter((a) => a.active)} onClose={() => setMerging(false)} onDone={() => { setMerging(false); refresh(); }} />}
      {moving && <TransferModal accounts={(accounts.data ?? []).filter((a) => a.active)} onClose={() => setMoving(false)} onDone={() => { setMoving(false); refresh(); }} />}
    </>
  );
}

function MergeModal({ accounts, onClose, onDone }: { accounts: TreasuryAccount[]; onClose: () => void; onDone: () => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [code, setCode] = useState('GENERAL');
  const [name, setName] = useState('General');
  const [kind, setKind] = useState<'CAJA' | 'BANCO'>('BANCO');
  const s = useSubmit();
  const toast = useToast();
  const chosen = accounts.filter((a) => picked.includes(a.id));
  const total = chosen.reduce((t, a) => t + Math.round(Number(a.balance) * 100), 0) / 100;
  return (
    <Modal title="Unificar cuentas" onClose={onClose} busy={s.pending}
      footer={<><Button onClick={onClose} disabled={s.pending}>Atrás</Button>
        <Button variant="primary" busy={s.pending} disabled={chosen.length < 2 || !code.trim() || !name.trim()} onClick={async () => { const r = await s.run((k) => api.accountMerge({ source_ids: picked, code: code.trim().toUpperCase(), name: name.trim(), kind }, k)); if (r) { toast.push('ok', `Cuentas unificadas en ${r.code}.`); onDone(); } }}>Unificar {chosen.length || ''} cuentas</Button></>}>
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>El saldo de las cuentas elegidas pasa a una cuenta nueva con un solo movimiento contable. Las cuentas elegidas quedan inactivas en L 0.00 y conservan su historial.</p>
        <fieldset className="stack tight">
          <legend>Cuentas a unificar</legend>
          {accounts.map((a) => (
            <Check key={a.id} checked={picked.includes(a.id)} onChange={(v) => setPicked((p) => (v ? [...p, a.id] : p.filter((x) => x !== a.id)))}>
              <span className="mono">{a.code}</span> — {a.name} · <Money value={a.balance} />
            </Check>
          ))}
        </fieldset>
        <TextField label="Código de la cuenta nueva" required value={code} onChange={setCode} error={s.error?.fields?.code} />
        <TextField label="Nombre de la cuenta nueva" required value={name} onChange={setName} error={s.error?.fields?.name} />
        <SelectField label="Tipo" value={kind} onChange={(v) => setKind(v as 'CAJA' | 'BANCO')} options={[{ value: 'BANCO', label: 'Banco' }, { value: 'CAJA', label: 'Caja' }]} />
        <p style={{ margin: 0 }}>Saldo de la cuenta nueva: <Money value={total.toFixed(2)} strong /></p>
        {s.error && !s.error.fields && <ErrorBox error={s.error} />}
      </div>
    </Modal>
  );
}

function TransferModal({ accounts, onClose, onDone }: { accounts: TreasuryAccount[]; onClose: () => void; onDone: () => void }) {
  const [fromId, setFromId] = useState(accounts[0]?.id ?? '');
  const [toId, setToId] = useState(accounts.find((a) => /NAVIDE/i.test(a.code))?.id ?? accounts[1]?.id ?? '');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const dash = useAsync(() => api.dashboard().catch(() => null), []);
  const s = useSubmit();
  const toast = useToast();
  const amt = parseDecimalInput(amount);
  const from = accounts.find((a) => a.id === fromId);
  const to = accounts.find((a) => a.id === toId);
  // Al pasar a la cuenta navideña se sugiere lo que los socios tienen hoy en aportaciones.
  const aportaciones = to && /NAVIDE/i.test(`${to.code} ${to.name}`) ? dash.data?.savings.aportaciones : undefined;
  const options = accounts.map((a) => ({ value: a.id, label: `${a.code} — ${a.name} (${formatMoney(a.balance)})` }));
  return (
    <Modal title="Trasladar dinero entre cuentas" onClose={onClose} busy={s.pending}
      footer={<><Button onClick={onClose} disabled={s.pending}>Atrás</Button>
        <Button variant="primary" busy={s.pending} disabled={!from || !to || fromId === toId || !amt || Number(amt) <= 0 || reason.trim().length < 3} onClick={async () => { const r = await s.run((k) => api.accountTransfer({ from_id: fromId, to_id: toId, amount: amt as string, reason: reason.trim() }, k)); if (r) { toast.push('ok', `Se trasladaron ${formatMoney(amt as string)} a ${r.to.code}.`); onDone(); } }}>Trasladar</Button></>}>
      <div className="stack">
        <SelectField label="Sale de" value={fromId} onChange={setFromId} options={options} />
        <SelectField label="Entra a" value={toId} onChange={setToId} options={options} error={fromId === toId ? 'Elija otra cuenta' : s.error?.fields?.to_id} />
        <TextField label="Importe" prefix="L" inputMode="decimal" required value={amount} onChange={setAmount} error={amount && !amt ? 'Importe inválido' : s.error?.fields?.amount} />
        {aportaciones && Number(aportaciones) > 0 && (
          <Alert tone="info" title={`aportaciones de los socios hoy: ${formatMoney(aportaciones)}`}>
            <Button size="sm" onClick={() => { setAmount(aportaciones); if (!reason.trim()) setReason('Separar el aportaciones en su propia cuenta'); }}>Usar ese importe</Button>
          </Alert>
        )}
        <TextField label="Motivo" required value={reason} onChange={setReason} error={s.error?.fields?.reason} />
        {s.error && !s.error.fields && <ErrorBox error={s.error} />}
      </div>
    </Modal>
  );
}

function AccountModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'CAJA' | 'BANCO'>('BANCO');
  const [open, setOpen] = useState('0.00');
  const s = useSubmit();
  const toast = useToast();
  const amt = parseDecimalInput(open);
  return (
    <Modal title="Agregar una cuenta" onClose={onClose} busy={s.pending}
      footer={<><Button onClick={onClose} disabled={s.pending}>Atrás</Button>
        <Button variant="primary" busy={s.pending} disabled={!code.trim() || !name.trim() || !amt} onClick={async () => { const r = await s.run((k) => api.accountCreate({ code: code.trim().toUpperCase(), name: name.trim(), kind, opening_balance: amt as string }, k)); if (r) { toast.push('ok', 'Cuenta creada.'); onDone(); } }}>Guardar la cuenta</Button></>}>
      <div className="stack">
        <TextField label="Código" required value={code} onChange={setCode} error={s.error?.fields?.code} />
        <TextField label="Nombre" required value={name} onChange={setName} error={s.error?.fields?.name} />
        <SelectField label="Tipo" value={kind} onChange={(v) => setKind(v as 'CAJA' | 'BANCO')} options={[{ value: 'BANCO', label: 'Banco' }, { value: 'CAJA', label: 'Caja' }]} />
        <TextField label="Saldo inicial" prefix="L" inputMode="decimal" value={open} onChange={setOpen} error={!amt ? 'Importe inválido' : s.error?.fields?.opening_balance} />
        {s.error && !s.error.fields && <ErrorBox error={s.error} />}
      </div>
    </Modal>
  );
}
