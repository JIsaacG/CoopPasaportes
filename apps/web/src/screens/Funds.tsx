import { useState } from 'react';
import type { LendingMove, PendingDelivery } from '@coopasaportes/contracts';
import { api } from '../api/endpoints';
import { useAuth } from '../auth';
import { formatDate, formatMoney, label, toCents } from '../lib/format';
import { cleanName } from '../lib/productText';
import { href } from '../lib/router';
import { useAsync } from '../lib/useAsync';
import { Alert, Async, BackLink, LinkButton, PageHead, Stat } from '../ui/basic';
import { Table } from '../ui/Table';
import { ChipFilter, DateRange, FilterSummary, ListTools, SearchBox } from '../ui/ListFilters';
import { inDateRange, matchesText } from '../lib/search';

const DIRECTIONS = [['todos', 'Entradas y salidas'], ['entradas', 'Solo entradas'], ['salidas', 'Solo salidas']] as const;
type Direction = (typeof DIRECTIONS)[number][0];
const isDirection = (d: Direction, m: LendingMove) => (d === 'entradas' ? !m.delta.startsWith('-') : d === 'salidas' ? m.delta.startsWith('-') : true);

/** Dinero para prestar: el de las cuentas de caja y bancos, donde entran los aportes de ahorro y los pagos de préstamos. */
export function Funds() {
  const { can } = useAuth();
  const lending = useAsync(() => api.lending(), []);
  const [account, setAccount] = useState('');
  const moves = useAsync(() => api.lendingMoves(account || undefined), [account]);
  const [q, setQ] = useState('');
  const [dir, setDir] = useState<Direction>('todos');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  return (
    <>
      <BackLink href={href('/more')}>Más opciones</BackLink>
      <PageHead title="Dinero para prestar" subtitle="Es el dinero de las cuentas de caja y bancos. Sube con los aportes de ahorro y los pagos de préstamos, y baja al entregar un préstamo o pagar un retiro." />
      <div className="stack">
        <Async state={lending}>{(v) => {
          const tight = toCents(v.available_after_committed) < 0n;
          return (
            <div className="stack">
              <article className="card stack tight" aria-label="Total para prestar">
                <h2 style={{ margin: 0 }}>Total en caja y bancos</h2>
                <div className="stats">
                  <Stat label="Disponible para prestar" value={formatMoney(v.total)} tone={toCents(v.total) > 0n ? 'ok' : 'warn'} />
                  <Stat label="Aprobado, falta entregar" value={formatMoney(v.committed)} note={v.pending_deliveries?.length ? 'Incluye lo que falta de los préstamos entregados por partes' : 'Saldrá de las cuentas al entregarse'} />
                  <Stat label="Quedará después de entregar" value={formatMoney(v.available_after_committed)} tone={tight ? 'warn' : undefined} note={tight ? 'No alcanza para todo lo aprobado' : undefined} />
                </div>
              </article>
              {(v.pending_deliveries?.length ?? 0) > 0 && (
                <section className="card stack tight" aria-labelledby="por-entregar">
                  <h2 id="por-entregar" style={{ margin: 0 }}>Préstamos entregados por partes</h2>
                  <p className="muted" style={{ margin: 0 }}>Se aprobaron por más de lo que había en caja. Lo que falta se entrega desde el préstamo, con «Entregar otra parte», cuando haya dinero.</p>
                  <Table<PendingDelivery> caption="Lo que falta entregar" rows={v.pending_deliveries} rowKey={(p) => p.loan_id} className="compact" columns={[
                    { key: 'n', header: 'Préstamo', render: (p) => <a href={href(`/loans/${p.loan_id}`)}>{p.number}</a> },
                    { key: 'm', header: 'Persona', render: (p) => p.member_name },
                    { key: 'p', header: 'Producto', render: (p) => label(p.product_code) },
                    { key: 'a', header: 'Aprobado', numeric: true, render: (p) => formatMoney(p.approved) },
                    { key: 'e', header: 'Entregado', numeric: true, render: (p) => formatMoney(p.delivered) },
                    { key: 'f', header: 'Falta', numeric: true, render: (p) => <strong>{formatMoney(p.pending)}</strong> },
                    { key: 'u', header: 'Última entrega', render: (p) => formatDate(p.last_draw_date) },
                    { key: 'h', header: 'Entregar hasta', render: (p) => (p.deadline ? formatDate(p.deadline) : '—') }]} />
                </section>
              )}
              {v.accounts.length === 0 ? (
                <Alert tone="info" title="Todavía no hay cuentas de caja o banco">
                  Agregue la cuenta donde se depositan los aportes y los pagos en «Más opciones», «Caja y bancos».
                </Alert>
              ) : (
                <div className="grid cols-3">
                  {v.accounts.map((a) => (
                    <article key={a.id} className="card stack tight" aria-label={cleanName(a.name)}>
                      <Stat label={`${label(a.kind)} · ${cleanName(a.name)}`} value={formatMoney(a.balance)} tone={toCents(a.balance) > 0n ? 'ok' : 'warn'} />
                    </article>
                  ))}
                </div>
              )}
              {can('treasury.read') && <div className="row"><LinkButton href={href('/treasury')}>Ver o agregar cuentas en Caja y bancos</LinkButton></div>}
            </div>
          );
        }}</Async>

        <section className="card stack tight" aria-labelledby="mov">
          <h2 id="mov" style={{ margin: 0 }}>Movimientos</h2>
          <div className="chips" role="group" aria-label="Mostrar movimientos de">
            <button type="button" className="chip" aria-pressed={account === ''} onClick={() => setAccount('')}>Todas las cuentas</button>
            {(lending.data?.accounts ?? []).map((a) => <button key={a.id} type="button" className="chip" aria-pressed={account === a.id} onClick={() => setAccount(a.id)}>{cleanName(a.name)}</button>)}
          </div>
          <ListTools>
            <SearchBox label="Buscar en los movimientos" value={q} onChange={setQ} placeholder="Por ejemplo: nombre, préstamo o recibo" />
            <DateRange from={from} to={to} onFrom={setFrom} onTo={setTo} />
          </ListTools>
          <Async state={moves}>{(all) => {
            const found = all.filter((m) => inDateRange(m.date, from, to) && matchesText(q, m.description, m.memo, m.account_name));
            const rows = found.filter((m) => isDirection(dir, m));
            return (
            <div className="stack tight">
            <ChipFilter label="Tipo de movimiento" value={dir} onChange={setDir} options={DIRECTIONS} count={(id) => found.filter((m) => isDirection(id, m)).length} />
            <FilterSummary shown={rows.length} total={all.length} active={Boolean(q.trim() || from || to || dir !== 'todos')} onClear={() => { setQ(''); setFrom(''); setTo(''); setDir('todos'); }} />
            <Table<LendingMove> caption="Movimientos de caja y bancos" rows={rows} rowKey={(m) => m.id} emptyTitle={all.length ? 'Ningún movimiento coincide' : 'Todavía no hay movimientos'}
              emptyHint={all.length ? 'Cambie la búsqueda, las fechas o las opciones de arriba.' : 'Aparecen al recibir aportes o pagos, al entregar un préstamo y al pagar un retiro.'} columns={[
                { key: 'd', header: 'Fecha', render: (m) => formatDate(m.date) },
                { key: 'c', header: 'Cuenta', render: (m) => cleanName(m.account_name) },
                { key: 'k', header: 'Qué pasó', render: (m) => <><strong>{m.description}</strong>{m.memo ? <div className="muted small">{m.memo}</div> : null}</> },
                { key: 'a', header: 'Monto', numeric: true, render: (m) => <span style={{ color: m.delta.startsWith('-') ? 'var(--danger)' : 'var(--ok)', fontWeight: 700 }}>{m.delta.startsWith('-') ? '−' : '+'}{formatMoney(m.delta.replace('-', ''))}</span> }]} />
            </div>
            );
          }}</Async>
        </section>
      </div>
    </>
  );
}
