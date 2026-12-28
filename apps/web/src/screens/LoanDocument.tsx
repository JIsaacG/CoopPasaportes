import type { ProductVersion, ScheduleRow, TreasuryAccount } from '@coopasaportes/contracts';
import { api, type SealStage } from '../api/endpoints';
import { useAsync } from '../lib/useAsync';
import { amountInWords, formatDate, formatDateTime, formatMoney, fromCents, fullName, label, sumMoney, toCents, todayIso } from '../lib/format';
import { cleanName, pct } from '../lib/productText';
import { href } from '../lib/router';
import { Alert, Async, BackLink, Button, LinkButton } from '../ui/basic';
import { isCoopLoan, monthlyRateText } from '../ui/CoopLoan';
import { Membrete, MembretePie } from '../ui/Logo';
import { Microtext, Rosette, SealBars, SecurityBackground, SecurityFrame } from '../ui/SecurityPattern';
import simbolo from '../assets/brand/coopasaportes-simbolo.svg';

const TITLES: Record<SealStage, string> = {
  SOLICITUD: 'Solicitud de préstamo',
  APROBACION: 'Aprobación de préstamo',
  DESEMBOLSO: 'Constancia de préstamo otorgado',
  FINIQUITO: 'Certificado de finiquito'};
const EVENTS: Record<string, string> = {
  solicitud: 'La solicitud quedó enviada',
  aprobado: 'El préstamo quedó aprobado',
  entregado: 'El dinero quedó entregado'};

/**
 * Documento imprimible de un préstamo, con el patrón de seguridad coopasaportes.
 * Se abre solo al confirmar la solicitud, la aprobación o la entrega del dinero, y desde el detalle del préstamo.
 */
export function LoanDocument({ id, event }: { id: string; event?: string }) {
  const q = useAsync(async () => {
    const loan = await api.loanGet(id);
    const [member, guarantor, seal, products, accounts] = await Promise.all([
      api.memberGet(loan.member_id).catch(() => null),
      loan.guarantor_member_id ? api.memberGet(loan.guarantor_member_id).catch(() => null) : Promise.resolve(null),
      api.loanSeal(id),
      api.products().catch(() => [] as ProductVersion[]),
      loan.disbursement_account_id ? api.accounts().catch(() => [] as TreasuryAccount[]) : Promise.resolve([] as TreasuryAccount[])]);
    // Antes de aprobar no hay condiciones fijas: se muestra el cálculo del servidor con fecha de hoy.
    const sim = loan.contract?.simulation ?? await api.simulate({
      product_id: loan.product_id, principal: loan.principal, installments: loan.installments > 1 ? loan.installments : undefined, disbursement_date: todayIso()}).catch(() => null);
    return {
      loan, member, guarantor, seal, sim,
      product: products.find((p) => p.id === loan.product_id) ?? null,
      account: accounts.find((a) => a.id === loan.disbursement_account_id) ?? null};
  }, [id]);

  return (
    <Async state={q}>
      {({ loan, member, guarantor, seal, sim, product, account }) => {
        const stage = seal.stage;
        const stageDate = stage === 'DESEMBOLSO' ? loan.disbursed_at : stage === 'APROBACION' ? loan.approved_at : loan.requested_at;
        // Entregado por partes (decisión del 4-dic-2026): la tabla va sobre lo entregado; con más de una entrega, con la cuota recalculada.
        const draws = (loan.draws ?? []).filter((d) => !d.reversal).sort((a, b) => a.seq - b.seq);
        const partial = draws.length > 0;
        const rows: ScheduleRow[] = draws.length > 1 && loan.plan?.length ? loan.plan : loan.schedule.length ? loan.schedule : sim?.rows ?? [];
        const debtor = member ? fullName(member) : loan.member_name ?? 'Afiliado';
        const coop = isCoopLoan(loan);
        const rate = loan.contract?.rate ?? sim?.annual_nominal_rate ?? product?.annual_nominal_rate ?? null;
        const upfront = sim ? sumMoney(sim.fees_at_disbursement.map((f) => f.amount)) : '0.00';
        const refinanced = sumMoney((loan.refinances ?? []).map((r) => r.amount));
        const net = partial ? fromCents(toCents(draws[0]!.amount) - toCents(refinanced)) : sim ? fromCents(toCents(sim.net_disbursed) - toCents(refinanced)) : null;
        const delivered = partial ? sumMoney(draws.map((d) => d.amount)) : null;
        const estimated = !loan.contract;
        const totals = {
          payment: sumMoney(rows.map((r) => r.payment)), capital: sumMoney(rows.map((r) => r.capital)),
          interest: sumMoney(rows.map((r) => r.interest)), fees: sumMoney(rows.map((r) => r.fees))};
        const m = (v: string) => formatMoney(v).replace('L ', '');
        return (
          <>
            <div className="no-print stack tight" style={{ marginBottom: '1.25rem' }}>
              <BackLink href={href(`/loans/${loan.id}`)}>Volver al préstamo</BackLink>
              {event && EVENTS[event] && (
                <Alert tone="ok" title={EVENTS[event]}>Este es el documento del préstamo con el sello de seguridad de coopasaportes. Imprímalo para firmarlo y archivarlo.</Alert>
              )}
              <div className="row">
                <Button variant="primary" size="lg" icon="print" onClick={() => window.print()}>Imprimir documento</Button>
                <LinkButton href={href(`/verify?code=${encodeURIComponent(seal.code)}`)} icon="shield">Verificar este código</LinkButton>
              </div>
            </div>

            <article className="loan-doc" aria-label={`${TITLES[stage]} ${loan.number}`}>
              <SecurityBackground seed={seal.seed} />
              <SecurityFrame seed={seal.seed} />
              <img className="ld-watermark" src={simbolo} alt="" aria-hidden="true" />
              <div className="ld-body">
                <Membrete level={1} title={TITLES[stage]} meta={[['N.º', loan.number], ['Fecha', formatDate(stageDate)], ['Estado', label(loan.status)]]} />
                <Microtext text={`coopasaportes ${loan.number} ${seal.code}`} />

                <div className="ld-hero">
                  <div>
                    <span className="ld-k">{partial ? 'Monto aprobado' : 'Monto del préstamo'}</span>
                    <strong className="ld-big">{formatMoney(loan.principal)}</strong>
                    <span className="ld-words">{amountInWords(loan.principal)}</span>
                    {delivered && <span className="ld-k" style={{ marginTop: '.7rem' }}>Entregado a la fecha: <strong>{formatMoney(delivered)}</strong></span>}
                    <span className="ld-k" style={{ marginTop: '.7rem' }}>Código de verificación</span>
                    <span className="ld-code">{seal.code}</span>
                  </div>
                  <Rosette seed={seal.seed} number={loan.number} />
                </div>

                <section className="ld-section">
                  <h2>1. Deudor</h2>
                  <dl className="ld-grid">
                    <Item k="Nombre completo" v={debtor} />
                    <Item k="Código de afiliado" v={member?.code ?? loan.member_code ?? '—'} />
                    <Item k="Tipo de afiliado" v={label(member?.kind ?? 'SOCIO')} />
                    <Item k="Número de identidad" v={member?.doc_number ?? '—'} />
                    <Item k="RTN" v={member?.rtn || '—'} />
                    <Item k="Teléfono" v={member?.phone || '—'} />
                    <Item k="Dirección" v={[member?.address, member?.municipality, member?.department].filter(Boolean).join(', ') || '—'} wide />
                    {(guarantor || loan.guarantor_name) && <Item k="Socio aval" v={guarantor ? `${fullName(guarantor)} (${guarantor.code}) · Identidad ${guarantor.doc_number}` : loan.guarantor_name!} wide />}
                  </dl>
                </section>

                <section className="ld-section">
                  <h2>2. Condiciones{estimated ? ' (calculadas hoy; quedan fijas al aprobar)' : ''}</h2>
                  <dl className="ld-grid">
                    <Item k="Tipo de préstamo" v={`${label(loan.product_code)}${product ? ` — ${cleanName(product.name)}` : ''}`} wide />
                    <Item k="Para qué es" v={loan.purpose} wide />
                    <Item k="Tasa de interés" v={coop ? monthlyRateText(rate) : rate ? `${pct(rate)} anual` : '—'} />
                    <Item k="Plazo" v={`${loan.installments} ${sim?.frequency === 'BIWEEKLY' ? 'quincenas' : loan.installments === 1 ? 'pago' : 'meses'}`} />
                    {sim && <Item k="Forma de pago" v={`${label(sim.frequency)} · ${label(sim.method)}`} />}
                    <Item k="Cuota" v={formatMoney(rows[0]?.payment)} />
                    <Item k="Primera cuota" v={formatDate(rows[0]?.due_date)} />
                    <Item k="Última cuota" v={formatDate(rows[rows.length - 1]?.due_date)} />
                    {sim?.fees_at_disbursement.map((f) => <Item key={f.code} k={`Descuento: ${cleanName(f.name)}`} v={formatMoney(f.amount)} />)}
                    {(loan.refinances ?? []).map((r) => <Item key={r.loan_id} k={`Cancela el préstamo ${r.number}`} v={formatMoney(r.amount)} />)}
                    {draws.map((d) => <Item key={d.id} k={d.seq === 1 ? `Primera entrega (${formatDate(d.date)})` : `Entrega ${d.seq} (${formatDate(d.date)})`} v={formatMoney(d.amount)} />)}
                    {partial && toCents(loan.delivery?.pending ?? '0') > 0n && <Item k="Falta entregar" v={formatMoney(loan.delivery!.pending)} />}
                    {net && <Item k={partial ? 'Neto que recibió en la primera entrega' : 'Neto que recibe'} v={formatMoney(net)} strong />}
                    {sim && !partial && <Item k="Total de intereses" v={formatMoney(sim.total_interest)} />}
                    {sim && !partial && <Item k="Total a pagar" v={formatMoney(sim.total_to_pay)} strong />}
                    {toCents(loan.guarantee_reserved) > 0n && <Item k="Aportaciones que respaldan el préstamo" v={formatMoney(loan.guarantee_reserved)} />}
                  </dl>
                  {partial && <p className="ld-note">Préstamo entregado por partes: el plazo quedó fijo desde la primera entrega y el interés se cobra solo sobre lo entregado. El mes de cada entrega paga su interés por los días desde la entrega hasta la fecha de la cuota; la cuota de los meses que faltan se recalcula y la fecha final no cambia.</p>}
                  {coop && <p className="ld-note">Cada pago se aplica primero al interés del mes y lo demás al capital. Si un mes no se paga, o se paga menos que el interés, la diferencia se suma al saldo.</p>}
                  {Number(upfront) > 0 && <p className="ld-note">Los gastos administrativos se descuentan del monto al entregar el dinero.</p>}
                </section>

                {rows.length > 0 && (
                  <section className="ld-section ld-schedule">
                    <h2>3. Tabla de pagos</h2>
                    <div className="ld-table-wrap">
                      <table className="ld-table">
                        <thead><tr><th>N.º</th><th>Vence</th><th>Cuota</th><th>Abono a capital</th><th>Interés</th><th>Gastos</th><th>Saldo</th></tr></thead>
                        <tbody>
                          {rows.map((r) => (
                            <tr key={r.n}><td className="c">{r.n}</td><td className="c">{formatDate(r.due_date)}</td><td className="n"><strong>{m(r.payment)}</strong></td>
                              <td className="n">{m(r.capital)}</td><td className="n">{m(r.interest)}</td><td className="n">{m(r.fees)}</td><td className="n">{m(r.closing_balance)}</td></tr>
                          ))}
                        </tbody>
                        <tfoot><tr><td colSpan={2}>Totales</td><td className="n">{m(totals.payment)}</td><td className="n">{m(totals.capital)}</td><td className="n">{m(totals.interest)}</td><td className="n">{m(totals.fees)}</td><td /></tr></tfoot>
                      </table>
                    </div>
                    <p className="ld-note">Montos en lempiras (L).{estimated ? ' Tabla estimada: las fechas y montos definitivos se fijan al aprobar el préstamo.' : ''}</p>
                  </section>
                )}

                <section className="ld-section">
                  <h2>{rows.length > 0 ? '4' : '3'}. Trámite</h2>
                  <dl className="ld-grid">
                    <Item k="Solicitado" v={formatDateTime(loan.requested_at)} />
                    <Item k="Aprobado" v={loan.approved_at ? formatDateTime(loan.approved_at) : 'Pendiente'} />
                    <Item k="Dinero entregado" v={loan.disbursed_at ? formatDateTime(loan.disbursed_at) : 'Pendiente'} />
                    {account && <Item k="Entregado desde" v={cleanName(account.name)} />}
                  </dl>
                  {loan.exceptions.length > 0 && <p className="ld-note"><strong>Excepciones autorizadas:</strong> {loan.exceptions.map((e) => `${e.rule}: ${e.reason}`).join('; ')}.</p>}
                  <p className="ld-declaration">{declaration(stage, debtor, partial ? fromCents(toCents(delivered!) - toCents(refinanced)) : net)}</p>
                </section>

                <div className="ld-signs">
                  <Sign who={debtor} role={`Deudor · Identidad ${member?.doc_number ?? '________________'}`} />
                  {(guarantor || loan.guarantor_name) && <Sign who={guarantor ? fullName(guarantor) : loan.guarantor_name!} role="Socio aval" />}
                  <Sign who="" role={stage === 'SOLICITUD' ? 'Recibió la solicitud (coopasaportes)' : 'Aprobó (Gerencia coopasaportes)'} />
                  {stage === 'DESEMBOLSO' && <Sign who="" role="Entregó el dinero (Tesorería coopasaportes)" />}
                </div>

                <div className="ld-verify">
                  <SealBars seed={seal.seed} />
                  <div>
                    <span className="ld-k">Sello de seguridad · {TITLES[stage].toLowerCase()}</span>
                    <span className="ld-code">{seal.code}</span>
                    <p className="ld-note" style={{ margin: '.2rem 0 0' }}>
                      El patrón de fondo, el marco, la roseta y las barras se generan a partir de este código, firmado por el sistema coopasaportes con una clave que no sale del servidor.
                      Para comprobar que el documento es auténtico: en el sistema, <strong>Más opciones → Verificar un documento</strong>, escriba el código y compare los datos.
                    </p>
                  </div>
                </div>
                <Microtext text={`${loan.number} ${seal.code} coopasaportes ${amountInWords(loan.principal)}`} />
                <MembretePie />
              </div>
            </article>
          </>
        );
      }}
    </Async>
  );
}

function declaration(stage: SealStage, debtor: string, net: string | null): string {
  if (stage === 'DESEMBOLSO') return `${debtor} declara haber recibido ${net ? formatMoney(net) : 'el dinero del préstamo'} y se compromete a pagar las cuotas en las fechas de la tabla de pagos de este documento.`;
  if (stage === 'APROBACION') return 'coopasaportes aprobó este préstamo con las condiciones descritas. Quedan fijas aunque después cambien las tasas. El dinero se entrega en un trámite aparte.';
  return 'Solicitud sujeta a aprobación de coopasaportes. Las cifras son un cálculo a la fecha de emisión y pueden cambiar hasta que el préstamo se apruebe.';
}

function Item({ k, v, wide, strong }: { k: string; v: string; wide?: boolean; strong?: boolean }) {
  return <div className={wide ? 'wide' : undefined}><dt>{k}</dt><dd>{strong ? <strong>{v}</strong> : v}</dd></div>;
}

function Sign({ who, role }: { who: string; role: string }) {
  return <div className="ld-sign"><strong>{who || ' '}</strong><span>{role}</span></div>;
}

