import { useState } from 'react';
import type { LoanRequestStatus, LoanRequestView, SelfLoanProduct } from '@coopasaportes/contracts';
import { api } from '../../api/endpoints';
import { useAsync, useDebounced } from '../../lib/useAsync';
import { useSubmit } from '../../lib/useSubmit';
import { fieldError } from '../../lib/friendly';
import { formatDate, formatDateTime, formatMoney, parseDecimalInput } from '../../lib/format';
import { href, navigate } from '../../lib/router';
import { Alert, Async, BackLink, Badge, Button, Empty, ErrorBox, LinkButton, PageHead } from '../../ui/basic';
import { ChoiceGroup } from '../../ui/ChoiceGroup';
import { TextAreaField, TextField } from '../../ui/Field';
import { Disclosure } from '../../ui/Disclosure';
import { ScheduleTable } from '../../ui/SimulationView';
import { useToast } from '../../ui/Toast';

/*
 * Portal del socio: pedir un préstamo. La petición no es la solicitud: no reserva dinero ni cambia saldos. La revisa la
 * administración de ese préstamo, que la registra como solicitud (y entonces aparece en «Mis préstamos») o la rechaza con un
 * motivo que el socio ve aquí. Todo sale de /api/me/* (el servidor decide de qué socio es la cuenta).
 */

const STATUS_TEXT: Record<LoanRequestStatus, string> = { PENDIENTE: 'En revisión', REGISTRADA: 'En trámite', RECHAZADA: 'No aprobada' };
const STATUS_TONE = { PENDIENTE: 'warn', REGISTRADA: 'ok', RECHAZADA: 'danger' } as const;

export function LoanRequestBadge({ status }: { status: LoanRequestStatus }) {
  return <Badge tone={STATUS_TONE[status]}>{STATUS_TEXT[status]}</Badge>;
}

/** Sus peticiones: en revisión, en trámite (con su préstamo) y no aprobadas (con el motivo). */
export function MyLoanRequests() {
  const q = useAsync(() => api.myLoanRequests(), []);
  return (
    <>
      <BackLink href={href('/')}>Inicio</BackLink>
      <PageHead title="Mis peticiones de préstamo" subtitle="Los préstamos que usted pidió desde aquí y lo que respondió la cooperativa."
        actions={<LinkButton href={href('/my/requests/new')} variant="primary" size="lg" icon="plus">Pedir un préstamo</LinkButton>} />
      <Async state={q}>
        {(rows) => rows.length === 0
          ? <Empty title="Todavía no ha pedido préstamos" icon="document">Si necesita un préstamo, pídalo aquí: la cooperativa revisa su petición y le responde.</Empty>
          : <div className="stack tight">{rows.map((r) => <RequestCard key={r.id} r={r} />)}</div>}
      </Async>
    </>
  );
}

function RequestCard({ r }: { r: LoanRequestView }) {
  return (
    <article className="card stack tight" aria-label={`${r.product_name} por ${formatMoney(r.amount)}`}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <strong>{r.product_name} · {formatMoney(r.amount)}{r.installments > 1 ? ` en ${r.installments} meses` : ''}</strong>
        <LoanRequestBadge status={r.status} />
      </div>
      <span className="muted small">Para: {r.purpose} · La pidió el {formatDateTime(r.requested_at)}</span>
      {r.status === 'PENDIENTE' && <Alert tone="info">La cooperativa está revisando su petición. Si necesita algún documento, le avisarán.</Alert>}
      {r.status === 'REGISTRADA' && (
        <Alert tone="ok" title={`Se registró como la solicitud ${r.loan_number ?? ''}`}>
          Ya está en «Mis préstamos». La tabla de pagos queda fija cuando se aprueba.
          {r.decision?.loan_id && <div style={{ marginTop: '.5rem' }}><LinkButton href={href(`/my/loans/${r.decision.loan_id}`)} size="sm" icon="forward">Ver el préstamo</LinkButton></div>}
        </Alert>
      )}
      {r.status === 'RECHAZADA' && (
        <Alert tone="danger" title="No se aprobó esta petición">
          Motivo: {r.decision?.reason}. Si tiene dudas, comuníquese con la cooperativa. Puede volver a pedir cuando quiera.
        </Alert>
      )}
    </article>
  );
}

/** Pedir un préstamo: tipo, monto, plazo y para qué; muestra la cuota aproximada antes de enviar. */
export function RequestLoan() {
  const q = useAsync(() => api.myLoanProducts(), []);
  return (
    <>
      <BackLink href={href('/my/requests')}>Mis peticiones de préstamo</BackLink>
      <PageHead title="Pedir un préstamo" subtitle="La cooperativa revisa su petición y le responde aquí. Pedirlo no lo compromete a nada todavía." />
      <Async state={q}>
        {(products) => products.length === 0
          ? <Alert tone="info" title="Ahora no hay préstamos disponibles">Comuníquese con la cooperativa para saber cuándo abren.</Alert>
          : <RequestForm products={products} />}
      </Async>
    </>
  );
}

function RequestForm({ products }: { products: SelfLoanProduct[] }) {
  const toast = useToast();
  const [productId, setProductId] = useState(products.length === 1 ? products[0]!.id : '');
  const product = products.find((p) => p.id === productId);
  const [amount, setAmount] = useState('');
  const [inst, setInst] = useState('');
  const [purpose, setPurpose] = useState('');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const s = useSubmit();

  const clean = parseDecimalInput(amount);
  const n = product?.single_payment ? undefined : Number.parseInt(inst, 10);
  const errors: { amount?: string; inst?: string; purpose?: string } = {};
  if (product) {
    const min = product.minimum_principal, max = product.maximum_principal;
    if (!clean || Number(clean) <= 0) errors.amount = 'Escriba cuánto dinero necesita, por ejemplo 10000.';
    else if ((min && Number(clean) < Number(min)) || (max && Number(clean) > Number(max))) errors.amount = `Con este préstamo puede pedir de ${formatMoney(min)} a ${formatMoney(max)}.`;
    if (!product.single_payment) {
      const a = product.minimum_installments, b = product.maximum_installments;
      if (!/^\d+$/.test(inst.trim()) || !n) errors.inst = 'Escriba en cuántos meses lo pagaría, por ejemplo 12.';
      else if ((a && n < a) || (b && n > b)) errors.inst = `Con este préstamo puede pagar de ${a} a ${b} meses.`;
    }
  }
  if (purpose.trim().length < 3) errors.purpose = 'Cuéntenos en pocas palabras para qué necesita el dinero.';
  const valid = Boolean(product) && Object.keys(errors).length === 0;

  // Cuota aproximada (cálculo del servidor con la fecha de hoy), solo con monto y plazo válidos.
  const dAmount = useDebounced(clean ?? '', 300);
  const dInst = useDebounced(n, 300);
  const sim = useAsync(async () => {
    if (!product || !dAmount || errors.amount || errors.inst) return null;
    return api.myLoanSimulate({ product_id: product.id, amount: dAmount, ...(dInst ? { installments: dInst } : {}) });
  }, [product?.id, dAmount, dInst]);
  const cuota = sim.data?.rows[0]?.payment;

  async function send() {
    setTried(true);
    if (!valid || !product || !clean) return;
    const out = await s.run((key) => api.myLoanRequest({ product_id: product.id, amount: clean, ...(n ? { installments: n } : {}), purpose: purpose.trim(), note: note.trim() }, key));
    if (out) { toast.push('ok', 'Listo: su petición llegó a la cooperativa. Le responderán aquí, en «Mis peticiones de préstamo».'); navigate('/my/requests'); }
  }

  return (
    <form className="stack" noValidate onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <ChoiceGroup label="¿Qué préstamo necesita?" value={productId} onChange={(v) => { setProductId(v); setInst(''); }}
        options={products.map((p) => ({
          value: p.id, label: p.name,
          sub: `${formatMoney(p.minimum_principal)} a ${formatMoney(p.maximum_principal)}${p.single_payment ? ', en un solo pago' : `, de ${p.minimum_installments} a ${p.maximum_installments} meses`}`}))} />
      {product && (
        <>
          <div className="form-grid">
            <TextField label="¿Cuánto necesita?" required prefix="L" inputMode="decimal" value={amount} onChange={setAmount}
              error={(tried || amount ? errors.amount : undefined) ?? fieldError(s.error, 'amount')} />
            {!product.single_payment && (
              <TextField label="¿En cuántos meses lo pagaría?" required suffix="meses" inputMode="numeric" value={inst} onChange={setInst}
                error={(tried || inst ? errors.inst : undefined) ?? fieldError(s.error, 'installments')} />
            )}
          </div>
          <TextField label="¿Para qué lo necesita?" required value={purpose} onChange={setPurpose} maxLength={300}
            error={tried ? errors.purpose : undefined} placeholder="Por ejemplo: arreglar el techo de la casa" />
          <TextAreaField label="Nota para la cooperativa" value={note} onChange={setNote} hint="Opcional. Por ejemplo, para cuándo lo necesita." />
          {cuota && (
            <div className="preview-box" aria-live="polite">
              {product.single_payment ? <>Pagaría aproximadamente <strong>{formatMoney(cuota)}</strong> en un solo pago, el {formatDate(sim.data!.rows[0]!.due_date)}.</>
                : <>Pagaría aproximadamente <strong>{formatMoney(cuota)}</strong> cada mes.</>} Es un cálculo con la fecha de hoy: la cuota definitiva queda fija cuando se aprueba.
            </div>
          )}
          {sim.data && <Disclosure title="Ver la tabla de pagos aproximada"><ScheduleTable rows={sim.data.rows} /></Disclosure>}
          {sim.error && <div className="preview-box warn" aria-live="polite">{sim.error.message}</div>}
        </>
      )}
      <Alert tone="info">Su petición llega a la administración de ese préstamo. Revisan sus aportaciones y su garantía y le responden aquí.</Alert>
      {s.error && <ErrorBox error={s.error} />}
      <div className="form-actions"><Button type="submit" variant="primary" size="lg" icon="check" busy={s.pending} disabled={!product || s.pending}>Enviar mi petición</Button></div>
    </form>
  );
}
