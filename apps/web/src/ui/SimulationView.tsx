import type { ScheduleRow, Simulation } from '@coopasaportes/contracts';
import { formatDate, formatMoney, sumMoney } from '../lib/format';
import { pct } from '../lib/productText';
import { Table } from './Table';

export function pctText(fraction: string): string { return pct(fraction); }

/** Las tres frases del resumen de un préstamo, con los montos en negrita. */
export function LoanSentences({ sim }: { sim: Simulation }) {
  const first = sim.rows[0];
  const upfront = sumMoney(sim.fees_at_disbursement.map((f) => f.amount));
  const single = sim.frequency === 'SINGLE' || sim.installments === 1;
  const unit = sim.frequency === 'BIWEEKLY' ? 'quincena' : 'mes';
  return (
    <div className="stack tight loan-sentences">
      <p style={{ margin: 0, fontSize: '1.3rem' }}>
        {single
          ? <>Pagará <strong>{formatMoney(first?.payment)}</strong> en un solo pago el {formatDate(first?.due_date)}.</>
          : <>Pagará <strong>{formatMoney(first?.payment)}</strong> cada {unit} durante {sim.installments} {unit === 'mes' ? 'meses' : 'quincenas'}.</>}
      </p>
      <p style={{ margin: 0, fontSize: '1.3rem' }}>
        {Number(upfront) > 0
          ? <>Recibirá <strong>{formatMoney(sim.net_disbursed)}</strong> (se descuentan {formatMoney(upfront)} de gastos administrativos).</>
          : <>Recibirá <strong>{formatMoney(sim.net_disbursed)}</strong> (no se descuentan gastos).</>}
      </p>
      <p style={{ margin: 0, fontSize: '1.3rem' }}>Total a pagar: <strong>{formatMoney(sim.total_to_pay)}</strong></p>
    </div>
  );
}

/** Tabla de pagos (plegada por defecto en las pantallas que la muestran). */
export function ScheduleTable({ rows, caption = 'Tabla de pagos' }: { rows: ScheduleRow[]; caption?: string }) {
  const m = (v: string) => formatMoney(v).replace('L ', '');
  return (
    <Table<ScheduleRow> caption={caption} rows={rows} rowKey={(r) => String(r.n)} stackOnMobile={false} columns={[
      { key: 'n', header: 'Pago', render: (r) => r.n, footer: 'Totales' },
      { key: 'd', header: 'Fecha', render: (r) => <span style={{ whiteSpace: 'nowrap' }}>{formatDate(r.due_date)}</span> },
      { key: 'p', header: 'Cuota', numeric: true, render: (r) => <strong>{m(r.payment)}</strong>, footer: m(sumMoney(rows.map((r) => r.payment))) },
      { key: 'c', header: 'Abono al préstamo', numeric: true, render: (r) => m(r.capital), footer: m(sumMoney(rows.map((r) => r.capital))) },
      { key: 'i', header: 'Intereses', numeric: true, render: (r) => m(r.interest), footer: m(sumMoney(rows.map((r) => r.interest))) },
      { key: 'f', header: 'Gastos', numeric: true, render: (r) => m(r.fees), footer: m(sumMoney(rows.map((r) => r.fees))) },
      { key: 'b', header: 'Aún debe', numeric: true, render: (r) => m(r.closing_balance) }]} />
  );
}
