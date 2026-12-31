import { useMemo, useRef, useState } from 'react';
import type { ProductVersion } from '@coopasaportes/contracts';
import { api } from '../../api/endpoints';
import { ApiException } from '../../api/client';
import { useDebounced } from '../../lib/useAsync';
import { focusFirstError } from '../../lib/useFocus';
import { formatMoney, todayIso } from '../../lib/format';
import { friendlyError } from '../../lib/friendly';
import { validateProductForActivation } from '../../lib/domain';
import { previewSimulation } from '../../lib/loanPreview';
import { feeSentence, pct } from '../../lib/productText';
import { Alert, Button } from '../../ui/basic';
import { ChoiceGroup } from '../../ui/ChoiceGroup';
import { ConfirmSentence } from '../../ui/ConfirmSentence';
import { Disclosure } from '../../ui/Disclosure';
import { Check, TextAreaField, TextField } from '../../ui/Field';
import { Modal } from '../../ui/Modal';
import { SuccessPanel } from '../../ui/SuccessPanel';
import { codeFromName, emptyFee, fromForm, previewProduct, toForm, type FeeForm, type ProductForm } from './productForm';

type Phase = 'new' | 'save' | 'approve' | 'activate';
const PHASE_TEXT: Record<Phase, string> = {
  new: 'Preparando el cambio', save: 'Guardando la tasa y los gastos', approve: 'Aprobando el cambio', activate: 'Poniéndolo en uso desde hoy'};
const PHASES: Phase[] = ['new', 'save', 'approve', 'activate'];
/** Qué quedó hecho cuando algo falla a la mitad, en palabras simples. */
const FAILED_AT: Record<Phase, string> = {
  new: 'No se pudo preparar el cambio. No se guardó nada y siguen valiendo la tasa y los gastos de antes.',
  save: 'El cambio se preparó, pero no se pudieron guardar los datos. Siguen valiendo la tasa y los gastos de antes.',
  approve: 'La tasa y los gastos nuevos quedaron guardados, pero falta aprobarlos. Siguen valiendo los de antes.',
  activate: 'El cambio quedó aprobado, pero todavía no está en uso. Siguen valiendo la tasa y los gastos de antes.'};

interface Props { code: string; versions: ProductVersion[]; onBack: () => void; onChanged: () => void }

/** Formulario simple para cambiar la tasa y los gastos de un tipo de préstamo. Por dentro: nueva versión, guardar, aprobar y activar, todo en un paso. */
export function ProductEditor({ code, versions, onBack, onChanged }: Props) {
  const mine = versions.filter((v) => v.product_code === code).sort((a, b) => b.version - a.version);
  const draft = mine.find((v) => v.status === 'DRAFT');
  const activeV = mine.find((v) => v.status === 'ACTIVE');
  const approvedNewer = mine.find((v) => v.status === 'APPROVED' && (!activeV || v.version > activeV.version));
  const base = (draft ?? approvedNewer ?? activeV ?? mine[0]) as ProductVersion;
  const title = (activeV ?? base).name;

  const [form, setForm] = useState<ProductForm>(() => toForm(base));
  const [tried, setTried] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [approval, setApproval] = useState('');
  const [run, setRun] = useState<{ status: 'idle' | 'running' | 'failed' | 'done'; phase: Phase; error?: ApiException }>({ status: 'idle', phase: draft ? 'save' : 'new' });
  const work = useRef<{ stage: Phase | 'done'; cur: ProductVersion | null; savedSig: string; keys: Partial<Record<Phase, string>> }>({ stage: draft ? 'save' : 'new', cur: draft ?? null, savedSig: '', keys: {} });

  const single = form.freq === 'SINGLE';
  const set = <K extends keyof ProductForm>(k: K, v: ProductForm[K]) => setForm((p) => ({ ...p, [k]: v }));
  const setFee = (uid: string, patch: Partial<FeeForm>) => setForm((p) => ({ ...p, fees: p.fees.map((f) => (f.uid === uid ? { ...f, ...patch } : f)) }));
  const { input, errors } = useMemo(() => fromForm(form, base), [form, base]);
  const hasErrors = Object.keys(errors).length > 0;
  const err = (k: string) => (tried ? errors[k] : undefined);
  const draftProduct = useMemo(() => previewProduct(input, base), [input, base]);
  const missing = useMemo(() => { try { return validateProductForActivation(draftProduct); } catch { return ['No se pudo revisar']; } }, [draftProduct]);

  // Vista previa en vivo con un ejemplo.
  const dbg = useDebounced(draftProduct, 150);
  const exMin = Number(dbg.minimum_principal ?? 0), exMax = Number(dbg.maximum_principal ?? 0);
  const exPrincipal = exMax > 0 ? String(Math.min(Math.max(10000, exMin), exMax)) : '10000';
  const exN = single ? undefined : Math.min(Math.max(12, dbg.minimum_installments ?? 12), dbg.maximum_installments ?? 12);
  const preview = useMemo(() => (hasErrors ? null : previewSimulation(dbg, exPrincipal, exN, todayIso())), [dbg, exPrincipal, exN, hasErrors]);
  const before = useMemo(() => (activeV ? previewSimulation(activeV, exPrincipal, exN, todayIso()).sim : undefined), [activeV, exPrincipal, exN]);
  const exText = (s: NonNullable<typeof before>) => single
    ? `pago único de ${formatMoney(s.rows[0]?.payment)}, recibe ${formatMoney(s.net_disbursed)}`
    : `cuota de ${formatMoney(s.rows[0]?.payment)}, recibe ${formatMoney(s.net_disbursed)}`;

  const sig = JSON.stringify(input);
  const rateText = input.annual_nominal_rate === null || input.annual_nominal_rate === undefined ? 'sin definir' : `${pct(input.annual_nominal_rate)} al año`;
  const feeLines = (input.fees ?? []).filter((f) => f.enabled).map((f) => feeSentence(f));

  async function execute() {
    const w = work.current;
    // Si cambió el formulario después de un fallo a medias, se vuelve a guardar con lo nuevo.
    if ((w.stage === 'approve' || w.stage === 'activate') && w.savedSig !== sig && w.cur) w.stage = w.cur.status === 'DRAFT' ? 'save' : 'new';
    const call = async <T,>(phase: Phase, fn: (key: string) => Promise<T>): Promise<T> => {
      const key = (w.keys[phase] ??= crypto.randomUUID());
      try { const out = await fn(key); delete w.keys[phase]; return out; } catch (e) { if (!ApiException.from(e).retryable) delete w.keys[phase]; throw e; }
    };
    try {
      while (w.stage !== 'done') {
        const stage = w.stage;
        setRun({ status: 'running', phase: stage });
        if (stage === 'new') {
          const src = w.cur ?? approvedNewer ?? activeV ?? base;
          w.cur = await call('new', (k) => api.productNewVersion(src.id, k));
          w.stage = 'save';
        } else if (stage === 'save') {
          const cur = w.cur ?? (draft as ProductVersion);
          w.cur = await call('save', (k) => api.productUpdate(cur.id, input, cur.revision, k));
          w.savedSig = sig;
          w.stage = 'approve';
        } else if (stage === 'approve') {
          w.cur = await call('approve', (k) => api.productApprove((w.cur as ProductVersion).id, approval.trim(), k));
          w.stage = 'activate';
        } else {
          w.cur = await call('activate', (k) => api.productActivate((w.cur as ProductVersion).id, todayIso(), k));
          w.stage = 'done';
        }
      }
      setRun({ status: 'done', phase: 'activate' });
      onChanged();
    } catch (e) {
      setRun({ status: 'failed', phase: w.stage === 'done' ? 'activate' : w.stage, error: ApiException.from(e) });
    }
  }

  if (run.status === 'done') {
    return (
      <SuccessPanel title="El cambio ya está en uso"
        actions={<>
          <Button variant="primary" size="lg" icon="percent" onClick={onBack}>Volver a tasas y gastos</Button>
        </>}>
        <p style={{ fontSize: '1.2rem' }}>{title}: interés de <strong>{rateText}</strong>.</p>
        <p className="muted">Los préstamos ya entregados mantienen sus condiciones; los nuevos usarán estas.</p>
      </SuccessPanel>
    );
  }

  const busy = run.status === 'running';
  return (
    <div className="editor-grid">
      <form className="stack" noValidate onSubmit={(e) => { e.preventDefault(); }}>
        <div>
          <h1 style={{ marginBottom: '.3rem' }}>Cambiar tasa o gastos</h1>
          <p className="muted" style={{ fontSize: '1.1rem', margin: 0 }}>{title}. Cambie solo lo que necesite y revise cómo queda a la derecha.</p>
        </div>
        {(draft || approvedNewer) && <Alert tone="info" title="Había un cambio sin terminar">Lo retomamos aquí. Al guardar, se termina de poner en uso.</Alert>}

        <section className="card stack" aria-labelledby="ed-interes">
          <h2 id="ed-interes" style={{ margin: 0 }}>Interés</h2>
          <TextField className="big-input" label={form.basis === 'MENSUAL_SALDO' ? 'Interés mensual' : 'Interés al año'} required suffix={form.basis === 'MENSUAL_SALDO' ? '% mensual' : '% al año'} inputMode="decimal" value={form.ratePct} onChange={(v) => set('ratePct', v)}
            error={err('rate')} hint="Escriba solo el número, por ejemplo 10. Si no cobra interés, escriba 0." />
        </section>

        <section className="card stack" aria-labelledby="ed-limites">
          <h2 id="ed-limites" style={{ margin: 0 }}>Cuánto se puede prestar</h2>
          <div className="form-grid">
            <TextField label="Monto mínimo" required prefix="L" inputMode="decimal" value={form.minP} onChange={(v) => set('minP', v)} error={err('minP')} />
            <TextField label="Monto máximo" required prefix="L" inputMode="decimal" value={form.maxP} onChange={(v) => set('maxP', v)} error={err('maxP')} />
            {!single && <TextField label="Plazo mínimo" required suffix="meses" inputMode="numeric" value={form.minN} onChange={(v) => set('minN', v)} error={err('minN')} />}
            {!single && <TextField label="Plazo máximo" required suffix="meses" inputMode="numeric" value={form.maxN} onChange={(v) => set('maxN', v)} error={err('maxN')} />}
          </div>
          {single && <p className="muted" style={{ margin: 0 }}>Este préstamo se paga en un solo pago, por eso no tiene plazo en meses.</p>}
        </section>

        <section className="card stack" aria-labelledby="ed-gastos">
          <h2 id="ed-gastos" style={{ margin: 0 }}>Gastos administrativos</h2>
          {form.fees.length === 0 && <p className="muted" style={{ margin: 0 }}>Este tipo de préstamo no cobra gastos. Si cobra alguno, agréguelo abajo.</p>}
          {form.fees.map((fe, i) => {
            const k = (n: string) => err(`fee.${i}.${n}`);
            return (
              <fieldset key={fe.uid} className="fee-card stack">
                <legend>Gasto {i + 1}</legend>
                <TextField label="Nombre del gasto" required value={fe.name} error={k('name') ?? (k('code') ? 'Use un nombre distinto para cada gasto, con letras o números.' : undefined)} placeholder="Por ejemplo: Gasto administrativo"
                  onChange={(v) => setFee(fe.uid, { name: v, ...(fe.codeTouched ? {} : { code: codeFromName(v) }) })} />
                <ChoiceGroup label="¿Cómo se calcula?" value={fe.kind} onChange={(v) => setFee(fe.uid, { kind: v as FeeForm['kind'], ...(v === 'FIXED' ? { base: 'PRINCIPAL' as const } : {}) })}
                  options={[{ value: 'PERCENT', label: 'Porcentaje del préstamo' }, { value: 'FIXED', label: 'Monto fijo' }]} />
                <TextField label={fe.kind === 'PERCENT' ? '¿Qué porcentaje?' : '¿Cuántos lempiras?'} required inputMode="decimal" value={fe.value} error={k('value')}
                  {...(fe.kind === 'PERCENT' ? { suffix: '%' } : { prefix: 'L' })} onChange={(v) => setFee(fe.uid, { value: v })} />
                <ChoiceGroup label="¿Cuándo se cobra?" value={fe.timing} onChange={(v) => setFee(fe.uid, { timing: v as FeeForm['timing'], ...(v !== 'PER_INSTALLMENT' ? { base: 'PRINCIPAL' as const } : {}) })}
                  options={[{ value: 'DEDUCTED_AT_DISBURSEMENT', label: 'Al entregar', sub: 'Se descuenta del dinero que recibe' }, { value: 'PER_INSTALLMENT', label: 'En cada cuota', sub: 'Se suma a cada pago' }, { value: 'AT_MATURITY', label: 'Al final', sub: 'Se cobra con el último pago' }]} />
                <Disclosure title="Más detalles de este gasto">
                  <div className="form-grid">
                    <TextField label="Cobrar como mínimo" prefix="L" inputMode="decimal" value={fe.min} error={k('min')} onChange={(v) => setFee(fe.uid, { min: v })} />
                    <TextField label="Cobrar como máximo" prefix="L" inputMode="decimal" value={fe.max} error={k('max')} onChange={(v) => setFee(fe.uid, { max: v })} />
                    {fe.kind === 'PERCENT' && fe.timing === 'PER_INSTALLMENT' && (
                      <ChoiceGroup label="El porcentaje se calcula sobre" value={fe.base} onChange={(v) => setFee(fe.uid, { base: v as FeeForm['base'] })}
                        options={[{ value: 'PRINCIPAL', label: 'El monto del préstamo' }, { value: 'OUTSTANDING', label: 'Lo que falta pagar' }]} />
                    )}
                    <TextField label="Número de acta que autoriza este gasto" value={fe.authRef} onChange={(v) => setFee(fe.uid, { authRef: v })} />
                    <Check checked={fe.enabled} onChange={(v) => setFee(fe.uid, { enabled: v })}>Cobrar este gasto</Check>
                  </div>
                </Disclosure>
                <div><Button variant="danger" size="sm" icon="x" onClick={() => set('fees', form.fees.filter((x) => x.uid !== fe.uid))}>Quitar este gasto</Button></div>
              </fieldset>
            );
          })}
          <div><Button icon="plus" onClick={() => set('fees', [...form.fees, emptyFee()])}>Agregar un gasto</Button></div>
        </section>

        <Disclosure title="Opciones avanzadas">
          <div className="stack">
            <Check checked={form.lateEnabled} onChange={(v) => set('lateEnabled', v)}>Cobrar un recargo cuando la persona se atrasa</Check>
            {form.lateEnabled && (
              <div className="form-grid">
                <TextField label="Recargo por atraso" suffix="% al año" inputMode="decimal" value={form.lateRatePct} onChange={(v) => set('lateRatePct', v)} error={err('lateRate')} />
                <TextField label="Días de espera antes del recargo" suffix="días" inputMode="numeric" value={form.lateGrace} onChange={(v) => set('lateGrace', v)} error={err('lateGrace')} />
              </div>
            )}
            <div className="form-grid">
              <TextField label="Aportaciones que respaldan el préstamo" suffix="% del préstamo" inputMode="decimal" value={form.guaranteePct} onChange={(v) => set('guaranteePct', v)} error={err('guarantee')} />
              <TextField label="Máximo de préstamos por persona" inputMode="numeric" value={form.maxLoans} onChange={(v) => set('maxLoans', v)} error={err('maxLoans')} hint="Déjelo vacío si no hay límite." />
            </div>
            <TextAreaField label="Documentos que se piden (uno por renglón)" value={form.docs} onChange={(v) => set('docs', v)} />
            <Check checked={form.campaignOn} onChange={(v) => set('campaignOn', v)}>Es un préstamo de campaña (se pide solo en ciertas fechas)</Check>
            {form.campaignOn && (
              <div className="form-grid">
                <TextField label="Año" inputMode="numeric" value={form.cYear} onChange={(v) => set('cYear', v)} error={err('cYear')} />
                <TextField label="Desde qué fecha se puede pedir" type="date" value={form.cOpen} onChange={(v) => set('cOpen', v)} error={err('cOpen')} />
                <TextField label="Hasta qué fecha se puede pedir" type="date" value={form.cClose} onChange={(v) => set('cClose', v)} error={err('cClose')} />
                <TextField label="Fecha del pago final" type="date" value={form.cFinal} onChange={(v) => set('cFinal', v)} error={err('cFinal')} />
              </div>
            )}
          </div>
        </Disclosure>

        <div className="wiz-footer" style={{ marginTop: '.5rem' }}>
          <Button size="lg" icon="back" onClick={onBack} disabled={busy}>Atrás</Button>
          <Button variant="primary" size="lg" icon="forward" onClick={() => { setTried(true); if (!hasErrors && missing.length === 0) setConfirm(true); else focusFirstError(); }}>Guardar y poner en uso</Button>
        </div>
        {tried && (hasErrors || missing.length > 0) && (
          <Alert tone="warn" title="Falta completar algo">
            {hasErrors ? 'Revise los campos marcados en rojo.' : <ul>{missing.map((m) => <li key={m}>{m}</li>)}</ul>}
          </Alert>
        )}
      </form>

      <aside className="stack editor-aside" aria-label="Cómo quedaría">
        <div className="card stack tight">
          <h2 style={{ margin: 0 }}>Así quedaría</h2>
          <p style={{ margin: 0, fontSize: '1.15rem' }}><strong>Interés:</strong> {rateText}</p>
          {feeLines.length === 0 ? <p style={{ margin: 0, fontSize: '1.05rem' }}>Sin gastos administrativos.</p> : feeLines.map((t) => <p key={t} style={{ margin: 0, fontSize: '1.05rem' }}>{t}.</p>)}
          {preview?.sim ? (
            <div className="preview-box" aria-live="polite">
              Con un préstamo de <strong>{formatMoney(exPrincipal)}</strong>{single ? '' : <> a <strong>{exN} meses</strong></>}: {exText(preview.sim)}.
            </div>
          ) : (
            <div className="preview-box warn" aria-live="polite">{hasErrors ? 'Corrija los campos marcados para ver el ejemplo.' : preview?.error ?? 'Complete los datos para ver el ejemplo.'}</div>
          )}
          {before && preview?.sim && activeV && (
            <p className="muted" style={{ margin: 0 }}>Hoy (antes del cambio): {exText(before)}.</p>
          )}
        </div>
        <Alert tone="info">Los préstamos ya entregados mantienen sus condiciones; los nuevos usarán estas.</Alert>
      </aside>

      {confirm && (
        <Modal title="Confirmar el cambio" onClose={() => { if (!busy) setConfirm(false); }} busy={busy} wide
          footer={run.status === 'failed'
            ? <><Button onClick={() => setConfirm(false)}>Cerrar</Button><Button variant="primary" icon="forward" onClick={() => void execute()}>Intentar otra vez</Button></>
            : <><Button onClick={() => setConfirm(false)} disabled={busy}>Atrás</Button>
              <Button variant="success" busy={busy} disabled={approval.trim().length < 3} onClick={() => void execute()}>Sí, guardar y poner en uso</Button></>}>
          <div className="stack">
            <ConfirmSentence extra="Los préstamos ya entregados mantienen sus condiciones; los nuevos usarán estas.">
              Va a cambiar {title}: interés de {rateText}{feeLines.length ? `; ${feeLines.join('; ')}` : '; sin gastos administrativos'}. Entra en uso hoy.
            </ConfirmSentence>
            <TextField label="Número de acta o referencia de aprobación" required value={approval} onChange={setApproval} disabled={busy || run.status === 'failed'}
              hint="Es el número del acta donde se autorizó este cambio." />
            {(run.status === 'running' || run.status === 'failed') && (
              <ol className="stack tight" style={{ margin: 0, paddingLeft: '1.3rem' }} aria-label="Avance">
                {PHASES.map((p) => {
                  const idx = PHASES.indexOf(p), cur = PHASES.indexOf(run.phase);
                  const state = idx < cur ? 'listo' : idx === cur ? (run.status === 'failed' ? 'falló' : 'en curso') : 'pendiente';
                  return <li key={p} style={{ fontWeight: idx === cur ? 800 : 500 }}>{PHASE_TEXT[p]} — {state}</li>;
                })}
              </ol>
            )}
            {run.status === 'failed' && run.error && (
              <div className="stack tight">
                <Alert tone="danger" title="El cambio no se terminó">{FAILED_AT[run.phase]} {friendlyError(run.error).message}</Alert>
                <details className="tech"><summary>Detalle técnico (para quien administra el sistema)</summary><pre>{friendlyError(run.error).technical}</pre></details>
              </div>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}

