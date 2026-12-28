import { Fragment, useState } from 'react';
import { coopApi, type InterestLoan, type LoanInterest, type PlacedArea } from '../api/coop';
import { useAsync } from '../lib/useAsync';
import { formatDate, formatMoney, label, sumMoney, todayIso } from '../lib/format';
import { href } from '../lib/router';
import { Async, BackLink, Button, Empty, PageHead, Stat } from '../ui/basic';
import { SelectField } from '../ui/Field';
import type { IconName } from '../ui/icons';
import { Membrete, MembretePie } from '../ui/Logo';
import { FIRST_YEAR, shortDate } from './ContributionIncome';

/** Cada área de reportes con sus préstamos: General (préstamo general y reestructura por mora), aportaciones y General. */
const AREAS: Record<PlacedArea, { report: string; loans: string; title: string; icon: IconName; note: string }> = {
  general: { report: 'Reporte General', loans: 'préstamos generales y reestructuras por mora', title: 'Préstamo general', icon: 'coins', note: '' },
  aportaciones: { report: 'Reporte aportaciones', loans: 'préstamos aportacioness', title: 'Préstamos aportacioness', icon: 'gift', note: ' (mismas cifras que el reparto del aportaciones)' },
  'spin-off': { report: 'Reporte General', loans: 'préstamos General', title: 'General', icon: 'bolt', note: '' }};
type Loan = InterestLoan;
interface Debtor { member_id: string; name: string; code: string; loans: Loan[]; principal: string; paid: string; due: string; interest: string }

const active = (l: Loan): boolean => l.status === 'DESEMBOLSADO';
const total = (loans: Loan[], k: 'principal' | 'paid' | 'due' | 'interest'): string => sumMoney(loans.map((l) => l[k]));

/** Los préstamos de cada deudor con sus totales; los deudores, por nombre. */
function byDebtor(loans: Loan[]): Debtor[] {
  const groups = new Map<string, Loan[]>();
  for (const l of loans) groups.set(l.member_id, [...(groups.get(l.member_id) ?? []), l]);
  return [...groups.entries()]
    .map(([member_id, own]) => ({
      member_id, name: own[0]!.member_name, code: own[0]!.member_code, loans: own,
      principal: total(own, 'principal'), paid: total(own, 'paid'), due: total(own, 'due'), interest: total(own, 'interest')}))
    .sort((a, b) => (a.name || '￿').localeCompare(b.name || '￿', 'es') || a.code.localeCompare(b.code));
}
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * Intereses que generó cada persona con los préstamos de un área otorgados en el año (GET /reports/loan-interest): interés =
 * lo pagado + lo que falta para cancelar − lo prestado; el de los préstamos vigentes supone que se cancelan hoy (provisional).
 * En el aportaciones son las mismas cifras que el reparto. «Descargar PDF» imprime con el membrete.
 */
export function LoanInterestReport({ area, initialYear }: { area: PlacedArea; initialYear?: number }) {
  const a = AREAS[area];
  const TITLE = `Intereses generados por persona · ${a.title}`;
  const thisYear = Number(todayIso().slice(0, 4));
  const [year, setYear] = useState(initialYear && initialYear >= FIRST_YEAR && initialYear <= thisYear ? initialYear : thisYear);
  const q = useAsync(() => coopApi.loanInterest(area, year), [area, year]);
  const years = Array.from({ length: thisYear - FIRST_YEAR + 1 }, (_, i) => thisYear - i);

  const download = () => {
    const prev = document.title;
    document.title = `${TITLE} ${year}`;
    const restore = () => { document.title = prev; window.removeEventListener('afterprint', restore); };
    window.addEventListener('afterprint', restore);
    window.print();
  };

  return (
    <>
      <div className="no-print">
        <BackLink href={href(`/reports/${area}`)}>{a.report}</BackLink>
        <PageHead title="Intereses generados por persona"
          subtitle={`El interés que dejó cada persona con los ${a.loans} otorgados en el año. En los préstamos cancelados es definitivo; en los vigentes es provisional: supone que se cancelan hoy.`}
          actions={<Button icon="print" onClick={download} disabled={!q.data}>Descargar PDF</Button>} />
      </div>
      <div className="stack">
        <div className="card no-print stack tight">
          <div className="form-grid">
            <SelectField label="Año" value={String(year)} onChange={(v) => setYear(Number(v))} options={years.map((y) => ({ value: String(y), label: String(y) }))} />
          </div>
          <p className="muted small" style={{ margin: 0 }}>Para guardar el reporte, toque «Descargar PDF» y en la ventana de impresión elija «Guardar como PDF».</p>
        </div>
        <Async state={q}>
          {(r) => {
            const debtors = byDebtor(r.loans);
            const closed = r.loans.filter((l) => !active(l));
            const open = r.loans.filter(active);
            return (
              <div className="stack report">
                <Membrete printOnly level={1} title={`${TITLE} ${r.year}`}
                  meta={[['Calculado al', formatDate(r.as_of)], ['Personas', String(debtors.length)], ['Préstamos', String(r.loans.length)], ['Intereses generados', formatMoney(r.totals.interest)]]} />
                {r.loans.length === 0
                  ? <div className="card"><Empty title={`No hay ${a.loans} otorgados en este año`} icon={a.icon}>Elija otro año.</Empty></div>
                  : <>
                    <div className="stats no-print">
                      <Stat label="Intereses generados" value={formatMoney(r.totals.interest)} note={`${plural(debtors.length, 'persona', 'personas')} · ${plural(r.loans.length, 'préstamo', 'préstamos')}`} tone="ok" />
                      <Stat label="De préstamos cancelados" value={formatMoney(total(closed, 'interest'))} note={`${plural(closed.length, 'préstamo', 'préstamos')} · definitivo`} />
                      <Stat label="De préstamos vigentes" value={formatMoney(total(open, 'interest'))} note={`${plural(open.length, 'préstamo', 'préstamos')} · provisional`} />
                    </div>
                    <DebtorTable debtors={debtors} r={r} area={area} />
                  </>}
                <MembretePie printOnly note={`Interés generado = lo pagado + lo que falta para cancelar − lo prestado${a.note}; incluye los intereses por atraso y los gastos cobrados en las cuotas (no los descontados al entregar el dinero). En los préstamos vigentes es provisional: supone que se cancelan a la fecha del cálculo; si pagan después, cambia.`} />
              </div>
            );
          }}
        </Async>
      </div>
    </>
  );
}

/** Cada persona con sus préstamos (uno por fila) y su total si tiene más de uno; al final, el total de todos. */
function DebtorTable({ debtors, r, area }: { debtors: Debtor[]; r: LoanInterest; area: PlacedArea }) {
  return (
    <div className="table-wrap income-report interest-report" tabIndex={0} role="region" aria-label="Intereses generados por persona">
      <table>
        <caption className="sr-only">Intereses generados por persona con {AREAS[area].loans} de {r.year}</caption>
        <thead>
          <tr>
            <th scope="col" className="num col-n">N.º</th><th scope="col">Persona y préstamo</th><th scope="col" className="col-date">Otorgado</th>
            <th scope="col" className="num">Prestado</th><th scope="col" className="num col-paid">Pagado</th><th scope="col" className="num">Falta para cancelar</th><th scope="col" className="num">Interés generado</th>
          </tr>
        </thead>
        <tbody>
          {debtors.map((d, i) => (
            <Fragment key={d.member_id}>
              {d.loans.map((l, j) => (
                <tr key={l.id}>
                  <td className="num muted col-n">{j === 0 ? i + 1 : ''}</td>
                  <td>
                    {j === 0 && <div className="debtor">{d.name || '—'}{d.code && <span className="muted small code"> · {d.code}</span>}</div>}
                    <a href={href(`/loans/${l.id}`)} className="small">{l.number}</a>
                    <span className="muted small"> · {area === 'general' ? `${label(l.product_code).toLowerCase()} · ` : ''}{active(l) ? 'vigente' : 'cancelado'}</span>
                  </td>
                  <td className="nowrap col-date">{shortDate(l.disbursement_date)}</td>
                  <td className="num">{formatMoney(l.principal)}</td>
                  <td className="num col-paid">{formatMoney(l.paid)}</td>
                  <td className="num">{active(l) ? formatMoney(l.due) : <span className="muted">—</span>}</td>
                  <td className="num"><b>{formatMoney(l.interest)}</b>{active(l) && <span className="muted small prov"> (prov.)</span>}</td>
                </tr>
              ))}
              {d.loans.length > 1 && (
                <tr className="subtotal">
                  <td className="col-n" />
                  <td>Total de {d.name || 'esta persona'} ({plural(d.loans.length, 'préstamo', 'préstamos')})</td>
                  <td className="col-date" />
                  <td className="num">{formatMoney(d.principal)}</td>
                  <td className="num col-paid">{formatMoney(d.paid)}</td>
                  <td className="num">{formatMoney(d.due)}</td>
                  <td className="num">{formatMoney(d.interest)}</td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td className="col-n" /><td>Total ({plural(debtors.length, 'persona', 'personas')}, {plural(r.loans.length, 'préstamo', 'préstamos')})</td><td className="col-date" />
            <td className="num">{formatMoney(r.totals.principal)}</td><td className="num col-paid">{formatMoney(r.totals.paid)}</td><td className="num">{formatMoney(r.totals.due)}</td><td className="num">{formatMoney(r.totals.interest)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
