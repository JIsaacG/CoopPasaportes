import { useState } from 'react';
import type { LoanRequestStatus, LoanRequestView } from '@coopasaportes/contracts';
import { api } from '../api/endpoints';
import { useAuth } from '../auth';
import { useAsync } from '../lib/useAsync';
import { useSubmit } from '../lib/useSubmit';
import { fieldError } from '../lib/friendly';
import { formatDateTime, formatMoney } from '../lib/format';
import { href } from '../lib/router';
import { Alert, Async, BackLink, Button, Empty, ErrorBox, LinkButton, PageHead } from '../ui/basic';
import { TextAreaField } from '../ui/Field';
import { ChipFilter } from '../ui/ListFilters';
import { Modal } from '../ui/Modal';
import { useToast } from '../ui/Toast';
import { LoanRequestBadge } from './portal/MyLoanRequests';

/**
 * Peticiones de préstamo que los socios hicieron desde su portal. Cada cuenta ve solo las de los productos que opera (lo decide
 * el servidor). «Preparar la solicitud» abre la solicitud con los datos de la petición: queda a nombre del socio, así la
 * administración del producto la puede aprobar después. «Rechazar» le muestra el motivo al socio.
 */
export function LoanRequests() {
  const { can } = useAuth();
  const [status, setStatus] = useState<LoanRequestStatus | 'TODAS'>('PENDIENTE');
  const q = useAsync(() => api.loanRequests(status), [status]);
  const [rejecting, setRejecting] = useState<LoanRequestView | null>(null);
  return (
    <>
      <BackLink href={href('/')}>Panel de control</BackLink>
      <PageHead title="Peticiones de préstamo del portal" subtitle="Lo que los socios pidieron desde su portal. No es una solicitud hasta que usted la prepara; no reserva dinero ni garantía." />
      <div className="stack">
        <ChipFilter label="Mostrar" value={status} onChange={setStatus}
          options={[['PENDIENTE', 'Por responder'], ['REGISTRADA', 'Registradas'], ['RECHAZADA', 'Rechazadas'], ['TODAS', 'Todas']]} />
        <Async state={q}>
          {(rows) => rows.length === 0
            ? <Empty title={status === 'PENDIENTE' ? 'No hay peticiones por responder' : 'No hay peticiones en esta lista'} icon="document">
                {status === 'PENDIENTE' ? 'Cuando un socio pida un préstamo desde su portal, aparecerá aquí.' : null}
              </Empty>
            : (
              <div className="stack tight">
                {rows.map((r) => (
                  <article key={r.id} className="card stack tight" aria-label={`${r.member_name}: ${r.product_name} por ${formatMoney(r.amount)}`}>
                    <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong>{r.member_name} ({r.member_code}) · {r.product_name} · {formatMoney(r.amount)}{r.installments > 1 ? ` en ${r.installments} meses` : ''}</strong>
                      <LoanRequestBadge status={r.status} />
                    </div>
                    <span>Para: {r.purpose}</span>
                    {r.note && <span className="muted">Nota del socio: {r.note}</span>}
                    <span className="muted small">La pidió el {formatDateTime(r.requested_at)}{r.decided_by_name && r.decision ? ` · Respondió ${r.decided_by_name} el ${formatDateTime(r.decision.at)}` : ''}</span>
                    {r.status === 'RECHAZADA' && <span className="muted small">Motivo: {r.decision?.reason}</span>}
                    <div className="row">
                      {r.status === 'PENDIENTE' && can('loans.request') && (
                        <LinkButton href={href(`/loans/new?request=${r.id}&member=${r.member_id}`)} variant="primary" icon="document">Preparar la solicitud</LinkButton>
                      )}
                      {r.status === 'PENDIENTE' && can('loans.approve') && <Button variant="danger" icon="x" onClick={() => setRejecting(r)}>Rechazar</Button>}
                      {r.status === 'REGISTRADA' && r.decision?.loan_id && (
                        <LinkButton href={href(`/loans/${r.decision.loan_id}`)} icon="forward">Ver la solicitud {r.loan_number ?? ''}</LinkButton>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
        </Async>
      </div>
      {rejecting && <RejectModal r={rejecting} onClose={() => setRejecting(null)} onDone={() => { setRejecting(null); q.reload(); }} />}
    </>
  );
}

function RejectModal({ r, onClose, onDone }: { r: LoanRequestView; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const s = useSubmit();
  async function send() {
    const out = await s.run((key) => api.loanRequestReject(r.id, reason.trim(), key));
    if (out) { toast.push('ok', 'Petición rechazada. El socio verá el motivo en su portal.'); onDone(); }
  }
  return (
    <Modal title={`Rechazar la petición de ${r.member_name}`} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="danger" icon="x" busy={s.pending} disabled={reason.trim().length < 3 || s.pending} onClick={() => void send()}>Rechazar</Button></>}>
      <div className="stack">
        <Alert tone="warn">{r.product_name} por {formatMoney(r.amount)}. El socio verá el motivo y podrá volver a pedir.</Alert>
        <TextAreaField label="Motivo (el socio lo verá)" required value={reason} onChange={setReason} error={fieldError(s.error, 'reason')} />
        {s.error && <ErrorBox error={s.error} />}
      </div>
    </Modal>
  );
}
