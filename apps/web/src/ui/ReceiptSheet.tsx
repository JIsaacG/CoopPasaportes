import { useState } from 'react';
import { api, type ReceiptDocument } from '../api/endpoints';
import { useAuth } from '../auth';
import { formatDate, formatDateTime, formatMoney, isCustomReceiptDate, label, periodLabel } from '../lib/format';
import { cleanName } from '../lib/productText';
import { Money } from './basic';
import { Membrete, MembretePie } from './Logo';

/** «Original» la primera vez que se imprime; después, «Reimpresión N.º k». */
export const copyLabel = (copy: number): string => (copy <= 1 ? 'Original' : `Reimpresión N.º ${copy - 1}`);

/** « (cuota 8)» o « (cuotas 8 y 9)» cuando un pago cubrió varias cuotas. */
function cuotasLabel(loan: { period: number | null; periods?: number[] }): string {
  const list = loan.periods?.length ? loan.periods : loan.period ? [loan.period] : [];
  if (!list.length) return '';
  if (list.length === 1) return ` (cuota ${list[0]})`;
  return ` (cuotas ${list.slice(0, -1).join(', ')} y ${list[list.length - 1]})`;
}

/**
 * El recibo de un cobro, igual al que se imprime al registrarlo. En efectivo es el comprobante del pago: lleva las firmas
 * de quien entrega el dinero y de quien lo recibe. `copy` dice qué impresión es (1 = original); `copyText` la reemplaza (la copia
 * que imprime el socio desde su portal no cuenta como original ni reimpresión). Un recibo anulado lo dice.
 */
export function ReceiptSheet({ doc, copy, copyText }: { doc: ReceiptDocument; copy: number; copyText?: string }) {
  const banner = useAuth().coop.banner;
  const r = doc.receipt;
  const loans = doc.rows.filter((x) => x.kind === 'LOAN');
  const title = loans.length ? 'Recibo de pago' : 'Recibo de aportación';
  const cash = r.method === 'EFECTIVO';
  return (
    <div className={`receipt-sheet${r.reversed_by ? ' rs-void' : ''}`}>
      <Membrete title={title} meta={[['N.º', r.folio], ['Fecha', formatDate(r.business_date)], ['Copia', copyText ?? copyLabel(copy)]]} />
      {r.reversed_by && <div className="rs-void-stamp" role="note">ANULADO{r.reversal?.reason ? `: ${r.reversal.reason}` : ''}</div>}
      <div className="rs-line"><span>Recibo número</span><strong>{r.folio}</strong></div>
      <div className="rs-line"><span>Fecha</span><strong>{formatDate(r.business_date)}</strong></div>
      {isCustomReceiptDate(r) && <div className="rs-line"><span>Fecha personalizada. Registrado en el sistema el</span><strong>{formatDateTime(r.created_at)}</strong></div>}
      <div className="rs-line"><span>Recibimos de</span><strong>{doc.member.name} ({doc.member.code})</strong></div>
      <div className="rs-line"><span>Forma de pago</span><strong>{label(r.method)}{r.external_ref ? ` · ${r.external_ref}` : ''}</strong></div>
      {doc.account && <div className="rs-line"><span>Cuenta</span><strong>{cleanName(doc.account.name)}</strong></div>}
      <div style={{ margin: '.7rem 0 .2rem', fontWeight: 800 }}>Por concepto de</div>
      {doc.rows.map((x, i) => (
        <div key={i}>
          {x.kind === 'LOAN' && x.loan ? (
            <>
              <div className="rs-line"><span>Pago del préstamo {x.loan.number}{cuotasLabel(x.loan)}</span><strong><Money value={x.amount} /></strong></div>
              <div style={{ fontSize: '.85rem', padding: '.1rem 0 .3rem' }}>{x.loan.parts.map((p) => `${label(p.component)} ${formatMoney(p.amount)}`).join(' · ')}</div>
              {x.loan.cuotas && <div className="rs-line"><span>Cuotas</span><strong>{x.loan.cuotas.paid}/{x.loan.cuotas.total} cuotas{x.loan.cuotas.settled ? ' · préstamo pagado' : ''}</strong></div>}
            </>
          ) : (
            <div className="rs-line"><span>{x.kind === ? 'aportaciones' : `Aportación general de ${periodLabel(x.period ?? r.business_date.slice(0, 7))}`}</span><strong><Money value={x.amount} /></strong></div>
          )}
        </div>
      ))}
      <div className="rs-total"><span>Total recibido</span><span><Money value={r.total} /></span></div>
      <div className="rs-line" style={{ border: 0, marginTop: '.6rem' }}><span>Recibido por</span><span>{doc.cashier}</span></div>
      {cash && (
        <div className="rs-firmas">
          <div><span className="rs-firma-line" /><span>Entregó el dinero: {doc.member.name}</span></div>
          <div><span className="rs-firma-line" /><span>Recibió: {doc.cashier}</span></div>
        </div>
      )}
      {cash && <p className="rs-cash-note">Pago en efectivo: este recibo es el comprobante del pago.</p>}
      {banner && <div className="rs-test">{banner}</div>}
      <MembretePie />
    </div>
  );
}

/**
 * Imprime el recibo dejando constancia en la bitácora (primero se registra, luego se abre la impresión del navegador). Devuelve
 * qué copia se mostrará: antes de imprimir, la siguiente que tocaría; después, la que se imprimió.
 */
export function useReceiptPrint(doc: ReceiptDocument | null) {
  const [printed, setPrinted] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const next = printed ?? (doc ? doc.prints.length + 1 : 1);
  async function print() {
    if (!doc) return;
    setBusy(true); setError(null);
    try {
      const p = await api.receiptPrint(doc.receipt.id);
      setPrinted(p.copy);
      // Esperar a que el recibo muestre la copia que se registró antes de abrir la impresión.
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      window.print();
    } catch (e) { setError(e); } finally { setBusy(false); }
  }
  return { copy: next, print, busy, error, printedNow: printed };
}
