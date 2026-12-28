import { useState } from 'react';
import { PAYMENT_REPORT_KIND_LABELS, type PaymentReportKind, type PaymentReportView } from '@coopasaportes/contracts';
import { api } from '../../api/endpoints';
import { useAsync } from '../../lib/useAsync';
import { useSubmit } from '../../lib/useSubmit';
import { fieldError } from '../../lib/friendly';
import { formatDate, formatDateTime, formatMoney, label, parseDecimalInput, todayIso, toCents } from '../../lib/format';
import { href, navigate } from '../../lib/router';
import { Alert, Async, BackLink, Button, Empty, ErrorBox, LinkButton, PageHead } from '../../ui/basic';
import { ChoiceGroup } from '../../ui/ChoiceGroup';
import { SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Modal } from '../../ui/Modal';
import { ProofPicker, ProofView, type Proof } from '../../ui/ReceiptProof';
import { ReceiptSheet } from '../../ui/ReceiptSheet';
import { useToast } from '../../ui/Toast';
import { ReportStatusBadge, reportWhat } from '../PaymentReports';

/*
 * Portal del socio: reportar un pago que ya hizo (depósito o transferencia) subiendo el comprobante. No cambia ningún saldo:
 * queda «Pendiente de verificación» hasta que la cooperativa lo revisa. Todo sale de /api/me/* (el servidor decide de qué
 * socio es la cuenta; la URL no lleva su id).
 */

/** Sus pagos reportados: pendientes, aprobados (con su recibo) y rechazados (con el motivo). */
export function MyPayments() {
  const q = useAsync(() => api.myPaymentReports(), []);
  const [open, setOpen] = useState<PaymentReportView | null>(null);
  return (
    <>
      <BackLink href={href('/')}>Inicio</BackLink>
      <PageHead title="Mis pagos reportados" subtitle="Los pagos que usted reportó con su comprobante y si la cooperativa ya los verificó."
        actions={<LinkButton href={href('/my/payments/new')} variant="primary" size="lg" icon="plus">Reportar un pago</LinkButton>} />
      <Async state={q}>
        {(rows) => rows.length === 0
          ? <Empty title="Todavía no ha reportado pagos" icon="cash">Si hizo un depósito o una transferencia a la cooperativa, repórtelo aquí con la foto del comprobante.</Empty>
          : (
            <div className="stack tight">
              {rows.map((r) => (
                <button key={r.id} type="button" className="item-card" onClick={() => setOpen(r)} style={{ textAlign: 'left', width: '100%' }}>
                  <span className="ic-main">
                    <span className="ic-title">{reportWhat(r)} · {formatMoney(r.amount)}</span>
                    <span className="ic-sub">
                      Depósito del {formatDate(r.deposit_date)}
                      {r.status === 'APROBADO' && r.folio ? ` · Recibo ${r.folio}${r.receipt_total && toCents(r.receipt_total) !== toCents(r.amount) ? ` por ${formatMoney(r.receipt_total)}` : ''}` : ''}
                      {r.status === 'RECHAZADO' && r.decision ? ` · Motivo: ${r.decision.reason}` : ''}
                    </span>
                  </span>
                  <span className="ic-side"><ReportStatusBadge status={r.status} /></span>
                </button>
              ))}
            </div>
          )}
      </Async>
      {open && <MyReportModal report={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function MyReportModal({ report: r, onClose }: { report: PaymentReportView; onClose: () => void }) {
  const proof = useAsync(() => api.myPaymentReportProof(r.id), [r.id]);
  return (
    <Modal title={`${reportWhat(r)} · ${formatMoney(r.amount)}`} onClose={onClose} wide
      footer={<>{r.status === 'APROBADO' && r.decision?.receipt_id && <LinkButton variant="primary" icon="print" href={href(`/my/payments/receipt/${r.decision.receipt_id}`)}>Ver e imprimir mi recibo</LinkButton>}<Button onClick={onClose}>Cerrar</Button></>}>
      <div className="stack">
        {r.status === 'PENDIENTE' && <Alert tone="warn" title="Pendiente de verificación">La cooperativa está revisando su comprobante. Mientras tanto, este pago todavía no aparece en sus saldos.</Alert>}
        {r.status === 'APROBADO' && (
          <Alert tone="ok" title={`Verificado: recibo ${r.folio ?? ''}`}>
            Se registró {formatMoney(r.receipt_total)} con fecha {formatDate(r.receipt_date)}.{r.decision?.reason ? ` Nota de la cooperativa: ${r.decision.reason}` : ''}
          </Alert>
        )}
        {r.status === 'RECHAZADO' && (
          <Alert tone="danger" title="No se aceptó este pago">
            Motivo: {r.decision?.reason}. Si cree que es un error, comuníquese con la cooperativa o repórtelo de nuevo con el comprobante correcto.
          </Alert>
        )}
        <p className="muted small" style={{ margin: 0 }}>
          Depósito del {formatDate(r.deposit_date)}{r.reference ? ` · Referencia ${r.reference}` : ''} · Lo reportó el {formatDateTime(r.reported_at)}
        </p>
        {proof.error ? <ErrorBox error={proof.error} /> : proof.data ? <ProofView dataUrl={proof.data.data_url} alt="Comprobante que usted subió" /> : <span className="muted">Cargando…</span>}
      </div>
    </Modal>
  );
}

/**
 * Su recibo de un pago ya verificado, para verlo e imprimirlo. Es el mismo recibo oficial que registró la cooperativa, marcado
 * como «Copia del socio» (la impresión del socio no cuenta como original ni reimpresión de caja).
 */
export function MyReceipt({ id }: { id: string }) {
  const doc = useAsync(() => api.myReceiptDocument(id), [id]);
  return (
    <div className="receipt-page stack">
      <div className="row between no-print">
        <Button icon="back" onClick={() => navigate('/my/payments')}>Mis pagos reportados</Button>
        <Button variant="primary" size="lg" icon="print" disabled={!doc.data} onClick={() => window.print()}>Imprimir recibo</Button>
      </div>
      <Async state={doc}>{(d) => <div className="print-area"><ReceiptSheet doc={d} copy={1} copyText="Copia del socio" /></div>}</Async>
    </div>
  );
}

/** Reportar un pago: qué pagó, cuánto, cuándo y la foto o PDF del comprobante. */
export function ReportPayment({ initialKind, initialLoan }: { initialKind?: string | undefined; initialLoan?: string | undefined }) {
  const q = useAsync(async () => {
    const [account, settings] = await Promise.all([api.myAccount(), api.settingsGet()]);
    return { account, contribution: settings.contribution_amount };
  }, []);
  return (
    <>
      <BackLink href={href('/my/payments')}>Mis pagos reportados</BackLink>
      <PageHead title="Reportar un pago" subtitle="Para pagos que ya hizo por depósito o transferencia. La cooperativa lo revisa con su comprobante." />
      <Async state={q}>{({ account, contribution }) => <ReportForm account={account} contribution={contribution} initialKind={initialKind} initialLoan={initialLoan} />}</Async>
    </>
  );
}

function ReportForm({ account, contribution, initialKind, initialLoan }: {
  account: Awaited<ReturnType<typeof api.myAccount>>; contribution: string | null; initialKind?: string | undefined; initialLoan?: string | undefined;
}) {
  const toast = useToast();
  const live = account.loans.filter((l) => l.status === 'DESEMBOLSADO');
  const socio = account.member.kind === 'SOCIO';
  const kinds: PaymentReportKind[] = [...(live.length ? ['CUOTA', 'ABONO'] as const : []), ...(socio ? ['APORTACION'] as const : [])];
  const [kind, setKind] = useState<PaymentReportKind | ''>(kinds.includes(initialKind as PaymentReportKind) ? initialKind as PaymentReportKind : kinds.length === 1 ? kinds[0]! : '');
  const [loanId, setLoanId] = useState(live.some((l) => l.id === initialLoan) ? initialLoan! : live.length === 1 ? live[0]!.id : '');
  const loan = live.find((l) => l.id === loanId);
  const suggested = (k: PaymentReportKind | '', l = loan): string => {
    // Atrasado: lo que debe al mes en curso (con el interés de los meses sin pago); al día, la próxima cuota.
    if (k === 'CUOTA' && l) return l.arrears && toCents(l.arrears) > 0n ? l.arrears : l.next_due?.payment ?? '';
    if (k === 'APORTACION') return contribution ?? '';
    return '';
  };
  const [amount, setAmount] = useState(() => suggested(kind));
  const [date, setDate] = useState(todayIso());
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [proof, setProof] = useState<Proof | null>(null);
  const s = useSubmit();
  const isLoan = kind === 'CUOTA' || kind === 'ABONO';
  const cleanAmount = parseDecimalInput(amount);
  const ready = Boolean(kind && cleanAmount && Number(cleanAmount) > 0 && date && proof && (!isLoan || loan));

  if (kinds.length === 0) return <Alert tone="info" title="No tiene pagos que reportar">No tiene préstamos vigentes. Si cree que es un error, comuníquese con la cooperativa.</Alert>;

  async function send() {
    if (!ready || !kind || !proof || !cleanAmount) return;
    const out = await s.run((key) => api.myPaymentReport({
      kind, ...(isLoan ? { loan_id: loanId } : {}), amount: cleanAmount, deposit_date: date, reference: reference.trim(), note: note.trim(), proof_data_url: proof.dataUrl}, key));
    if (out) { toast.push('ok', 'Listo: su pago quedó pendiente de verificación. Le avisaremos aquí cuando la cooperativa lo revise.'); navigate('/my/payments'); }
  }

  return (
    <form className="stack" noValidate onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <ChoiceGroup label="¿Qué pagó?" value={kind} onChange={(v) => { const k = v as PaymentReportKind; setKind(k); setAmount(suggested(k)); }}
        options={kinds.map((k) => ({ value: k, label: PAYMENT_REPORT_KIND_LABELS[k], sub: k === 'CUOTA' ? 'La cuota del mes o lo atrasado' : k === 'ABONO' ? 'Un monto distinto a la cuota, para adelantar' : undefined }))} />
      {isLoan && (
        <SelectField label="Préstamo" required value={loanId} onChange={(v) => { setLoanId(v); setAmount(suggested(kind, live.find((l) => l.id === v))); }} placeholder="Escoja el préstamo"
          error={fieldError(s.error, 'loan_id')}
          options={live.map((l) => ({ value: l.id, label: `${l.number} · ${label(l.product_code)} · debe ${formatMoney(l.outstanding)}` }))} />
      )}
      {isLoan && loan && (
        <p className="muted small" style={{ margin: 0 }}>
          {loan.arrears && toCents(loan.arrears) > 0n ? `Para ponerse al día este mes: ${formatMoney(loan.arrears)}. ` : ''}
          {loan.oldest_due && loan.arrears && toCents(loan.arrears) > 0n ? `La cuota más vieja sin pagar venció el ${formatDate(loan.oldest_due.due_date)}. ` : ''}
          {loan.next_due ? `Próxima cuota: ${formatMoney(loan.next_due.payment)} el ${formatDate(loan.next_due.due_date)}. ` : ''}
          {loan.payoff ? `Para cancelarlo hoy: ${formatMoney(loan.payoff)}.` : ''}
        </p>
      )}
      <div className="form-grid">
        <TextField label="Monto que pagó" required prefix="L" inputMode="decimal" value={amount} onChange={setAmount}
          error={amount && !cleanAmount ? 'Escriba solo números, por ejemplo 500.00' : fieldError(s.error, 'amount')} />
        <TextField label="Fecha del depósito" required type="date" value={date} onChange={setDate} max={todayIso()} error={fieldError(s.error, 'deposit_date')} />
        <TextField label="Número de referencia o boleta" value={reference} onChange={setReference} maxLength={80} hint="Opcional. Ayuda a encontrar su depósito en el banco." />
      </div>
      <TextAreaField label="Nota para la cooperativa" value={note} onChange={setNote} hint="Opcional." />
      <ProofPicker value={proof} onChange={setProof} error={fieldError(s.error, 'proof_data_url')} />
      <Alert tone="info">Su pago quedará <strong>pendiente de verificación</strong>. No se suma a sus saldos hasta que la cooperativa lo revise con el banco.</Alert>
      {s.error && <ErrorBox error={s.error} />}
      <div className="form-actions"><Button type="submit" variant="primary" size="lg" icon="check" busy={s.pending} disabled={!ready}>Enviar para verificación</Button></div>
    </form>
  );
}
