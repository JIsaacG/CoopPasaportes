import type { ReactNode } from 'react';
import { api } from '../api/endpoints';
import { useAsync } from '../lib/useAsync';
import { formatDate, periodLabel, toCents } from '../lib/format';
import { href } from '../lib/router';
import { Async } from '../ui/basic';
import type { Dashboard } from './Home';
import type { PortfolioReport } from './Reports';

/*
 * Reporte rápido del inicio: tres paneles a la altura de las tarjetas de módulo.
 * Solo conteos y porcentajes, nunca montos: el inicio no muestra cifras de dinero.
 * Los colores (styles.css, --chart-*) están validados con el validador de paleta para daltonismo en claro y oscuro.
 */

const BUCKETS: { key: string; label: string }[] = [
  { key: 'AL_DIA', label: 'Al día' },
  { key: '1-30', label: '1 a 30 días' },
  { key: '31-60', label: '31 a 60 días' },
  { key: '61-90', label: '61 a 90 días' },
  { key: '90+', label: 'Más de 90 días' }];
const SHORT_MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

/** Días sumados a una fecha ISO, sin pasar por la zona horaria. */
function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}
function shortDay(iso: string): string {
  const [, m, d] = iso.split('-').map(Number) as [number, number, number];
  return `${d} ${SHORT_MONTHS[m - 1]}`;
}

/** «6 al 12 jul», o «27 jul al 2 ago» cuando cambia el mes. */
function span(from: string, to: string): string {
  return from.slice(5, 7) === to.slice(5, 7) ? `${Number(from.slice(8, 10))} al ${shortDay(to)}` : `${shortDay(from)} al ${shortDay(to)}`;
}

/** Cuotas que vencen en cada una de las próximas cuatro semanas, contando desde la fecha del reporte. */
function weeksAhead(r: PortfolioReport) {
  return [0, 1, 2, 3].map((i) => {
    const from = addDays(r.as_of, i * 7);
    const to = addDays(r.as_of, i * 7 + 6);
    const count = r.rows.filter((x) => { const due = x.next_due?.due_date; return !!due && due >= from && due <= to; }).length;
    return { from, to, count, label: shortDay(from), long: `Semana del ${span(from, to)}` };
  });
}

function Panel({ id, title, link, linkLabel, children }: { id: string; title: string; link: string; linkLabel: string; children: ReactNode }) {
  return (
    <section className="rp" aria-labelledby={id}>
      <header className="rp-head">
        <h3 id={id}>{title}</h3>
        <a href={href(link)} aria-label={`${linkLabel}: ${title}`}>{linkLabel}</a>
      </header>
      {children}
    </section>
  );
}

/** Cartera por días de atraso: gris lo que está al día, rojo lo atrasado. */
function AgingPanel({ r }: { r: PortfolioReport }) {
  const rows = BUCKETS.map((b) => ({ ...b, loans: r.aging[b.key]?.loans ?? 0 }));
  const total = rows.reduce((n, b) => n + b.loans, 0);
  const max = Math.max(1, ...rows.map((b) => b.loans));
  const ok = rows[0]?.loans ?? 0;
  return (
    <Panel id="rp-aging" title="Préstamos por días de atraso" link="/loans?filter=atrasados" linkLabel="Ver mora">
      <p className="rp-lead"><span className="num">{ok}</span> de <span className="num">{total}</span> al día <span className="rp-sub">· {pct(ok, total)} %</span></p>
      <ul className="rp-bars">
        {rows.map((b) => (
          <li key={b.key} title={`${b.label}: ${b.loans} préstamo${b.loans === 1 ? '' : 's'} (${pct(b.loans, total)} %)`}>
            <span className="rp-label">{b.label}</span>
            <span className="rp-track" aria-hidden="true">
              <span className={`rp-bar ${b.key === 'AL_DIA' ? 'ok' : 'late'}`} style={{ width: `${(b.loans / max) * 100}%` }} />
            </span>
            <span className="rp-val num">{b.loans}</span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** Cuotas por vencer: columnas por semana; la semana en curso lleva el color de Créditos. */
function DuePanel({ r }: { r: PortfolioReport }) {
  const weeks = weeksAhead(r);
  const max = Math.max(1, ...weeks.map((w) => w.count));
  const now = weeks[0]?.count ?? 0;
  return (
    <Panel id="rp-due" title="Cuotas por vencer" link="/collections" linkLabel="Registrar pagos">
      <p className="rp-lead"><span className="num">{now}</span> esta semana <span className="rp-sub">· {weeks[0] && span(weeks[0].from, weeks[0].to)}</span></p>
      <ol className="rp-cols">
        {weeks.map((w, i) => (
          <li key={w.from} title={`${w.long}: ${w.count} cuota${w.count === 1 ? '' : 's'}`}>
            <span className="rp-val num">{w.count}</span>
            <span className="rp-col-area" aria-hidden="true">
              <span className={`rp-col ${i === 0 ? 'now' : ''}`} style={{ height: `${(w.count / max) * 100}%` }} />
            </span>
            <span className="rp-label"><span className="sr-only">Semana del </span>{w.label}</span>
          </li>
        ))}
      </ol>
    </Panel>
  );
}

/** Afiliados en una barra apilada y, debajo, cuánto va cobrado de las aportaciones del mes. */
function MembersPanel({ d }: { d: Dashboard }) {
  const socios = d.members.active;
  const clientes = d.members.clients ?? 0;
  const otros = Math.max(0, d.members.total - socios - clientes);
  const parts = [
    { key: 'socios', label: 'Socios activos', n: socios },
    { key: 'clientes', label: 'Clientes', n: clientes },
    { key: 'otros', label: 'Otros', n: otros }].filter((p) => p.n > 0);
  const expected = toCents(d.contributions.expected);
  const received = toCents(d.contributions.received);
  const done = expected > 0 ? Math.min(100, Math.round(Number((received * 100n) / expected))) : null;
  return (
    <Panel id="rp-members" title="Afiliados" link="/members" linkLabel="Ver afiliados">
      <p className="rp-lead"><span className="num">{d.members.total}</span> en total</p>
      <div className="rp-stack" aria-hidden="true">
        {parts.map((p) => <span key={p.key} className={`rp-seg ${p.key}`} style={{ flexGrow: p.n }} title={`${p.label}: ${p.n}`} />)}
      </div>
      <ul className="rp-legend">
        {parts.map((p) => (
          <li key={p.key}><span className={`rp-dot ${p.key}`} aria-hidden="true" />{p.label}<span className="rp-val num">{p.n}</span></li>
        ))}
      </ul>
      <div className="rp-progress">
        <span className="rp-label">Aportaciones de {periodLabel(d.contributions.period)}</span>
        {done === null
          ? <span className="rp-note">Aún no se han preparado</span>
          : (
            <>
              <span className="rp-track" aria-hidden="true"><span className="rp-bar ok-done" style={{ width: `${done}%` }} /></span>
              <span className="rp-note"><span className="num">{done} %</span> cobrado · <span className="num">{d.contributions.pending_count}</span> pendientes</span>
            </>
          )}
      </div>
    </Panel>
  );
}

export function HomeReport({ d }: { d: Dashboard }) {
  const portfolio = useAsync(() => api.reportPortfolio(), []);
  return (
    <section className="report" aria-labelledby="rp-title">
      <div className="report-head">
        <h2 id="rp-title">Reporte rápido</h2>
        <span className="muted">Al {formatDate(d.as_of)}</span>
      </div>
      <div className="report-grid">
        <Async state={portfolio}>
          {(r) => (
            <>
              <AgingPanel r={r} />
              <DuePanel r={r} />
            </>
          )}
        </Async>
        <MembersPanel d={d} />
      </div>
    </section>
  );
}
