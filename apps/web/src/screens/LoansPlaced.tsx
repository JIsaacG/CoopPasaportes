import { Fragment, useState } from 'react';
import { coopApi, type LoansPlaced, type PlacedArea } from '../api/coop';
import { useAsync } from '../lib/useAsync';
import { formatMoney, MONTHS, todayIso } from '../lib/format';
import { href } from '../lib/router';
import { Async, BackLink, Button, Empty, PageHead, Stat } from '../ui/basic';
import { SelectField } from '../ui/Field';
import { ChipFilter } from '../ui/ListFilters';
import { Membrete, MembretePie } from '../ui/Logo';
import { FIRST_YEAR, monthName, monthOf, periodText, shortDate, type IncomeView } from './ContributionIncome';

/** Cada área tiene su reporte, en su tarjeta de Reportes: General, aportaciones y General. */
const AREAS: Record<PlacedArea, { back: string; head: string; label: string }> = {
  general: { back: 'Reporte General', head: 'Préstamos colocados · General', label: 'Préstamo general y reestructuras por mora' },
  aportaciones: { back: 'Reporte aportaciones', head: 'Préstamos colocados · aportaciones', label: 'Préstamos con el aportaciones' },
  'spin-off': { back: 'Reporte General', head: 'Préstamos colocados · General', label: 'Préstamos eventuales (General)' }};
const titles = (area: PlacedArea): Record<IncomeView, string> => ({
  detalle: `Reporte de préstamos colocados · ${AREAS[area].head.split(' · ')[1]}`,
  mensual: `Reporte de préstamos colocados · ${AREAS[area].head.split(' · ')[1]}: total por mes`});
const NOTE = 'Préstamos colocados según la fecha de desembolso; cuenta el monto de cada préstamo (en un refinanciamiento incluye lo que canceló de los anteriores).';

/**
 * Préstamos colocados de un año (o un tramo de meses): cada préstamo (fecha, nombre, número, plazo, monto y mes) o solo el total
 * de cada mes con el total del período. Misma estructura que el reporte de aportaciones; «Descargar PDF» abre la impresión con
 * el membrete. Las cifras las calcula el servidor (GET /reports/loans-placed).
 */
export function LoansPlacedReport({ area, initialView = 'detalle', initialYear }: { area: PlacedArea; initialView?: IncomeView; initialYear?: number }) {
  const a = AREAS[area];
  const t = titles(area);
  const thisYear = Number(todayIso().slice(0, 4));
  const [year, setYear] = useState(initialYear && initialYear >= FIRST_YEAR && initialYear <= thisYear ? initialYear : thisYear);
  const [from, setFrom] = useState(1);
  const [to, setTo] = useState(12);
  const [view, setView] = useState<IncomeView>(initialView);
  const q = useAsync(() => coopApi.loansPlaced({ area, year, from, to }), [area, year, from, to]);
  const years = Array.from({ length: thisYear - FIRST_YEAR + 1 }, (_, i) => thisYear - i);
  const monthOptions = MONTHS.map((_, i) => ({ value: String(i + 1), label: monthName(i + 1) }));

  const download = () => {
    const prev = document.title;
    document.title = `${t[view]} - ${periodText(year, from, to)}`;
    const restore = () => { document.title = prev; window.removeEventListener('afterprint', restore); };
    window.addEventListener('afterprint', restore);
    window.print();
  };

  return (
    <>
      <div className="no-print">
        <BackLink href={href(`/reports/${area}`)}>{a.back}</BackLink>
        <PageHead title={a.head} subtitle={`${a.label}: lo que se prestó en el período que elija, según la fecha de desembolso de cada préstamo.`}
          actions={<Button icon="print" onClick={download} disabled={!q.data}>Descargar PDF</Button>} />
      </div>
      <div className="stack">
        <div className="card no-print stack tight">
          <div className="form-grid">
            <SelectField label="Año" value={String(year)} onChange={(v) => setYear(Number(v))} options={years.map((y) => ({ value: String(y), label: String(y) }))} />
            <SelectField label="Desde el mes" value={String(from)} onChange={(v) => { const n = Number(v); setFrom(n); if (n > to) setTo(n); }} options={monthOptions} />
            <SelectField label="Hasta el mes" value={String(to)} onChange={(v) => { const n = Number(v); setTo(n); if (n < from) setFrom(n); }} options={monthOptions} />
          </div>
          <ChipFilter label="Tipo de reporte" value={view} onChange={setView} options={[['detalle', 'Detalle de cada préstamo'], ['mensual', 'Total por mes']]} />
          <p className="muted small" style={{ margin: 0 }}>Para guardar el reporte, toque «Descargar PDF» y en la ventana de impresión elija «Guardar como PDF».</p>
        </div>
        <Async state={q}>
          {(r) => (
            <div className="stack report">
              <Membrete printOnly level={1} title={t[view]}
                meta={[['Período', periodText(r.year, r.from_month, r.to_month)], ['Préstamos', String(r.totals.count)], ['Total colocado', formatMoney(r.totals.amount)]]} />
              <div className="stats no-print">
                <Stat label="Total colocado" value={formatMoney(r.totals.amount)} note={periodText(r.year, r.from_month, r.to_month)} tone="ok" />
                <Stat label="Préstamos" value={String(r.totals.count)} />
                <Stat label="Personas" value={String(r.totals.members)} />
              </div>
              {view === 'detalle' ? <Detail r={r} /> : <Monthly r={r} />}
              <MembretePie printOnly note={NOTE} />
            </div>
          )}
        </Async>
      </div>
    </>
  );
}

/** Cada préstamo en orden de fecha, agrupado por mes con su subtotal y el total del período al final. */
function Detail({ r }: { r: LoansPlaced }) {
  if (r.rows.length === 0) return <div className="table-wrap"><Empty title="No hay préstamos colocados en este período" icon="coins">Elija otro año o amplíe los meses.</Empty></div>;
  const withRows = r.months.filter((m) => m.count > 0);
  const plural = (n: number) => `${n} ${n === 1 ? 'préstamo' : 'préstamos'}`;
  let n = 0;
  return (
    <div className="table-wrap income-report" tabIndex={0} role="region" aria-label="Detalle de los préstamos colocados">
      <table>
        <caption className="sr-only">Préstamos colocados de {periodText(r.year, r.from_month, r.to_month)}</caption>
        <thead><tr><th scope="col" className="num col-n">N.º</th><th scope="col">Fecha</th><th scope="col">Nombre</th><th scope="col">Préstamo</th><th scope="col" className="num">Plazo</th><th scope="col" className="num">Monto</th><th scope="col">Mes</th></tr></thead>
        <tbody>
          {withRows.map((m) => (
            <Fragment key={m.month}>
              {r.rows.filter((x) => x.month === m.month).map((x) => (
                <tr key={x.id}>
                  <td className="num muted col-n">{++n}</td>
                  <td className="nowrap">{shortDate(x.date)}</td>
                  <td>{x.member_name || '—'}{x.member_code && <span className="muted small code"> · {x.member_code}</span>}</td>
                  <td className="nowrap">
                    <a href={href(`/loans/${x.id}`)}>{x.number}</a>
                    {Number(x.refinanced) > 0 && <span className="muted small"> · refinancia {formatMoney(x.refinanced)}</span>}
                  </td>
                  <td className="num nowrap">{x.installments} {x.installments === 1 ? 'mes' : 'meses'}</td>
                  <td className="num">{formatMoney(x.amount)}</td>
                  <td><span className="m-long">{monthOf(x.month)}</span><span className="m-short" aria-hidden="true">{monthOf(x.month).slice(0, 3)}</span></td>
                </tr>
              ))}
              <tr className="subtotal">
                <td className="col-n" />
                <td colSpan={4}>Total de {MONTHS[Number(m.month.slice(5, 7)) - 1]} ({plural(m.count)})</td>
                <td className="num">{formatMoney(m.total)}</td>
                <td />
              </tr>
            </Fragment>
          ))}
        </tbody>
        <tfoot>
          <tr><td className="col-n" /><td colSpan={4}>Total del período ({plural(r.totals.count)})</td><td className="num">{formatMoney(r.totals.amount)}</td><td /></tr>
        </tfoot>
      </table>
    </div>
  );
}

/** Solo lo colocado en cada mes (también los meses sin préstamos) y el total al final. */
function Monthly({ r }: { r: LoansPlaced }) {
  const whole = r.from_month === 1 && r.to_month === 12;
  return (
    <div className="table-wrap income-report income-monthly" tabIndex={0} role="region" aria-label="Total colocado por mes">
      <table>
        <caption className="sr-only">Préstamos colocados en cada mes, {periodText(r.year, r.from_month, r.to_month)}</caption>
        <thead><tr><th scope="col">Mes</th><th scope="col" className="num">Préstamos</th><th scope="col" className="num">Total colocado</th></tr></thead>
        <tbody>
          {r.months.map((m) => (
            <tr key={m.month}><td>{monthOf(m.month)} {r.year}</td><td className="num">{m.count}</td><td className="num">{formatMoney(m.total)}</td></tr>
          ))}
        </tbody>
        <tfoot>
          <tr><td>{whole ? `Total del año ${r.year}` : `Total ${periodText(r.year, r.from_month, r.to_month).toLowerCase()}`}</td><td className="num">{r.totals.count}</td><td className="num">{formatMoney(r.totals.amount)}</td></tr>
        </tfoot>
      </table>
    </div>
  );
}
