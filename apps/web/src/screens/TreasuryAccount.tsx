import { useState } from 'react';
import type { AccountMovement } from '@coopasaportes/contracts';
import { api } from '../api/endpoints';
import { useAsync } from '../lib/useAsync';
import { formatDate, formatDateTime, label } from '../lib/format';
import { useAuth } from '../auth';
import { href } from '../lib/router';
import { Async, BackLink, Badge, Button, Kpi, Money, PageHead } from '../ui/basic';
import { Table } from '../ui/Table';
import { ChipFilter, DateRange, FilterSummary, ListTools, SearchBox } from '../ui/ListFilters';
import { ProofByReceipt } from '../ui/ReceiptProof';
import { inDateRange, matchesText } from '../lib/search';

const KINDS = [['todos', 'Todos'], ['recibos', 'Con recibo'], ['entradas', 'Entradas'], ['salidas', 'Salidas']] as const;
type Kind = (typeof KINDS)[number][0];
const isKind = (k: Kind, m: AccountMovement): boolean =>
  k === 'recibos' ? Boolean(m.receipt) : k === 'entradas' ? Number(m.amount_in) > 0 : k === 'salidas' ? Number(m.amount_out) > 0 : true;
const sum = (rows: AccountMovement[], f: (m: AccountMovement) => string): string => (rows.reduce((t, m) => t + Math.round(Number(f(m)) * 100), 0) / 100).toFixed(2);

/** Movimientos de una cuenta de caja o banco por fecha, con el recibo, el afiliado (socio o no socio), quién subió el comprobante y el comprobante. */
export function TreasuryAccountDetail({ id }: { id: string }) {
  const { can } = useAuth();
  const q = useAsync(() => api.accountMovements(id), [id]);
  const [text, setText] = useState('');
  const [kind, setKind] = useState<Kind>('todos');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [oldest, setOldest] = useState(false);
  const title = q.data ? `${q.data.account.code} · ${q.data.account.name}` : 'Cuenta';
  return (
    <>
      <BackLink href={href('/treasury')}>Caja y bancos</BackLink>
      <PageHead title={title} subtitle="Movimientos de la cuenta por fecha: cada cobro con su recibo, el afiliado y quién subió el comprobante." />
      <Async state={q}>{({ account, movements }) => {
        const base = movements.filter((m) => inDateRange(m.date, from, to) && matchesText(text, m.description, m.receipt?.folio, m.receipt?.external_ref,
          m.member?.code, m.member?.name, m.proof_uploaded?.name, m.registered_by));
        const rows = base.filter((m) => isKind(kind, m));
        const shown = oldest ? [...rows].reverse() : rows;
        return (
          <div className="stack">
            <div className="grid cols-3">
              <Kpi label={`${label(account.kind)} · saldo actual`} value={<Money value={account.balance} />} note={account.active ? 'Cuenta activa' : 'Cuenta inactiva'} tone="primary" />
              <Kpi label="Entró" value={<Money value={sum(rows, (m) => m.amount_in)} />} note={`${rows.filter((m) => Number(m.amount_in) > 0).length} movimientos mostrados`} />
              <Kpi label="Salió" value={<Money value={sum(rows, (m) => m.amount_out)} />} note={`${rows.filter((m) => Number(m.amount_out) > 0).length} movimientos mostrados`} />
            </div>
            <ListTools>
              <SearchBox label="Buscar en los movimientos" value={text} onChange={setText} placeholder="Recibo, socio, código o quién lo subió" />
              <DateRange from={from} to={to} onFrom={setFrom} onTo={setTo} />
            </ListTools>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <ChipFilter label="Tipo de movimiento" value={kind} onChange={setKind} options={KINDS} count={(k) => base.filter((m) => isKind(k, m)).length} />
              <Button size="sm" icon="swap" onClick={() => setOldest((v) => !v)} aria-label={oldest ? 'Ordenar de la más reciente a la más antigua' : 'Ordenar de la más antigua a la más reciente'}>
                {oldest ? 'Más antiguos primero' : 'Más recientes primero'}
              </Button>
            </div>
            <FilterSummary shown={rows.length} total={movements.length} active={Boolean(text.trim() || from || to || kind !== 'todos')}
              onClear={() => { setText(''); setFrom(''); setTo(''); setKind('todos'); }} />
            <Table<AccountMovement> caption={`Movimientos de la cuenta ${account.code}`} rows={shown} rowKey={(m) => m.entry_id}
              rowClassName={(m) => (m.receipt?.proof_pending ? 'pending-proof' : undefined)}
              emptyTitle={movements.length ? 'Ningún movimiento coincide' : 'Esta cuenta aún no tiene movimientos'}
              emptyHint={movements.length ? 'Cambie la búsqueda, el tipo o las fechas.' : 'Aparecen al registrar un cobro, entregar un préstamo o trasladar dinero.'}
              columns={[
                { key: 'd', header: 'Fecha', render: (m) => <span style={{ whiteSpace: 'nowrap' }}>{formatDate(m.date)}</span> },
                { key: 'x', header: 'Movimiento', render: (m) => <Movement m={m} /> },
                { key: 's', header: 'Socio o no socio', render: (m) => <Who m={m} link={can('members.read')} /> },
                { key: 'u', header: 'Subió el comprobante', render: (m) => <Uploader m={m} /> },
                { key: 'i', header: 'Entra', numeric: true, render: (m) => (Number(m.amount_in) > 0 ? <Money value={m.amount_in} strong /> : <span className="muted">—</span>) },
                { key: 'o', header: 'Sale', numeric: true, render: (m) => (Number(m.amount_out) > 0 ? <Money value={m.amount_out} strong /> : <span className="muted">—</span>) },
                { key: 'r', header: 'Recibo', render: (m) => <ProofByReceipt receiptId={m.receipt?.id} pending={m.receipt?.proof_pending ?? false} onChanged={q.reload} /> }]} />
          </div>
        );
      }}</Async>
    </>
  );
}

function Movement({ m }: { m: AccountMovement }) {
  if (!m.receipt) return <span>{m.description}</span>;
  const r = m.receipt;
  return (
    <span className="stack tight">
      <span><strong>{m.source === 'REVERSO_RECIBO' ? `Reverso del recibo ${r.folio}` : `Recibo ${r.folio}`}</strong>{' '}
        {m.source === 'RECIBO' && r.reversed && <Badge tone="danger">Anulado</Badge>}
        {m.source === 'REVERSO_RECIBO' && <Badge tone="warn">Reverso</Badge>}
      </span>
      <span className="muted small">{label(r.method)}{r.external_ref ? ` · Ref. ${r.external_ref}` : ''}</span>
    </span>
  );
}

function Who({ m, link }: { m: AccountMovement; link: boolean }) {
  if (!m.member) return <span className="muted">—</span>;
  const who = m.member.name ? `${m.member.code} · ${m.member.name}` : m.member.code;
  return (
    <span className="stack tight">
      {link ? <a href={href(`/members/${m.member.id}`)}>{who}</a> : <span>{who}</span>}
      <span><Badge tone={m.member.kind === 'CLIENTE' ? 'neutral' : 'info'}>{m.member.kind === 'CLIENTE' ? 'No socio' : 'Socio'}</Badge></span>
    </span>
  );
}

function Uploader({ m }: { m: AccountMovement }) {
  if (!m.receipt) return <span className="muted">—</span>;
  const p = m.proof_uploaded;
  return (
    <span className="stack tight">
      {p ? <span>{p.by_member ? <><strong>{m.member?.kind === 'CLIENTE' ? 'El no socio' : 'El socio'}</strong>, desde su portal</> : p.name}</span>
        : m.receipt.proof_pending ? <Badge tone="danger">Sin comprobante</Badge> : <span className="muted">Sin comprobante</span>}
      {p && <span className="muted small">{formatDateTime(p.at)}</span>}
      {m.registered_by && (!p || p.by_member || p.name !== m.registered_by) && <span className="muted small">Registró: {m.registered_by}</span>}
    </span>
  );
}
