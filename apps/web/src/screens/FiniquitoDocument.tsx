import type { FiniquitoDoc } from '../api/endpoints';
import { useAsync } from '../lib/useAsync';
import { amountInWords, formatDate, formatMoney, label, toCents } from '../lib/format';
import { cleanName } from '../lib/productText';
import { href } from '../lib/router';
import { Alert, Async, BackLink, Button, LinkButton } from '../ui/basic';
import { Membrete, MembretePie } from '../ui/Logo';
import { Microtext, Rosette, SealBars, SecurityBackground, SecurityFrame } from '../ui/SecurityPattern';
import simbolo from '../assets/brand/coopasaportes-simbolo.svg';

/** Día de la cancelación en Honduras (closed_at se guarda en UTC). */
export function closedDay(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-CA', { timeZone: 'America/Tegucigalpa' });
}

/**
 * Certificado de finiquito de un préstamo cancelado, con el patrón de seguridad coopasaportes.
 * Lo descarga el socio o cliente desde «Finiquitos» en su portal (y el personal desde el préstamo): «Descargar» abre la ventana
 * de impresión del navegador, donde se elige «Guardar como PDF».
 */
export function FiniquitoDocument({ load, back, staff }: { load: () => Promise<FiniquitoDoc>; back: { href: string; label: string }; staff?: boolean }) {
  const q = useAsync(load, []);
  return (
    <Async state={q}>
      {(f) => {
        const kind = f.member.kind === 'CLIENTE' ? 'cliente' : 'socio';
        const closed = formatDate(closedDay(f.closed_at));
        const refinanced = f.closed_reason?.toLowerCase().includes('refinanc') ?? false;
        const show = (v: string) => toCents(v) > 0n;
        return (
          <>
            <div className="no-print stack tight" style={{ marginBottom: '1.25rem' }}>
              <BackLink href={href(back.href)}>{back.label}</BackLink>
              <Alert tone="ok" title={`Préstamo ${f.number} cancelado el ${closed}`}>
                Este es {staff ? 'el' : 'su'} certificado de finiquito con el sello de seguridad de coopasaportes. Para guardarlo en PDF, pulse «Descargar certificado» y en la ventana que se abre elija <strong>«Guardar como PDF»</strong>.
              </Alert>
              <div className="row">
                <Button variant="primary" size="lg" icon="download" onClick={() => window.print()}>Descargar certificado</Button>
                {staff && <LinkButton href={href(`/verify?code=${encodeURIComponent(f.seal.code)}`)} icon="shield">Verificar este código</LinkButton>}
              </div>
            </div>

            <article className="loan-doc" aria-label={`Certificado de finiquito del préstamo ${f.number}`}>
              <SecurityBackground seed={f.seal.seed} />
              <SecurityFrame seed={f.seal.seed} />
              <img className="ld-watermark" src={simbolo} alt="" aria-hidden="true" />
              <div className="ld-body">
                <Membrete level={1} title="Certificado de finiquito" meta={[['Préstamo', f.number], ['Emitido', formatDate(f.issued_on)], ['Estado', 'Cancelado']]} />
                <Microtext text={`coopasaportes FINIQUITO ${f.number} ${f.seal.code}`} />

                <div className="ld-hero">
                  <div>
                    <span className="ld-k">Préstamo cancelado</span>
                    <strong className="ld-big">{formatMoney(f.principal)}</strong>
                    <span className="ld-words">{amountInWords(f.principal)}</span>
                    <span className="ld-k" style={{ marginTop: '.7rem' }}>Código de verificación</span>
                    <span className="ld-code">{f.seal.code}</span>
                  </div>
                  <Rosette seed={f.seal.seed} number={f.number} />
                </div>

                <p className="ld-declaration" style={{ fontSize: '1rem', lineHeight: 1.6 }}>
                  La Cooperativa Mixta de Universitario para el Desarrollo de Honduras (coopasaportes) hace constar que <strong>{f.member.name}</strong>,
                  con número de identidad <strong>{f.member.doc_number}</strong>, {kind} con código <strong>{f.member.code}</strong>,{' '}
                  {refinanced
                    ? <>canceló el día <strong>{closed}</strong> el préstamo N.º <strong>{f.number}</strong> por <strong>{formatMoney(f.principal)}</strong>, cuyo saldo se pagó con el préstamo N.º <strong>{f.refinanced_by_number ?? 'nuevo'}</strong> (refinanciamiento).</>
                    : <>pagó en su totalidad el préstamo N.º <strong>{f.number}</strong> por <strong>{formatMoney(f.principal)}</strong>, quedando cancelado el día <strong>{closed}</strong>.</>}
                  {' '}De este préstamo no queda saldo pendiente de capital, intereses ni otros cargos.
                </p>

                <section className="ld-section">
                  <h2>1. Datos del préstamo</h2>
                  <dl className="ld-grid">
                    <Item k="Número de préstamo" v={f.number} />
                    <Item k="Tipo de préstamo" v={`${label(f.product_code)} — ${cleanName(f.product_name)}`} wide />
                    <Item k="Para qué fue" v={f.purpose} wide />
                    <Item k="Monto prestado" v={formatMoney(f.principal)} />
                    <Item k="Plazo" v={`${f.installments} ${f.installments === 1 ? 'cuota' : 'cuotas'}`} />
                    <Item k="Fecha de entrega" v={formatDate(f.disbursement_date)} />
                    <Item k="Fecha de cancelación" v={closed} strong />
                    {f.closed_reason && <Item k="Forma de cancelación" v={f.closed_reason} wide />}
                  </dl>
                </section>

                <section className="ld-section">
                  <h2>2. Lo que pagó en este préstamo</h2>
                  <dl className="ld-grid">
                    <Item k="Capital" v={formatMoney(f.paid.capital)} />
                    <Item k="Intereses" v={formatMoney(f.paid.interest)} />
                    {show(f.paid.fees) && <Item k="Gastos" v={formatMoney(f.paid.fees)} />}
                    {show(f.paid.late) && <Item k="Intereses por atraso" v={formatMoney(f.paid.late)} />}
                    <Item k="Total pagado" v={formatMoney(f.paid.total)} strong />
                  </dl>
                  <p className="ld-note">Montos registrados en el sistema coopasaportes. Los gastos descontados al entregar el dinero no se incluyen.</p>
                </section>

                <p className="ld-note" style={{ marginTop: '1.2rem' }}>
                  Este certificado se refiere únicamente al préstamo N.º {f.number}. No acredita que la persona no tenga otros préstamos u obligaciones con la cooperativa.
                  {refinanced && f.refinanced_by_number ? ` El saldo pasó al préstamo N.º ${f.refinanced_by_number}, que tiene sus propias cuotas.` : ''}
                </p>

                <div className="ld-verify">
                  <SealBars seed={f.seal.seed} />
                  <div>
                    <span className="ld-k">Sello de seguridad · certificado de finiquito</span>
                    <span className="ld-code">{f.seal.code}</span>
                    <p className="ld-note" style={{ margin: '.2rem 0 0' }}>
                      Documento emitido electrónicamente. El patrón de fondo, el marco, la roseta y las barras se generan a partir de este código, firmado por el sistema coopasaportes con una clave que no sale del servidor.
                      Quien reciba este certificado puede pedir a coopasaportes que compruebe el código: solo es válido mientras el préstamo siga cancelado en el sistema.
                    </p>
                  </div>
                </div>
                <Microtext text={`${f.number} ${f.seal.code} coopasaportes FINIQUITO ${amountInWords(f.principal)}`} />
                <MembretePie />
              </div>
            </article>
          </>
        );
      }}
    </Async>
  );
}

function Item({ k, v, wide, strong }: { k: string; v: string; wide?: boolean; strong?: boolean }) {
  return <div className={wide ? 'wide' : undefined}><dt>{k}</dt><dd>{strong ? <strong>{v}</strong> : v}</dd></div>;
}
