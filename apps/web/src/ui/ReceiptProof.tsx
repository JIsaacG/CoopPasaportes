import { useEffect, useRef, useState } from 'react';
import { proofIsPending, type Receipt } from '@coopasaportes/contracts';
import { api } from '../api/endpoints';
import { compressImage } from '../lib/image';
import { useAsync } from '../lib/useAsync';
import { formatDate, formatDateTime, formatMoney } from '../lib/format';
import { Alert, Button, ErrorBox, LinkButton } from './basic';
import { href } from '../lib/router';
import { useAuth } from '../auth';
import { useSubmit } from '../lib/useSubmit';
import { fieldError } from '../lib/friendly';
import { useToast } from './Toast';
import { Icon } from './icons';
import { Modal } from './Modal';

/** Comprobante adjunto a un pago: el contenido (data URL) y el nombre del archivo para mostrarlo. */
export interface Proof { dataUrl: string; name: string }

/** Fotos: legibles sin pesar demasiado (boletas y capturas de transferencia). */
const PROOF_OPTS = { maxSide: 1600, quality: 0.85 };
/** PDF y PNG se guardan tal cual hasta este tamaño (el servidor admite ~2,2 MB). Un PNG mayor se comprime como foto. */
const MAX_RAW_BYTES = 2 * 1024 * 1024;
const ACCEPT = 'image/png,image/jpeg,image/webp,application/pdf,.pdf,.png,.jpg,.jpeg';

const isPdf = (dataUrl: string): boolean => dataUrl.startsWith('data:application/pdf');
const sizeLabel = (bytes: number): string => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const dataUrlBytes = (dataUrl: string): number => Math.floor(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4);

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('No se pudo leer el archivo. Pruebe con otro.'));
    r.readAsDataURL(file);
  });
}

async function prepare(file: File): Promise<string> {
  const pdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (pdf) {
    if (file.size > MAX_RAW_BYTES) throw new Error(`El PDF pesa ${sizeLabel(file.size)}. El máximo es 2 MB: envíe una sola página o tome una foto del comprobante.`);
    const url = await readAsDataUrl(file);
    // Algunos navegadores no informan el tipo del PDF; se normaliza para que el servidor lo reconozca.
    return url.replace(/^data:[^;]*;/, 'data:application/pdf;');
  }
  if (!file.type.startsWith('image/')) throw new Error('El comprobante debe ser una imagen (PNG o JPG) o un PDF.');
  if (file.type === 'image/png' && file.size <= MAX_RAW_BYTES) return readAsDataUrl(file);
  return compressImage(file, PROOF_OPTS);
}

/** data URL → URL `blob:` (los navegadores bloquean abrir data URLs en otra pestaña y no muestran PDF desde ellos). */
export function useObjectUrl(dataUrl: string | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!dataUrl) { setUrl(null); return; }
    const comma = dataUrl.indexOf(',');
    const type = dataUrl.slice('data:'.length, dataUrl.indexOf(';'));
    const bin = atob(dataUrl.slice(comma + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const u = URL.createObjectURL(new Blob([bytes], { type }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [dataUrl]);
  return url;
}

/** Vista del comprobante: la imagen, o un recuadro con el PDF y un enlace para abrirlo. */
function ProofPreview({ dataUrl, name, alt }: { dataUrl: string; name?: string | undefined; alt: string }) {
  const url = useObjectUrl(dataUrl);
  if (!isPdf(dataUrl)) return <img src={dataUrl} alt={alt} />;
  return (
    <div className="proof-pdf">
      <Icon name="document" />
      <strong>{name ?? 'Comprobante en PDF'}</strong>
      <span className="muted small">PDF · {sizeLabel(dataUrlBytes(dataUrl))}</span>
      {url && <a href={url} target="_blank" rel="noreferrer">Abrir el PDF</a>}
    </div>
  );
}

/**
 * Comprobante de pago, obligatorio en todo cobro: foto (PNG o JPG) o PDF.
 * Sin `capture`: en el teléfono se puede tomar la foto o elegir un archivo o una captura de la galería.
 */
export function ProofPicker({ value, onChange, error }: { value: Proof | null; onChange: (proof: Proof | null) => void; error?: string | undefined }) {
  const input = useRef<HTMLInputElement>(null);
  const [preparing, setPreparing] = useState(false);
  const [prepErr, setPrepErr] = useState<string | null>(null);

  async function pick(file: File | undefined) {
    if (!file) return;
    setPrepErr(null);
    setPreparing(true);
    try {
      onChange({ dataUrl: await prepare(file), name: file.name });
    } catch (e) {
      setPrepErr(e instanceof Error ? e.message : 'No se pudo preparar el comprobante. Pruebe con otro.');
    } finally {
      setPreparing(false);
    }
  }

  const shownError = prepErr ?? error;
  return (
    <figure className="doc-slot proof-slot proof-picker card" aria-describedby="proof-help">
      <figcaption style={{ fontSize: '1.25rem' }}>Comprobante del pago <span className="req" aria-hidden="true">*</span><span className="sr-only"> (obligatorio)</span></figcaption>
      <p id="proof-help" className="muted" style={{ margin: 0 }}>Foto de la boleta o del recibo firmado, captura de la transferencia, o el PDF del banco. Se acepta <strong>PNG, JPG o PDF</strong>. Tiene que leerse el monto.</p>
      <div className="doc-frame">
        {value
          ? <ProofPreview dataUrl={value.dataUrl} name={value.name} alt="Comprobante que adjuntó" />
          : <span className="muted">{preparing ? 'Preparando el comprobante…' : 'Todavía no hay comprobante'}</span>}
      </div>
      <input ref={input} type="file" accept={ACCEPT} hidden onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
      <div className="row">
        <Button variant={value ? 'default' : 'primary'} size="lg" icon="camera" busy={preparing} onClick={() => input.current?.click()}>
          {value ? 'Cambiar el comprobante' : 'Adjuntar foto o PDF'}
        </Button>
        {value && <Button variant="danger" disabled={preparing} onClick={() => onChange(null)}>Quitar</Button>}
      </div>
      {shownError && <span className="err" role="alert" style={{ color: 'var(--danger)', fontWeight: 700 }}><Icon name="alert" /> {shownError}</span>}
    </figure>
  );
}

/** Botón «Ver comprobante» para un recibo ya registrado. */
export function ProofButton({ receipt }: { receipt: Receipt }) {
  const [open, setOpen] = useState(false);
  if (!receipt.proof) return <span className="muted small">Sin comprobante</span>;
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>Ver comprobante</Button>
      {open && <ProofModal receipt={receipt} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * Botón del recibo de un movimiento (de ahorro, de un préstamo u otro): «Ver» abre el recibo (para verlo o reimprimirlo, con
 * el comprobante adjunto debajo), o «Pendiente · subsanar» si el cobro se registró sin comprobante y falta adjuntarlo.
 * Sin recibo (movimiento importado) no hay nada que ver.
 */
export function ProofByReceipt({ receiptId, pending, onChanged, short }: { receiptId?: string | undefined; pending?: boolean; onChanged?: () => void; short?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!receiptId) return <span className="muted small">—</span>;
  return (
    <>
      {pending
        ? <Button size="sm" variant="danger" icon="alert" onClick={() => setOpen(true)}>{short ? 'Subsanar' : 'Pendiente · subsanar'}</Button>
        : <LinkButton size="sm" href={href(`/receipts/${receiptId}`)}>Ver</LinkButton>}
      {open && <ReceiptProofLoader receiptId={receiptId} onClose={() => setOpen(false)} onChanged={onChanged} />}
    </>
  );
}

/** Busca el recibo (para su número) y abre su comprobante, o el formulario para subsanarlo si quedó pendiente. */
function ReceiptProofLoader({ receiptId, onClose, onChanged }: { receiptId: string; onClose: () => void; onChanged?: (() => void) | undefined }) {
  const rec = useAsync(() => api.receiptGet(receiptId), [receiptId]);
  if (rec.data) {
    if (rec.data.proof) return <ProofModal receipt={rec.data} onClose={onClose} />;
    if (proofIsPending(rec.data)) return <AttachProofModal receipt={rec.data} onClose={onClose} onDone={() => { onClose(); onChanged?.(); }} />;
    return <Modal title={`Recibo ${rec.data.folio}`} onClose={onClose} footer={<Button onClick={onClose}>Cerrar</Button>}><p>Este recibo no tiene comprobante adjunto.</p></Modal>;
  }
  return (
    <Modal title="Comprobante" onClose={onClose} footer={<Button onClick={onClose}>Cerrar</Button>}>
      {rec.error ? <ErrorBox error={rec.error} /> : <span className="muted">Cargando…</span>}
    </Modal>
  );
}

/** Subsanar: adjuntar el comprobante de un cobro que se registró sin él. Quien no registra cobros solo ve el motivo. */
export function AttachProofModal({ receipt, onClose, onDone }: { receipt: Receipt; onClose: () => void; onDone: () => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const [proof, setProof] = useState<Proof | null>(null);
  const s = useSubmit();
  const allowed = can('receipts.write');
  async function save() {
    if (!proof) return;
    const r = await s.run((key) => api.receiptAttachProof(receipt.id, proof.dataUrl, key));
    if (r) { toast.push('ok', `Listo: el recibo ${receipt.folio} ya tiene su comprobante.`); onDone(); }
  }
  return (
    <Modal title={`Comprobante pendiente del recibo ${receipt.folio}`} onClose={onClose} wide
      footer={<>{allowed && <Button variant="primary" busy={s.pending} disabled={!proof} onClick={() => void save()}>Adjuntar comprobante</Button>}<Button onClick={onClose}>Cerrar</Button></>}>
      <div className="stack">
        <Alert tone="danger" title="Pendiente de subsanar: este cobro se registró sin comprobante">
          {formatMoney(receipt.total)} del {formatDate(receipt.business_date)}. Motivo: {receipt.proof_pending?.reason}. Lo registró {receipt.proof_pending?.by} el {formatDateTime(receipt.proof_pending?.at ?? '')}.
        </Alert>
        {allowed ? <ProofPicker value={proof} onChange={setProof} error={fieldError(s.error, 'proof_data_url')} />
          : <p className="muted">Solo quien registra cobros puede adjuntarlo.</p>}
        {s.error && !fieldError(s.error, 'proof_data_url') && <ErrorBox error={s.error} />}
      </div>
    </Modal>
  );
}

function ProofModal({ receipt, onClose }: { receipt: Receipt; onClose: () => void }) {
  const img = useAsync(() => api.receiptProof(receipt.id), [receipt.id]);
  const url = useObjectUrl(img.data?.data_url);
  const pdf = img.data ? isPdf(img.data.data_url) : false;
  return (
    <Modal title={`Comprobante del recibo ${receipt.folio}`} onClose={onClose} wide footer={<Button onClick={onClose}>Cerrar</Button>}>
      {img.error ? <ErrorBox error={img.error} /> : img.data && url ? (
        <div className="stack">
          {pdf
            ? <object className="proof-pdf-view" data={url} type="application/pdf" aria-label={`Comprobante en PDF del recibo ${receipt.folio}`}>
                <ProofPreview dataUrl={img.data.data_url} alt="" />
              </object>
            : <a className="proof-full" href={url} target="_blank" rel="noreferrer" title="Abrir en tamaño completo">
                <img src={url} alt={`Comprobante de pago del recibo ${receipt.folio}`} />
              </a>}
          <span className="muted small">
            Guardado el {formatDateTime(img.data.uploaded_at)} por {img.data.uploaded_by}
            {pdf && <> · <a href={url} target="_blank" rel="noreferrer">Abrir el PDF en otra pestaña</a></>}
          </span>
        </div>
      ) : <span className="muted">Cargando…</span>}
    </Modal>
  );
}

/** Muestra un comprobante ya cargado (imagen o PDF) a partir de su data URL; la imagen se abre en tamaño completo al tocarla. */
export function ProofView({ dataUrl, alt }: { dataUrl: string; alt: string }) {
  const url = useObjectUrl(dataUrl);
  if (!url) return <span className="muted">Cargando…</span>;
  return isPdf(dataUrl)
    ? <object className="proof-pdf-view" data={url} type="application/pdf" aria-label={alt}><ProofPreview dataUrl={dataUrl} alt="" /></object>
    : <a className="proof-full" href={url} target="_blank" rel="noreferrer" title="Abrir en tamaño completo"><img src={url} alt={alt} /></a>;
}
