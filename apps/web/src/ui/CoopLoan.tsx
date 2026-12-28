import { proofIsPending, type LoanLedgerLine, type Receipt } from '@coopasaportes/contracts';
import { api, type LoanView } from '../api/endpoints';
import { useAuth } from '../auth';
import { formatDate, formatDateShort, formatMoney, toCents } from '../lib/format';
import { href } from '../lib/router';
import { useAsync } from '../lib/useAsync';
import { Alert, LinkButton, Stat } from './basic';
import { CsvButton } from './Compare';
import { ProofByReceipt } from './ReceiptProof';
import { Table } from './Table';

export const isCoopLoan = (l: Pick<LoanView, 'contract'>): boolean => l.contract?.basis === 'MENSUAL_SALDO';
/** «0.15» anual → «1.25 % mensual». */
export function monthlyRateText(annual: string | null | undefined): string {
  if (!annual) return 'sin definir';
  const m = Number(annual) / 12 * 100;
  return `${Number(m.toFixed(4))} % mensual`;
}

/** Tabla real del préstamo: lo que de verdad pasó en cada período (pago, interés, abono, saldo). */
export function LedgerTable({ lines, caption = 'Tabla real de pagos' }: { lines: LoanLedgerLine[]; caption?: string }) {
  const mm = (v: string) => formatMoney(v).replace('L ', '');
  return (
    <Table<LoanLedgerLine> caption={caption} rows={lines} rowKey={(r) => String(r.n)} stackOnMobile={false} className="compact" columns={[
      { key: 'n', header: 'Cuota', render: (r) => r.n },
      { key: 'v', header: 'Vence', render: (r) => <span className="nowrap" title={formatDate(r.due_date)}>{formatDateShort(r.due_date)}</span> },
      { key: 'o', header: 'Saldo inicial', numeric: true, render: (r) => mm(r.opening) },
      { key: 'i', header: 'Interés del mes', numeric: true, render: (r) => mm(r.interest) },
      ...(lines.some((r) => r.drawn) ? [{ key: 'd', header: 'Entregado', numeric: true, render: (r: LoanLedgerLine) => (r.drawn ? mm(r.drawn) : '') }] : []),
      { key: 'p', header: 'Pagado', numeric: true, render: (r) => <strong>{mm(r.paid)}</strong> },
      { key: 'c', header: 'Abono a capital', numeric: true, render: (r) => (toCents(r.capital) < 0n ? <span className="neg" title="No alcanzó para el interés: la diferencia se sumó al saldo">{mm(r.capital)}</span> : mm(r.capital)) },
      { key: 's', header: 'Saldo final', numeric: true, render: (r) => mm(r.closing) },
      { key: 'f', header: 'Fecha de pago', render: (r) => (r.payments.length > 0
        ? <span className="small">{r.payments.map((p, i) => <span key={i} className="nowrap" style={{ display: 'block' }} title={formatDate(p.date)}>{formatDateShort(p.date)}</span>)}</span>
        : <span className="small muted nowrap">{toCents(r.paid) === 0n ? 'Sin pago' : ''}</span>) },
      { key: 'x', header: 'Nota', render: (r) => <span className="small note">{[r.note, ...r.payments.map((p) => (p.ref && !/^Libro/.test(p.ref) ? p.ref : ''))].filter(Boolean).join(' · ')}</span> }]} />
  );
}

const SHEET_TITLE: Record<string, string> = { aportaciones: 'Préstamo aportaciones', NORMAL: 'Préstamo regular', RAPIDO: 'Préstamo eventual (General)', MORA: 'Reestructura por mora' };
const sumCents = (xs: string[]): bigint => xs.reduce((a, b) => a + toCents(b), 0n);
const fromCents = (c: bigint): string => { const n = c < 0n; const a = n ? -c : c; return `${n ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`; };

/**
 * Tabla de amortización con el formato de la cooperativa: a la izquierda el pagaré (lo pactado: cuota nivelada, interés,
 * amortización y saldo vivo) y a la derecha lo que de verdad se pagó cada mes, con su fecha. La fila 0 lleva el monto.
 * En los préstamos anteriores al sistema, una nota roja debajo explica que se cobraron a mano y muestra los excedentes.
 */
export function AmortizationSheet({ loan }: { loan: LoanView }) {
  const mm = (v: string) => formatMoney(v).replace('L ', '');
  const signed = (v: string) => (toCents(v) < 0n ? <span className="neg">{mm(v)}</span> : mm(v));
  const ledger = loan.ledger ?? [];
  // Entregado por partes: la fila 0 lleva la primera entrega y, si hubo más, el pagaré se muestra con la cuota recalculada.
  const draws = (loan.draws ?? []).filter((d) => !d.reversal).sort((a, b) => a.seq - b.seq);
  const first = draws[0]?.amount ?? loan.principal;
  const redone = draws.length > 1 && (loan.plan?.length ?? 0) > 0;
  const sched = redone ? loan.plan! : loan.schedule;
  const rows = Array.from({ length: Math.max(sched.length, ledger.length) }, (_, i) => ({ plan: sched[i], real: ledger[i] }));
  const surpluses = loan.import_meta?.surpluses ?? [];
  const hasNotes = ledger.some((r) => r.note);
  // Recibos de la persona, para el botón «Ver» de cada pago (la tabla real guarda el folio del recibo).
  const { can } = useAuth();
  const canSee = can('receipts.write') || can('reports.read') || can('members.read');
  const paid = ledger.some((r) => r.payments.length > 0);
  const recs = useAsync<Receipt[]>(() => (canSee && paid ? api.receiptsOf(loan.member_id) : Promise.resolve([])), [loan.member_id, loan.revision, canSee, paid]);
  const byFolio = new Map((recs.data ?? []).filter((r) => !r.reversed_by).map((r) => [r.folio, r]));
  // Pago histórico registrado tal cual se entregó (0014): lo que pasó de la deuda está en el recibo como sobrante. La cuota
  // pagada muestra lo entregado; el interés y la amortización, lo que se aplicó al préstamo.
  const extraCents = (real: LoanLedgerLine | undefined): bigint => sumCents((real?.payments ?? []).flatMap((p) => (byFolio.get(p.ref)?.allocations ?? [])
    .filter((a) => a.component === 'SURPLUS' && a.loan_id === loan.id && a.period === real!.n).map((a) => a.amount)));
  const paidShown = (real: LoanLedgerLine): string => fromCents(toCents(real.paid) + extraCents(real));
  const receiptSurpluses = ledger.flatMap((real) => real.payments.flatMap((p) => {
    const rec = byFolio.get(p.ref);
    return (rec?.allocations ?? []).filter((a) => a.component === 'SURPLUS' && a.loan_id === loan.id && a.period === real.n).map((a) => ({ date: rec!.business_date, amount: a.amount, folio: rec!.folio, n: real.n }));
  }));
  // Un excedente anotado a mano que ya quedó en un recibo no se repite.
  const notedOnly = surpluses.filter((x) => !receiptSurpluses.some((s) => s.date === x.date));
  const csv = rows.map(({ plan, real }, i) => ({
    cuota: i + 1, periodo: real?.due_date ?? plan?.due_date ?? '',
    cuota_nivelada: plan?.payment ?? '', interes_pactado: plan?.interest ?? '', amortizacion_pactada: plan?.capital ?? '', saldo_pactado: plan?.closing_balance ?? '',
    cuota_pagada: real ? paidShown(real) : '', interes: real?.interest ?? '', amortizacion: real?.capital ?? '', entregado: real?.drawn ?? '', saldo_vivo: real?.closing ?? '',
    fecha_pago: real?.payments.map((p) => p.date).join(' ') ?? '', recibo: real?.payments.map((p) => p.ref).join(' ') ?? '', nota: real?.note ?? ''}));
  return (
    <section className="amort" aria-labelledby={`amort-${loan.id}`}>
      <header className="amort-head">
        <div className="amort-titles">
          <p className="amort-kicker">Tabla de amortización</p>
          <h2 id={`amort-${loan.id}`}>{SHEET_TITLE[loan.product_code] ?? 'Préstamo'} de {loan.member_name ?? loan.member_code ?? 'la persona afiliada'}</h2>
          <dl className="amort-facts">
            <div><dt>Préstamo</dt><dd>{loan.number}</dd></div>
            <div><dt>Monto</dt><dd>{formatMoney(loan.principal)}</dd></div>
            {loan.delivery && <div><dt>Entregado</dt><dd>{formatMoney(loan.delivery.delivered)}</dd></div>}
            <div><dt>Otorgado</dt><dd className="amort-date">{loan.disbursement_date ? formatDate(loan.disbursement_date) : 'Sin entregar'}</dd></div>
            <div><dt>Tasa</dt><dd>{monthlyRateText(loan.contract?.rate)}</dd></div>
            <div><dt>Plazo</dt><dd>{loan.installments} {loan.installments === 1 ? 'cuota' : 'cuotas'}</dd></div>
          </dl>
        </div>
        <div className="no-print"><CsvButton name={`tabla-amortizacion-${loan.number}`} rows={csv} /></div>
      </header>
      <div className="table-wrap" tabIndex={0} role="region" aria-label={`Tabla de amortización de ${loan.number}`}>
        <table className="amort-table">
          <caption className="sr-only">Tabla de amortización: pagaré y pagos de cada mes</caption>
          <thead>
            <tr>
              <th rowSpan={2} scope="col" className="amort-period">Período mensual</th>
              <th colSpan={4} scope="colgroup" className="amort-grp plan edge">{redone ? 'Pagaré · con cada entrega' : 'Pagaré · lo pactado'}</th>
              <th colSpan={4} scope="colgroup" className="amort-grp real edge">Lo pagado · tabla real</th>
              <th rowSpan={2} scope="col" className="amort-paydate">Fecha de pago</th>
              {hasNotes && <th rowSpan={2} scope="col">Nota</th>}
            </tr>
            <tr>
              <th scope="col" className="num plan">Cuota nivelada</th>
              <th scope="col" className="num plan">Pago de interés</th>
              <th scope="col" className="num plan">Amorti&shy;zación del capital</th>
              <th scope="col" className="num plan edge">Saldo vivo</th>
              <th scope="col" className="num real">Cuota pagada</th>
              <th scope="col" className="num real">Pago de interés</th>
              <th scope="col" className="num real">Amorti&shy;zación del capital</th>
              <th scope="col" className="num real edge">Saldo vivo</th>
            </tr>
          </thead>
          <tbody>
            <tr className="amort-zero">
              <td className="amort-period">0</td><td colSpan={3} /><td className="num edge">{mm(first)}</td>
              <td colSpan={3} /><td className="num edge">{mm(first)}</td><td />{hasNotes && <td />}
            </tr>
            {rows.map(({ plan, real }, i) => {
              const due = real?.due_date ?? plan?.due_date;
              const refs = (real?.payments ?? []).map((p) => (p.ref && !/^Libro/.test(p.ref) ? p.ref : '')).filter(Boolean);
              return (
                <tr key={i}>
                  <td className="amort-period"><span className="nowrap" title={due ? formatDate(due) : ''}>{due ? formatDateShort(due) : ''}</span></td>
                  <td className="num"><strong>{plan ? mm(plan.payment) : ''}</strong></td>
                  <td className="num">{plan ? mm(plan.interest) : ''}</td>
                  <td className="num">{plan ? mm(plan.capital) : ''}</td>
                  <td className="num edge">{plan ? mm(plan.closing_balance) : ''}</td>
                  <td className="num"><strong>{real ? mm(paidShown(real)) : ''}</strong>
                    {real && extraCents(real) > 0n && <span className="block small muted" title="Lo pagado de más quedó en el recibo como sobrante a favor de la cooperativa">incluye {mm(fromCents(extraCents(real)))} de más</span>}</td>
                  <td className="num">{real ? mm(real.interest) : ''}</td>
                  <td className="num">{real ? signed(real.capital) : ''}
                    {real?.drawn && <span className="block small muted" title="Entrega de otra parte del préstamo: se sumó al saldo">+ {mm(real.drawn)} entregado</span>}</td>
                  <td className="num edge"><strong>{real ? signed(real.closing) : ''}</strong></td>
                  <td className="amort-paydate">{real && real.payments.length > 0
                    ? real.payments.map((p, k) => {
                      const rec = byFolio.get(p.ref);
                      return (
                        <span key={k} className="block">
                          <span title={formatDate(p.date)}>{formatDateShort(p.date)}</span>
                          {refs[k] && <span className="amort-ref">{refs[k]}</span>}
                          {rec && <span className="amort-view no-print"><ProofByReceipt receiptId={rec.id} pending={proofIsPending(rec)} onChanged={recs.reload} short /></span>}
                        </span>
                      );
                    })
                    : real ? <span className="muted">Sin pago</span> : null}</td>
                  {hasNotes && <td><span className="small note">{real?.note ?? ''}</span></td>}
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <td className="amort-period">Totales</td>
              <td className="num">{mm(fromCents(sumCents(sched.map((r) => r.payment))))}</td>
              <td className="num">{mm(fromCents(sumCents(sched.map((r) => r.interest))))}</td>
              <td className="num">{mm(fromCents(sumCents(sched.map((r) => r.capital))))}</td>
              <td className="edge" />
              <td className="num">{mm(fromCents(sumCents(ledger.map((r) => paidShown(r)))))}</td>
              <td className="num">{mm(fromCents(sumCents(ledger.map((r) => r.interest))))}</td>
              <td className="num">{signed(fromCents(sumCents(ledger.map((r) => r.capital))))}</td>
              <td className="edge" /><td />{hasNotes && <td />}
            </tr>
          </tfoot>
        </table>
      </div>
      {redone && <p className="muted small amort-foot">Préstamo entregado por partes: cada entrega se suma al saldo el día que se entregó; ese mes paga su interés por los días y la cuota de los meses que faltan se recalcula sin mover la fecha final.</p>}
      {loan.status === 'DESEMBOLSADO' && <p className="muted small amort-foot">Cada pago cubre primero el mes vencido más viejo que no tiene pago; dentro del mes va primero al interés y lo demás al capital. Los meses vencidos sin ningún pago aparecen con su interés sumado al saldo.</p>}
      {loan.origin === 'IMPORTADO' && (
        <div className="amort-note" role="note">
          <p><strong>Préstamo anterior al sistema.</strong> Se cobró de forma manual y su tabla se copió tal cual la llevaba la cooperativa, por lo que puede tener algunos problemas de cálculo. Los préstamos que se coloquen a través del sistema sí se cobran con el cálculo correcto.</p>
          {notedOnly.length > 0 && (
            <>
              <p><strong>Excedentes</strong> (lo pagado de más según la tabla de la cooperativa; el sistema no admite saldo a favor, así que no se aplicó al préstamo):</p>
              <ul>{notedOnly.map((x, i) => <li key={i}><strong>{formatMoney(x.amount)}</strong> pagado el {formatDate(x.date)}. {x.note}</li>)}</ul>
              {notedOnly.length > 1 && <p>Total de excedentes: <strong>{formatMoney(fromCents(sumCents(notedOnly.map((x) => x.amount))))}</strong></p>}
            </>
          )}
          {receiptSurpluses.length > 0 && (
            <>
              <p><strong>Pagado de más</strong> (registrado tal cual se entregó; no se aplicó al préstamo y quedó en el recibo como sobrante a favor de la cooperativa):</p>
              <ul>{receiptSurpluses.map((x, i) => <li key={i}><strong>{formatMoney(x.amount)}</strong> el {formatDate(x.date)}, cuota {x.n}, recibo {x.folio}.</li>)}</ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** Panel principal de un préstamo coopasaportes. */
export function CoopLoanPanel({ loan }: { loan: LoanView & { guarantor_name?: string | null } }) {
  const { can } = useAuth();
  const s = loan.summary;
  const live = loan.status === 'DESEMBOLSADO';
  const late = live && (s?.overdue_days ?? 0) > 0;
  return (
    <div className="stack">
      {live && s && (
        <div className="stats">
          <Stat label="Saldo del préstamo" value={formatMoney(s.outstanding)} note="Capital + interés no pagado" />
          <Stat label="Para cancelarlo hoy" value={formatMoney(s.coop?.payoff)} note="Saldo + interés completo del mes en curso" tone="ok" />
          <Stat label={late ? 'Atraso' : 'Al día'} value={late ? formatMoney(s.coop?.arrears) : 'Sí'} tone={late ? 'warn' : 'ok'}
            note={late ? `${s.coop?.overdue_installments ?? 0} cuota(s) · ${s.overdue_days} días, según la tabla del pagaré` : s.next_due ? `Próxima cuota ${formatMoney(s.next_due.payment)} el ${formatDate(s.next_due.due_date)}` : 'Sin cuotas pendientes'} />
        </div>
      )}
      <AmortizationSheet loan={loan} />
      <div className="card stack tight">
        <h2 style={{ margin: 0 }}>Condiciones (pagaré)</h2>
        <p style={{ margin: 0, fontSize: '1.15rem' }}>
          Interés de <strong>{monthlyRateText(loan.contract?.rate)}</strong> sobre el saldo, cuota nivelada de <strong>{formatMoney(loan.schedule[0]?.payment)}</strong> durante {loan.installments} {loan.installments === 1 ? 'mes' : 'meses'}, a partir del {formatDate(loan.schedule[0]?.due_date)}.
        </p>
        {loan.delivery && <p style={{ margin: 0 }}>Entregado por partes: la cuota del pagaré se calculó sobre la primera entrega y se recalcula con cada entrega{loan.summary?.next_due ? <>; la cuota de ahora es de <strong>{formatMoney(loan.summary.next_due.payment)}</strong></> : ''}.</p>}
        <p className="muted small" style={{ margin: 0 }}>Un pago atrasado se aplica a la cuota vencida que no tiene pago (lo más viejo primero), primero al interés de ese mes y lo demás al capital. Si un mes no se paga o se paga menos que el interés, la diferencia se suma al saldo.</p>
        {loan.guarantor_name && <p style={{ margin: 0 }}>Socio aval: <strong>{loan.guarantor_name}</strong></p>}
        {(loan.refinances?.length ?? 0) > 0 && <p style={{ margin: 0 }}>Este préstamo canceló: {loan.refinances!.map((r, i) => <span key={r.loan_id}>{i > 0 && ', '}<a href={href(`/loans/${r.loan_id}`)}>{r.number}</a> ({formatMoney(r.amount)})</span>)}.</p>}
        {loan.refinanced_by && <p style={{ margin: 0 }}>Fue cancelado con el préstamo <a href={href(`/loans/${loan.refinanced_by}`)}>siguiente</a>.</p>}
        {loan.closed_reason && loan.status !== 'DESEMBOLSADO' && <p style={{ margin: 0 }}>Terminó: <strong>{loan.closed_reason}</strong>.</p>}
      </div>
      {loan.origin === 'IMPORTADO' && loan.import_meta?.sheet && (
        <Alert tone="info" title="Préstamo importado del libro de amortizaciones">
          Hoja «{loan.import_meta.sheet}», tabla {(loan.import_meta.block ?? 0) + 1}. La tabla real reproduce los pagos que anotó la directiva.
          {(loan.import_meta.decisions ?? []).length > 0 && <> Notas de la importación: {loan.import_meta.decisions!.join(' · ')}.</>}
        </Alert>
      )}
      {live && can('loans.request') && (
        <div className="row no-print">
          <LinkButton href={href(`/loans/new?member=${loan.member_id}&refinance=${loan.id}`)} icon="document">Refinanciar (préstamo nuevo que cancela este)</LinkButton>
          {late && <LinkButton href={href(`/loans/new?member=${loan.member_id}&refinance=${loan.id}&product=MORA`)} variant="danger" icon="alert">Reestructurar por mora (12 meses al 2.5 %)</LinkButton>}
        </div>
      )}
    </div>
  );
}
