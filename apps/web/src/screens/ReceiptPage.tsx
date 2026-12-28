import { useState } from 'react';
import { proofIsPending } from '@coopasaportes/contracts';
import { api, type ReceiptDocument } from '../api/endpoints';
import { useAuth } from '../auth';
import { formatDate, formatDateTime, label } from '../lib/format';
import { cleanName } from '../lib/productText';
import { useAsync } from '../lib/useAsync';
import { Alert, Async, Button, ErrorBox, Money } from '../ui/basic';
import { AttachProofModal, ProofView } from '../ui/ReceiptProof';
import { copyLabel, ReceiptSheet, useReceiptPrint } from '../ui/ReceiptSheet';

/**
 * Un recibo de cobro: el mismo que se imprimió al registrarlo, para verlo o reimprimirlo. Cada impresión queda en la
 * bitácora (la primera es el original; las siguientes, reimpresiones numeradas). Debajo, el comprobante adjunto si lo hay.
 * Los recibos de la carga histórica no llevan el formato del sistema: su recibo es el respaldo guardado en Hostinger.
 */
export function ReceiptPage({ id }: { id: string }) {
  const { can } = useAuth();
  const doc = useAsync(() => api.receiptDocument(id), [id]);
  const pr = useReceiptPrint(doc.data);
  const [attach, setAttach] = useState(false);
  return (
    <div className="receipt-page stack">
      <div className="row between no-print">
        <Button icon="back" onClick={() => window.history.back()}>Volver</Button>
        {doc.data && !doc.data.historical && can('receipts.write') && (
          <Button variant="primary" size="lg" icon="print" busy={pr.busy} onClick={() => void pr.print()}>
            {doc.data.prints.length || pr.printedNow ? 'Reimprimir recibo' : 'Imprimir recibo'}
          </Button>
        )}
      </div>
      {pr.error ? <div className="no-print"><ErrorBox error={pr.error} /></div> : null}
      <Async state={doc}>
        {(d) => {
          if (d.historical) return <HistoricalReceipt doc={d} onAttach={() => setAttach(true)} attach={attach} onAttachClose={() => setAttach(false)} onAttached={() => { setAttach(false); doc.reload(); }} />;
          const r = d.receipt;
          const prints = pr.printedNow ? [...d.prints, { at: new Date().toISOString(), by: 'usted', copy: pr.printedNow }] : d.prints;
          return (
            <>
              <div className="print-area"><ReceiptSheet doc={d} copy={pr.copy} /></div>
              <section className="card stack tight no-print">
                <h2 style={{ margin: 0 }}>Impresiones</h2>
                {prints.length === 0
                  ? <p className="muted" style={{ margin: 0 }}>Este recibo todavía no se ha impreso desde el sistema.</p>
                  : <ul style={{ margin: 0, paddingLeft: '1.2rem' }}>{prints.map((p) => <li key={p.copy}><strong>{copyLabel(p.copy)}</strong>: {formatDateTime(p.at)} por {p.by}</li>)}</ul>}
              </section>
              <section className="card stack tight no-print">
                <h2 style={{ margin: 0 }}>Comprobante del pago</h2>
                {r.proof ? <ProofImage id={r.id} folio={r.folio} />
                  : proofIsPending(r) ? (
                    <Alert tone="warn" title="Comprobante pendiente de subsanar">
                      {r.proof_pending?.reason} {can('receipts.write') && <Button size="sm" onClick={() => setAttach(true)}>Adjuntar el comprobante</Button>}
                    </Alert>
                  ) : r.method === 'EFECTIVO' ? <p style={{ margin: 0 }}>Pago en efectivo: el comprobante es este recibo.</p>
                  : <p className="muted" style={{ margin: 0 }}>Sin comprobante adjunto.</p>}
              </section>
              {attach && <AttachProofModal receipt={r} onClose={() => setAttach(false)} onDone={() => { setAttach(false); doc.reload(); }} />}
            </>
          );
        }}
      </Async>
    </div>
  );
}

/** Recibo de la carga histórica: los datos del cobro y, como recibo, el respaldo que la cooperativa ya tenía (Hostinger). */
function HistoricalReceipt({ doc: d, attach, onAttach, onAttachClose, onAttached }: { doc: ReceiptDocument; attach: boolean; onAttach: () => void; onAttachClose: () => void; onAttached: () => void }) {
  const { can } = useAuth();
  const r = d.receipt;
  return (
    <>
      <section className="card stack tight">
        <h1 style={{ margin: 0 }}>Recibo {r.folio}</h1>
        <p className="muted" style={{ margin: 0 }}>Cobro de la carga histórica: el recibo es el respaldo que la cooperativa ya tenía, guardado en Hostinger.</p>
        {r.reversed_by && <Alert tone="danger" title="Recibo anulado">{r.reversal?.reason}</Alert>}
        <div>
          <div className="summary-line"><span>Fecha</span><strong>{formatDate(r.business_date)}</strong></div>
          <div className="summary-line"><span>Recibimos de</span><strong>{d.member.name} ({d.member.code})</strong></div>
          <div className="summary-line"><span>Forma de pago</span><strong>{label(r.method)}{r.external_ref ? ` · ${r.external_ref}` : ''}</strong></div>
          {d.account && <div className="summary-line"><span>Cuenta</span><strong>{cleanName(d.account.name)}</strong></div>}
          <div className="summary-line"><span>Total</span><strong><Money value={r.total} /></strong></div>
        </div>
      </section>
      <section className="card stack tight">
        <h2 style={{ margin: 0 }}>Respaldo del recibo</h2>
        {r.proof ? <ProofImage id={r.id} folio={r.folio} />
          : proofIsPending(r) ? (
            <Alert tone="warn" title="Respaldo pendiente de subsanar">
              {r.proof_pending?.reason} {can('receipts.write') && <Button size="sm" onClick={onAttach}>Adjuntar el respaldo</Button>}
            </Alert>
          ) : <p className="muted" style={{ margin: 0 }}>Sin respaldo adjunto.</p>}
      </section>
      {attach && <AttachProofModal receipt={r} onClose={onAttachClose} onDone={onAttached} />}
    </>
  );
}

function ProofImage({ id, folio }: { id: string; folio: string }) {
  const img = useAsync(() => api.receiptProof(id), [id]);
  if (img.error) return <ErrorBox error={img.error} />;
  if (!img.data) return <span className="muted">Cargando…</span>;
  return (
    <div className="stack tight">
      <ProofView dataUrl={img.data.data_url} alt={`Comprobante del recibo ${folio}`} />
      <span className="muted small">Guardado el {formatDateTime(img.data.uploaded_at)} por {img.data.uploaded_by}</span>
    </div>
  );
}
