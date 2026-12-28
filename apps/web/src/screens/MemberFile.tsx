import { useRef, useState } from 'react';
import { MEMBER_DOC_LABELS, type Member, type MemberDocKind } from '@coopasaportes/contracts';
import { api } from '../api/endpoints';
import { useAsync } from '../lib/useAsync';
import { useSubmit } from '../lib/useSubmit';
import { compressImage, type ImageOpts } from '../lib/image';
import { formatDate, formatDateTime, formatMoney, fullName, label } from '../lib/format';
import { useAuth } from '../auth';
import { Button, ErrorBox, StatusBadge } from '../ui/basic';
import { useToast } from '../ui/Toast';
import { Membrete, MembretePie } from '../ui/Logo';
import { useObjectUrl } from '../ui/ReceiptProof';

const PHOTO_OPTS: ImageOpts = { maxSide: 600, aspect: 3 / 4, quality: 0.88 };
const DOC_OPTS: ImageOpts = { maxSide: 1600, quality: 0.85 };
const DOCS: MemberDocKind[] = ['DNI_FRONT', 'DNI_BACK', 'RTN'];

/** Ficha del afiliado: foto tamaño carnet, todos los datos del expediente e imágenes de identidad y RTN. Imprimible. */
export function MemberFile({ member: m, onChanged }: { member: Member; onChanged: () => void }) {
  const sections: [string, [string, string][]][] = [
    ['Identificación', [
      ['Nombres', m.first_names], ['Apellidos', m.last_names], ['Tipo de documento', label(m.doc_type)], ['Número de identidad', m.doc_number],
      ['RTN', m.rtn ?? '—'], ['Fecha de nacimiento', formatDate(m.birth_date)], ['Nacionalidad', m.nationality || '—']]],
    ['Contacto', [
      ['Teléfono', m.phone || '—'], ['Teléfono alterno', m.phone_alt || '—'], ['Correo electrónico', m.email || '—'],
      ['Departamento', m.department || '—'], ['Municipio', m.municipality || '—'], ['Dirección', m.address || '—']]],
    ['Trabajo e ingresos', [
      ['Ocupación', m.occupation || '—'], ['Lugar de trabajo', m.workplace || '—'], ['Ingreso declarado', formatMoney(m.declared_income)]]],
    ['Referencia / contacto de emergencia', [
      ['Nombre', m.reference_name || '—'], ['Teléfono', m.reference_phone || '—'], ['Parentesco / relación', m.reference_relation || '—']]],
    ['Afiliación', [
      ['Código', m.code], ['Estado', label(m.status)], ['Fecha de ingreso', formatDate(m.join_date)], ['Resolución / acta', m.resolution_ref || '—'],
      ...(m.status_reason ? [['Motivo del estado', m.status_reason] as [string, string]] : []),
      ['Expediente creado', formatDateTime(m.created_at)], ['Última actualización', formatDateTime(m.updated_at)]]]];

  return (
    <div className="ficha card">
      <Membrete printOnly title="Ficha del afiliado" meta={[['Código', m.code], ['Estado', label(m.status)]]} />
      <div className="ficha-head">
        <div style={{ flex: 1, minWidth: 0 }}>
          <p className="muted small" style={{ margin: 0 }}>Ficha del afiliado</p>
          <h2 style={{ margin: '.15rem 0 .35rem' }}>{fullName(m)}</h2>
          <div className="row" style={{ gap: '.5rem', flexWrap: 'wrap' }}>
            <span className="mono">{m.code}</span><StatusBadge status={m.status} />
            <span className="muted small">Identidad <span className="mono">{m.doc_number}</span>{m.rtn ? <> · RTN <span className="mono">{m.rtn}</span></> : null}</span>
          </div>
          <div className="no-print" style={{ marginTop: '.8rem' }}>
            <Button icon="print" onClick={() => window.print()}>Imprimir ficha</Button>
          </div>
        </div>
        <DocSlot member={m} kind="PHOTO" onChanged={onChanged} />
      </div>

      {sections.map(([title, rows]) => (
        <section key={title} className="ficha-section">
          <h3>{title}</h3>
          <dl className="ficha-grid">
            {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          </dl>
        </section>
      ))}
      {m.notes && (
        <section className="ficha-section"><h3>Observaciones</h3><p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{m.notes}</p></section>
      )}

      <section className="ficha-section">
        <h3>Documentos</h3>
        <div className="ficha-docs">
          {DOCS.map((k) => <DocSlot key={k} member={m} kind={k} onChanged={onChanged} />)}
        </div>
      </section>
      <MembretePie printOnly />
    </div>
  );
}

function DocSlot({ member, kind, onChanged }: { member: Member; kind: MemberDocKind; onChanged: () => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const meta = member.documents?.[kind];
  const img = useAsync(() => (meta ? api.memberDocGet(member.id, kind).then((d) => d.data_url) : Promise.resolve(null)), [member.id, kind, meta?.uploaded_at]);
  // Los navegadores bloquean abrir un data URL en otra pestaña: el enlace usa una URL `blob:`.
  const fullUrl = useObjectUrl(img.data);
  const input = useRef<HTMLInputElement>(null);
  const s = useSubmit();
  const [prepErr, setPrepErr] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const isPhoto = kind === 'PHOTO';
  const title = MEMBER_DOC_LABELS[kind];
  const busy = preparing || s.pending;

  async function pick(file: File | undefined) {
    if (!file) return;
    setPrepErr(null);
    setPreparing(true);
    let dataUrl: string;
    try {
      dataUrl = await compressImage(file, isPhoto ? PHOTO_OPTS : DOC_OPTS);
    } catch (e) {
      setPrepErr(e instanceof Error ? e.message : 'No se pudo procesar la imagen.');
      return;
    } finally {
      setPreparing(false);
    }
    const r = await s.run((key) => api.memberDocUpload(member.id, kind, dataUrl, key));
    if (r) { toast.push('ok', `${title}: imagen guardada.`); onChanged(); }
  }
  async function remove() {
    if (!window.confirm(`¿Quitar la imagen de «${title}»?`)) return;
    const r = await s.run((key) => api.memberDocDelete(member.id, kind, key));
    if (r) { toast.push('ok', `${title}: imagen quitada.`); onChanged(); }
  }

  const frame = img.data
    ? <img src={img.data} alt={`${title} de ${fullName(member)}`} />
    : <span className="muted small">{meta && img.loading ? 'Cargando…' : meta && img.error ? 'No se pudo cargar' : isPhoto ? 'Sin foto' : 'Sin imagen'}</span>;

  return (
    <figure className={isPhoto ? 'doc-slot photo' : 'doc-slot'}>
      {!isPhoto && <figcaption>{title}</figcaption>}
      {img.data && fullUrl && !isPhoto
        ? <a className="doc-frame" href={fullUrl} target="_blank" rel="noreferrer" title="Abrir en tamaño completo">{frame}</a>
        : <div className="doc-frame">{frame}</div>}
      {meta && <span className="muted small no-print">Subida {formatDateTime(meta.uploaded_at)} · {meta.uploaded_by}</span>}
      {can('members.write') && (
        <div className="row no-print" style={{ gap: '.4rem', flexWrap: 'wrap', justifyContent: isPhoto ? 'center' : 'flex-start' }}>
          <input ref={input} type="file" accept="image/*" capture={isPhoto ? 'user' : 'environment'} hidden
            onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
          <Button size="sm" busy={busy} onClick={() => input.current?.click()}>{meta ? 'Reemplazar' : isPhoto ? 'Subir foto' : 'Subir imagen'}</Button>
          {meta && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void remove()}>Quitar</Button>}
        </div>
      )}
      {prepErr && <span className="err small" role="alert">{prepErr}</span>}
      {s.error && <ErrorBox error={s.error} />}
    </figure>
  );
}
