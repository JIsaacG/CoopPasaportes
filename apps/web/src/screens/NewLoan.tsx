import { useEffect, useMemo, useState } from 'react';
import type { Member, ProductVersion } from '@coopasaportes/contracts';
import { api } from '../api/endpoints';
import { useAsync, useDebounced } from '../lib/useAsync';
import { useProductScope } from '../lib/scope';
import { focusFirstError } from '../lib/useFocus';
import { useSubmit } from '../lib/useSubmit';
import { fieldError } from '../lib/friendly';
import { previewSimulation } from '../lib/loanPreview';
import { formatDate, formatMoney, fromCents, fullName, label, parseDecimalInput, toCents, todayIso } from '../lib/format';
import { SelectField } from '../ui/Field';
import { navigate } from '../lib/router';
import { Alert, Async, Button, ErrorBox, Loading } from '../ui/basic';
import { ConfirmSentence } from '../ui/ConfirmSentence';
import { Disclosure } from '../ui/Disclosure';
import { TextField } from '../ui/Field';
import { PersonPicker } from '../ui/PersonPicker';
import { ProductSummary } from '../ui/ProductSummary';
import { LoanSentences, ScheduleTable } from '../ui/SimulationView';
import { Wizard } from '../ui/Wizard';

const STEPS = ['Persona', 'Tipo de préstamo', 'Monto y plazo', 'Resumen'];
const ORDER = ['NORMAL'];

export function NewLoan({ initialMember, refinance, productCode, requestId }: { initialMember?: string; refinance?: string; productCode?: string; requestId?: string }) {
  const products = useAsync(() => api.products(), []);
  // Petición del portal: la solicitud se arma con lo que pidió el socio y queda a su nombre.
  const requestQ = useAsync(async () => (requestId ? api.loanRequestGet(requestId) : null), [requestId]);
  const portal = requestQ.data ?? null;
  const lending = useAsync(() => api.lending().catch(() => null), []);
  const memberQ = useAsync(async () => (initialMember ? api.memberGet(initialMember) : null), [initialMember]);
  // Refinanciamiento: el préstamo nuevo cancela el anterior (saldo + interés completo del mes).
  const refi = useAsync(async () => {
    if (!refinance) return null;
    const [loan, quote] = await Promise.all([api.loanGet(refinance), api.loanPayoff(refinance, todayIso())]);
    return { loan, payoff: quote.total };
  }, [refinance]);
  const socios = useAsync(async () => (await api.members(undefined, 'ACTIVO')).filter((m) => (m.kind ?? 'SOCIO') === 'SOCIO'), []);
  const [guarantor, setGuarantor] = useState('');
  const [step, setStep] = useState(initialMember ? 1 : 0);
  const [member, setMember] = useState<Member | null>(null);
  const [productId, setProductId] = useState('');
  const [principal, setPrincipal] = useState('');
  const [inst, setInst] = useState('');
  const [purpose, setPurpose] = useState('');
  const [tried, setTried] = useState(false);
  const apply = useSubmit();

  const person = member ?? memberQ.data;
  // Una cuenta por producto solo ofrece sus productos (el servidor también lo exige).
  const { inScope } = useProductScope();
  const active = useMemo(
    () => (products.data ?? []).filter((p) => p.status === 'ACTIVE' && inScope(p.product_code)).sort((a, b) => ORDER.indexOf(a.product_code) - ORDER.indexOf(b.product_code)),
    [products.data],
  );
  const product: ProductVersion | undefined = active.find((p) => p.id === productId);
  // Si se pidió un tipo de préstamo (p. ej. reestructura por mora), se elige solo y se propone el monto a cancelar.
  useEffect(() => {
    if (!productCode || productId || !active.length || !refi.data && refinance) return;
    const p = active.find((x) => x.product_code === productCode);
    if (!p) return;
    setProductId(p.id);
    if (refi.data) { setPrincipal(refi.data.payoff); setInst(String(Math.min(12, p.maximum_installments ?? 12))); setPurpose(`Reestructura por mora del préstamo ${refi.data.loan.number}`); }
    if (initialMember) setStep(2);
  }, [productCode, productId, active, refi.data, refinance, initialMember]);
  // Con una petición, se elige su tipo de préstamo y se proponen su monto, su plazo y su motivo.
  useEffect(() => {
    if (!portal || productId || !active.length) return;
    const p = active.find((x) => x.product_code === portal.product_code);
    if (!p) return;
    setProductId(p.id);
    setPrincipal(portal.amount);
    if (p.repayment_frequency !== 'SINGLE') setInst(String(portal.installments));
    setPurpose(portal.purpose);
    setStep(2);
  }, [portal, productId, active]);
  const payoff = refi.data?.payoff ?? null;
  const needsGuarantor = (member ?? memberQ.data)?.kind === 'CLIENTE';
  const single = product?.repayment_frequency === 'SINGLE';
  const money = lending.data ?? null;
  const today = todayIso();

  const dec = parseDecimalInput(principal);
  const n = single ? 1 : Number.parseInt(inst, 10);
  const dPrincipal = useDebounced(principal, 200);
  const dInst = useDebounced(inst, 200);
  const quick = useMemo(() => {
    if (!product) return null;
    const pr = parseDecimalInput(dPrincipal);
    const k = single ? 1 : Number.parseInt(dInst, 10);
    if (!pr || Number(pr) <= 0 || !Number.isInteger(k) || k <= 0) return null;
    return previewSimulation(product, pr, single ? undefined : k, today);
  }, [product, dPrincipal, dInst, single, today]);

  /** Validación en palabras simples, junto a cada campo. */
  const errors = useMemo(() => {
    const e: { principal?: string; inst?: string; purpose?: string } = {};
    if (!product) return e;
    const min = product.minimum_principal, max = product.maximum_principal;
    if (!dec || Number(dec) <= 0) e.principal = 'Escriba cuánto dinero necesita, por ejemplo 10000.';
    else if ((min && Number(dec) < Number(min)) || (max && Number(dec) > Number(max))) e.principal = `Con este tipo de préstamo puede pedir de ${formatMoney(min)} a ${formatMoney(max)}.`;
    if (!single) {
      const a = product.minimum_installments, b = product.maximum_installments;
      if (!/^\d+$/.test(inst.trim()) || n <= 0) e.inst = 'Escriba en cuántos meses lo pagará, por ejemplo 12.';
      else if ((a && n < a) || (b && n > b)) e.inst = `Con este tipo de préstamo puede pagar de ${a} a ${b} meses.`;
    }
    if (purpose.trim().length < 2) e.purpose = 'Cuéntenos en pocas palabras para qué necesita el dinero.';
    if (payoff && dec && toCents(dec) < toCents(payoff)) e.principal = `Para cancelar el préstamo anterior el monto debe ser al menos ${formatMoney(payoff)}.`;
    if (portal && dec && toCents(dec) > toCents(portal.amount)) e.principal = `El socio pidió ${formatMoney(portal.amount)}: puede registrar menos, no más.`;
    return e;
  }, [product, dec, n, inst, single, purpose, payoff, portal]);
  const guarantorError = needsGuarantor && !guarantor ? 'Quien no es socio necesita un socio aval que firme.' : undefined;
  const valid = Object.keys(errors).length === 0 && !guarantorError;

  // Paso 4: el cálculo oficial lo hace el servidor.
  const official = useAsync(async () => {
    if (step !== 3 || !product || !dec) return null;
    return api.simulate({ product_id: product.id, principal: dec, installments: single ? undefined : n, disbursement_date: today });
  }, [step, product?.id, dec, n, single]);

  async function send() {
    if (!person || !product || !dec) return;
    const body = {
      product_id: product.id, member_id: person.id, principal: dec, installments: single ? undefined : n, disbursement_date: today, purpose: purpose.trim(),
      ...(needsGuarantor && guarantor ? { guarantor_member_id: guarantor } : {}), ...(refinance ? { refinance_loan_ids: [refinance] } : {}),
      ...(portal ? { loan_request_id: portal.id } : {})};
    const loan = await apply.run((key) => api.loanApply(body, key), JSON.stringify(body));
    // Al confirmar, se abre el documento imprimible con el sello de seguridad.
    if (loan) navigate(`/loans/${loan.id}/print?event=solicitud`);
  }

  if (initialMember && !member && (memberQ.loading || memberQ.error || !memberQ.data)) {
    return memberQ.error ? <ErrorBox error={memberQ.error} onRetry={memberQ.reload} /> : <Loading />;
  }
  if (requestId && (requestQ.loading || requestQ.error || !portal)) {
    return requestQ.error ? <ErrorBox error={requestQ.error} onRetry={requestQ.reload} /> : <Loading />;
  }
  if (portal && portal.status !== 'PENDIENTE') {
    return <Alert tone="info" title="Esta petición ya se respondió">{portal.status === 'REGISTRADA' ? `Se registró como la solicitud ${portal.loan_number ?? ''}.` : `Se rechazó: ${portal.decision?.reason ?? ''}.`}</Alert>;
  }
  const portalNote = portal ? (
    <Alert tone="info" title={`Petición del portal de ${portal.member_name}`}>
      Pidió {formatMoney(portal.amount)}{portal.installments > 1 ? ` en ${portal.installments} meses` : ''} para: {portal.purpose}.{portal.note ? ` Nota: ${portal.note}.` : ''} Puede
      registrar menos de lo pedido, no más. La solicitud queda a nombre del socio, así usted la puede aprobar después.
    </Alert>
  ) : null;

  if (step === 0 || !person) {
    return (
      <Wizard name="Nueva solicitud de préstamo" steps={STEPS} step={0} title="¿A quién se le presta?" help="Busque a la persona y toque su nombre." onBack={() => navigate('/')}>
        <PersonPicker onPick={(m) => { setMember(m); setStep(1); }} />
      </Wizard>
    );
  }

  if (step === 1) {
    return (
      <Wizard name="Nueva solicitud de préstamo" steps={STEPS} step={1} title="¿Qué tipo de préstamo quiere?" help={<>Préstamo para <strong>{fullName(person)}</strong>. Toque el tipo de préstamo que desea.</>} onBack={() => setStep(0)}>
        <Async state={products}>
          {() => active.length === 0 ? (
            <Alert tone="warn" title="No hay tipos de préstamo en uso">Configure la tasa y los gastos en «Más opciones», «Tasas y gastos de préstamos».</Alert>
          ) : (
            <div className="stack">
              {money && (
                <p style={{ margin: 0, fontSize: '1.1rem', color: toCents(money.available_after_committed) <= 0n ? 'var(--danger)' : undefined }}>
                  <strong>Dinero disponible para prestar en caja y bancos:</strong> {formatMoney(money.available_after_committed)}
                  {toCents(money.committed) > 0n && <span className="muted"> (ya descontado {formatMoney(money.committed)} aprobado sin entregar)</span>}
                </p>
              )}
              {active.map((p) => (
                <article key={p.id} className="card stack tight" aria-label={p.name}>
                  <h2 style={{ margin: 0 }}>{p.name}</h2>
                  <ProductSummary product={p} />
                  <div><Button size="lg" icon="forward" onClick={() => { setProductId(p.id); setInst(''); setStep(2); }} aria-label={`Elegir: ${p.name}`}>Elegir este préstamo</Button></div>
                </article>
              ))}
            </div>
          )}
        </Async>
      </Wizard>
    );
  }

  if (step === 2 && product) {
    const cuota = quick?.sim?.rows[0]?.payment;
    return (
      <Wizard name="Nueva solicitud de préstamo" steps={STEPS} step={2} title="¿Cuánto necesita y en cuántos meses?" help={<>{product.name} para <strong>{fullName(person)}</strong>.</>} onBack={() => setStep(1)}
        primary={<Button variant="primary" size="lg" icon="forward" onClick={() => { setTried(true); if (valid) setStep(3); else focusFirstError(); }}>Continuar</Button>}>
        <form className="stack" noValidate onSubmit={(e) => { e.preventDefault(); setTried(true); if (valid) setStep(3); else focusFirstError(); }}>
          {portalNote}
          {(() => {
            if (!money || !dec || Number(dec) <= 0 || toCents(dec) <= toCents(money.available_after_committed)) return null;
            return (
              <Alert tone="warn" title="Ahora no hay suficiente dinero para este préstamo">
                Hay {formatMoney(money.available_after_committed)} disponibles en caja y bancos. Puede enviar la solicitud, pero el dinero solo se podrá entregar cuando entren más aportes o pagos.
              </Alert>
            );
          })()}
          <TextField className="big-input" label="¿Cuánto dinero necesita?" required prefix="L" inputMode="decimal" value={principal} onChange={setPrincipal} autoFocus
            error={tried || principal ? errors.principal : undefined}
            hint={`Puede pedir de ${formatMoney(product.minimum_principal)} a ${formatMoney(product.maximum_principal)}.`} />
          {single ? (
            <Alert tone="info" title="Se paga en un solo pago">Este préstamo se paga completo en una sola fecha, al terminar la campaña.</Alert>
          ) : (
            <TextField className="big-input" label="¿En cuántos meses lo pagará?" required suffix="meses" inputMode="numeric" value={inst} onChange={setInst}
              error={tried || inst ? errors.inst : undefined} hint={`Puede pagar de ${product.minimum_installments} a ${product.maximum_installments} meses.`} />
          )}
          <TextField label="¿Para qué necesita el dinero?" required value={purpose} onChange={setPurpose} error={tried ? errors.purpose : undefined} placeholder="Por ejemplo: arreglar el techo de la casa" />
          {refi.data && payoff && (
            <Alert tone="info" title={`Refinancia el préstamo ${refi.data.loan.number}`}>
              {formatMoney(payoff)} del monto cancelan ese préstamo (saldo + interés completo del mes en curso).
              {dec && toCents(dec) >= toCents(payoff) && <> Recibirá en efectivo <strong>{formatMoney(fromCents(toCents(dec) - toCents(payoff)))}</strong>.</>}
            </Alert>
          )}
          {needsGuarantor && (
            <SelectField label="Socio aval (debe firmar el pagaré)" required value={guarantor} onChange={setGuarantor} error={tried ? guarantorError : undefined}
              placeholder="Escoja al socio que respalda" options={(socios.data ?? []).map((m) => ({ value: m.id, label: `${fullName(m)} (${m.code})` }))}
              hint="Regla de la asamblea: hasta L 50,000 para quien no es socio, sin pasar del 60 % de los ahorros del aval." />
          )}
          {cuota && !errors.principal && !errors.inst ? (
            <div className="preview-box" aria-live="polite">
              {single ? <>Pagaría <strong>{formatMoney(cuota)}</strong> en un solo pago.</> : <>Pagaría aproximadamente <strong>{formatMoney(cuota)}</strong> cada mes.</>} En el siguiente paso verá el resumen completo.
            </div>
          ) : quick?.error ? <div className="preview-box warn" aria-live="polite">{quick.error}</div> : null}
        </form>
      </Wizard>
    );
  }

  // Paso 4: resumen
  const sim = official.data;
  return (
    <Wizard name="Nueva solicitud de préstamo" steps={STEPS} step={3} title="Revise y envíe la solicitud" help="Estas son las condiciones. Si todo está bien, envíe la solicitud."
      onBack={() => { apply.clearError(); setStep(2); }}
      primary={<Button variant="success" size="lg" icon="check" busy={apply.pending} disabled={!sim || apply.pending} onClick={() => void send()}>Enviar solicitud</Button>}>
      <div className="stack">
        {portalNote}
        {official.loading && <Loading lines={3} />}
        {official.error && <ErrorBox error={official.error} onRetry={official.reload} />}
        {sim && product && (
          <>
            <div className="card"><LoanSentences sim={sim} /></div>
            <Disclosure title="Ver tabla de pagos"><ScheduleTable rows={sim.rows} /></Disclosure>
            <ConfirmSentence extra={<>Para: {purpose.trim()}</>}>
              Va a enviar la solicitud de un préstamo {label(product.product_code)} de {formatMoney(sim.principal)} para {fullName(person)}{refi.data ? `, que cancela el préstamo ${refi.data.loan.number}` : ''}.
            </ConfirmSentence>
          </>
        )}
        {apply.error && <ErrorBox error={apply.error} />}
        {fieldError(apply.error, 'principal') && <Alert tone="warn">{fieldError(apply.error, 'principal')} Vuelva atrás para corregirlo.</Alert>}
        <p className="muted" style={{ margin: 0 }}>Fecha de hoy: {formatDate(today)}. Al enviarla, la solicitud queda esperando una decisión.</p>
      </div>
    </Wizard>
  );
}
