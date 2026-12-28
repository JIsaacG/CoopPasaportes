import { useState } from 'react';
import { PAYMENT_REPORT_KIND_LABELS, PRODUCT_AREAS, type PaymentReportGroup, type PaymentReportStatus, type PaymentReportView } from '@coopasaportes/contracts';
import { api } from '../api/endpoints';
import { useAuth } from '../auth';
import { useAsync } from '../lib/useAsync';
import { useSubmit } from '../lib/useSubmit';
import { fieldError } from '../lib/friendly';
import { formatDate, formatDateTime, formatMoney, parseDecimalInput, todayIso } from '../lib/format';
import { href, navigate } from '../lib/router';
import { Alert, Async, BackLink, Badge, Button, Empty, ErrorBox, LinkButton, PageHead, SummaryLine } from '../ui/basic';
import { TextAreaField, TextField } from '../ui/Field';
import { ChipFilter } from '../ui/ListFilters';
import { Modal } from '../ui/Modal';
import { ProofView } from '../ui/ReceiptProof';
import { Table } from '../ui/Table';
import { useToast } from '../ui/Toast';

const AREA_LABEL = Object.fromEntries(PRODUCT_AREAS.map((a) => [a.id, a.label])) as Record<string, string>;
const STATUS_TEXT: Record<PaymentReportStatus, string> = { PENDIENTE: 'Pendiente de verificación', APROBADO: 'Aprobado', RECHAZADO: 'Rechazado' };
const STATUS_TONE = { PENDIENTE: 'warn', APROBADO: 'ok', RECHAZADO: 'danger' } as const;

export function ReportStatusBadge({ status }: { status: PaymentReportStatus }) {
  return <Badge tone={STATUS_TONE[status]}>{STATUS_TEXT[status]}</Badge>;
}

/** Qué pagó: «Cuota de préstamo PR-2026-0001», «Aportación mensual»… */
export const reportWhat = (r: PaymentReportView): string => `${PAYMENT_REPORT_KIND_LABELS[r.kind]}${r.loan_number ? ` ${r.loan_number}` : ''}`;

/** Créditos ve solo cuotas y abonos; Ahorro, solo aportaciones y aportaciones. */
const GROUP_TEXT: Record<PaymentReportGroup, { title: string; what: string; empty: string }> = {
  CREDITO: { title: 'Pagos de créditos por verificar', what: 'Cuotas y abonos a préstamos', empty: 'Cuando un socio reporte una cuota o un abono desde su portal, aparecerá aquí.' },
  AHORRO: { title: 'Pagos de ahorro por verificar', what: 'Aportaciones y depósitos de aportaciones', empty: 'Cuando un socio reporte una aportación o un depósito aportaciones desde su portal, aparecerá aquí.' }};

/**
 * Pagos por verificar: lo que los socios reportaron desde su portal con su comprobante. Créditos y Ahorro tienen cada uno su
 * bandeja, y cada cuenta ve solo los de los productos que opera (lo decide el servidor). Aprobar registra el recibo oficial y
 * abre ese recibo para imprimirlo (como al cobrar en caja); rechazar le muestra el motivo al socio.
 */
export function PaymentReports({ group }: { group: PaymentReportGroup }) {
  const [status, setStatus] = useState<PaymentReportStatus | 'TODOS'>('PENDIENTE');
  const q = useAsync(() => api.paymentReports(status, group), [status, group]);
  const [open, setOpen] = useState<PaymentReportView | null>(null);
  const text = GROUP_TEXT[group];
  return (
    <>
      <BackLink href={href('/')}>Panel de control</BackLink>
      <PageHead title={text.title} subtitle={`${text.what} que los socios reportaron desde su portal, con su comprobante. No cuentan en ningún saldo hasta que usted los aprueba.`} />
      <div className="stack">
        <ChipFilter label="Mostrar" value={status} onChange={setStatus}
          options={[['PENDIENTE', 'Por verificar'], ['APROBADO', 'Aprobados'], ['RECHAZADO', 'Rechazados'], ['TODOS', 'Todos']]} />
        <Async state={q}>
          {(rows) => rows.length === 0
            ? <Empty title={status === 'PENDIENTE' ? 'No hay pagos por verificar' : 'No hay pagos en esta lista'} icon="check">
                {status === 'PENDIENTE' ? text.empty : null}
              </Empty>
            : (
              <>
                {status === 'PENDIENTE' && (
                  <Alert tone="warn" title={`${rows.length} ${rows.length === 1 ? 'pago espera' : 'pagos esperan'} verificación: ${formatMoney(rows.reduce((s, r) => s + Number(r.amount), 0).toFixed(2))}`}>
                    Revise cada comprobante contra el banco antes de aprobarlo. El más antiguo va primero.
                  </Alert>
                )}
                <Table caption="Pagos reportados desde el portal" rows={rows} rowKey={(r) => r.id} columns={[
                  { key: 's', header: 'Socio', render: (r) => <a href={href(`/members/${r.member_id}`)}>{r.member_code} · {r.member_name}</a> },
                  { key: 'q', header: 'Qué pagó', render: (r) => <>{reportWhat(r)}<div className="muted small">{AREA_LABEL[r.area]}</div></> },
                  { key: 'm', header: 'Monto', numeric: true, render: (r) => <strong>{formatMoney(r.amount)}</strong> },
                  { key: 'd', header: 'Depósito', render: (r) => <span style={{ whiteSpace: 'nowrap' }}>{formatDate(r.deposit_date)}</span> },
                  { key: 'e', header: 'Estado', render: (r) => <><ReportStatusBadge status={r.status} />{r.folio && <div className="small">{r.decision?.receipt_id ? <a href={href(`/receipts/${r.decision.receipt_id}`)}>Recibo {r.folio}</a> : `Recibo ${r.folio}`}</div>}</> },
                  { key: 'a', header: '', render: (r) => <Button size="sm" variant={r.status === 'PENDIENTE' ? 'primary' : 'default'} onClick={() => setOpen(r)}>{r.status === 'PENDIENTE' ? 'Revisar' : 'Ver'}</Button> }]} />
              </>
            )}
        </Async>
      </div>
      {open && <ReviewModal report={open} onClose={() => setOpen(null)} onDone={() => { setOpen(null); q.reload(); }} />}
    </>
  );
}

function ReviewModal({ report: r, onClose, onDone }: { report: PaymentReportView; onClose: () => void; onDone: () => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const proof = useAsync(() => api.paymentReportProof(r.id), [r.id]);
  const target = useAsync(async () => {
    const [s, accounts] = await Promise.all([api.settingsGet(), api.accounts()]);
    const id = s.portal_accounts?.[r.area];
    return accounts.find((a) => a.id === id) ?? null;
  }, [r.area]);
  const [mode, setMode] = useState<'ver' | 'rechazar'>('ver');
  const [amount, setAmount] = useState(r.amount);
  const [date, setDate] = useState(r.deposit_date);
  const [reason, setReason] = useState('');
  const s = useSubmit();
  const pending = r.status === 'PENDIENTE' && can('receipts.write');
  const cleanAmount = parseDecimalInput(amount);
  const corrected = cleanAmount !== null && (Number(cleanAmount) !== Number(r.amount) || date !== r.deposit_date);

  async function approve() {
    if (!cleanAmount) return;
    const out = await s.run((key) => api.paymentReportDecide(r.id, { decision: 'APROBAR', reason: reason.trim(), ...(corrected ? { amount: cleanAmount, deposit_date: date } : {}) }, key));
    if (!out) return;
    toast.push('ok', `Aprobado: se registró el recibo ${out.folio ?? ''} de ${formatMoney(out.receipt_total)}. Imprímalo para entregarlo.`);
    // Igual que al cobrar en caja: se abre el recibo para imprimirlo (cada impresión queda en la bitácora).
    if (out.decision?.receipt_id) navigate(`/receipts/${out.decision.receipt_id}`);
    else onDone();
  }
  async function reject() {
    const out = await s.run((key) => api.paymentReportDecide(r.id, { decision: 'RECHAZAR', reason: reason.trim() }, key));
    if (out) { toast.push('ok', 'Rechazado: el socio verá el motivo en su portal.'); onDone(); }
  }

  const receiptId = r.decision?.receipt_id ?? null;
  const footer = !pending
    ? <>{receiptId && <LinkButton variant="primary" icon="print" href={href(`/receipts/${receiptId}`)}>Ver e imprimir el recibo</LinkButton>}<Button onClick={onClose}>Cerrar</Button></>
    : mode === 'rechazar'
    ? <><Button variant="danger" busy={s.pending} disabled={reason.trim().length < 3} onClick={() => void reject()}>Rechazar el pago</Button><Button onClick={() => { setMode('ver'); setReason(''); }}>Volver</Button></>
    : <><Button variant="success" icon="check" busy={s.pending} disabled={!cleanAmount || !target.data || (corrected && reason.trim().length < 3)} onClick={() => void approve()}>Aprobar y registrar el recibo</Button>
      <Button variant="danger" onClick={() => { setMode('rechazar'); setReason(''); }}>Rechazar</Button><Button onClick={onClose}>Cerrar</Button></>;

  return (
    <Modal title={`${reportWhat(r)} · ${r.member_code}`} onClose={onClose} wide busy={s.pending} footer={footer}>
      <div className="stack">
        <div className="card stack tight">
          <SummaryLine label="Socio">{r.member_code} · {r.member_name}</SummaryLine>
          <SummaryLine label="Qué pagó">{reportWhat(r)} ({AREA_LABEL[r.area]})</SummaryLine>
          <SummaryLine label="Monto reportado"><strong>{formatMoney(r.amount)}</strong></SummaryLine>
          <SummaryLine label="Fecha del depósito">{formatDate(r.deposit_date)}</SummaryLine>
          {r.reference && <SummaryLine label="Referencia del banco">{r.reference}</SummaryLine>}
          {r.note && <SummaryLine label="Nota del socio">{r.note}</SummaryLine>}
          <SummaryLine label="Lo reportó">{formatDateTime(r.reported_at)}</SummaryLine>
          <SummaryLine label="Estado"><ReportStatusBadge status={r.status} /></SummaryLine>
          {r.decision && <SummaryLine label={r.status === 'APROBADO' ? 'Aprobó' : 'Rechazó'}>{r.decided_by_name ?? '—'} el {formatDateTime(r.decision.at)}</SummaryLine>}
          {r.folio && <SummaryLine label="Recibo">{r.folio} · {formatMoney(r.receipt_total)} del {formatDate(r.receipt_date)}</SummaryLine>}
          {r.decision?.reason && <SummaryLine label={r.status === 'APROBADO' ? 'Corrección' : 'Motivo'}>{r.decision.reason}</SummaryLine>}
        </div>
        <section className="stack tight" aria-label="Comprobante">
          <h3 style={{ margin: 0 }}>Comprobante que subió el socio</h3>
          {proof.error ? <ErrorBox error={proof.error} /> : proof.data ? <ProofView dataUrl={proof.data.data_url} alt={`Comprobante del pago reportado por ${r.member_name}`} /> : <span className="muted">Cargando…</span>}
        </section>
        {pending && mode === 'ver' && (
          <section className="stack tight" aria-label="Aprobar">
            {target.data
              ? <Alert tone="info" title={`Al aprobarlo entra a la cuenta: ${target.data.name}`}>Se registra el recibo oficial con este comprobante, que pasa a la carpeta del producto, y se abre el recibo para imprimirlo.</Alert>
              : target.loading ? null
                : <Alert tone="warn" title="Falta la cuenta de este producto">Gerencia debe indicar en Ajustes generales a qué cuenta entran los pagos del portal de {AREA_LABEL[r.area]}.</Alert>}
            <p className="muted small" style={{ margin: 0 }}>Si el comprobante dice otro monto u otra fecha, corríjalos aquí y escriba el motivo (el socio lo verá).</p>
            <div className="row">
              <TextField label="Monto a registrar" value={amount} onChange={setAmount} inputMode="decimal" prefix="L" error={fieldError(s.error, 'amount')} />
              <TextField label="Fecha del depósito" type="date" value={date} onChange={setDate} max={todayIso()} error={fieldError(s.error, 'deposit_date')} />
            </div>
            {corrected && <TextAreaField label="Motivo de la corrección" required value={reason} onChange={setReason} error={fieldError(s.error, 'reason')} />}
          </section>
        )}
        {pending && mode === 'rechazar' && (
          <TextAreaField label="Motivo del rechazo (el socio lo verá)" required value={reason} onChange={setReason}
            hint="Por ejemplo: «El depósito no aparece en el banco» o «El comprobante no se lee»." error={fieldError(s.error, 'reason')} />
        )}
        {s.error && <ErrorBox error={s.error} />}
      </div>
    </Modal>
  );
}
