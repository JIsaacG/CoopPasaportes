import { useEffect, useState } from 'react';
import type { ContributionObligation } from '@coopasaportes/contracts';
import { api, profileObligations, type LoanView } from '../api/endpoints';
import { useAsync } from '../lib/useAsync';
import { useSubmit } from '../lib/useSubmit';
import { actionLabel, formatDate, formatDateTime, formatMoney, fullName, label, periodLabel } from '../lib/format';
import { href, navigate } from '../lib/router';
import { useAuth } from '../auth';
import { useProductScope } from '../lib/scope';
import { Alert, Async, BackLink, Button, Empty, ErrorBox, LinkButton, PageHead, Stat, StatusBadge } from '../ui/basic';
import { ConfirmSentence } from '../ui/ConfirmSentence';
import { Disclosure } from '../ui/Disclosure';
import { Icon } from '../ui/icons';
import { Modal } from '../ui/Modal';
import { Tabs } from '../ui/Tabs';
import { ChoiceGroup } from '../ui/ChoiceGroup';
import { SelectField, TextField } from '../ui/Field';
import { useToast } from '../ui/Toast';
import { MemberFile } from './MemberFile';
import { SavingsTab } from '../ui/SavingsTab';
import { ChipFilter, ListTools, SearchBox } from '../ui/ListFilters';
import { matchesText } from '../lib/search';
import { memberZip } from '../lib/memberZip';

const TABS = ['resumen', 'ahorro', 'datos', 'aportaciones', 'creditos', 'historial'];
const OBLIGATION_STATES = [['todas', 'Todas'], ['debe', 'Por pagar'], ['PAGADA', 'Pagadas']] as const;
type ObligationState = (typeof OBLIGATION_STATES)[number][0];
const isObligation = (s: ObligationState, o: ContributionObligation) => (s === 'debe' ? o.status !== 'PAGADA' : s === 'PAGADA' ? o.status === 'PAGADA' : true);
const LOAN_STATES = [['todos', 'Todos'], ['vigentes', 'Vigentes'], ['pendientes', 'Por decidir'], ['terminados', 'Terminados']] as const;
type LoanState = (typeof LOAN_STATES)[number][0];
const isLoan = (s: LoanState, l: LoanView) => (s === 'vigentes' ? l.status === 'DESEMBOLSADO'
  : s === 'pendientes' ? ['SOLICITADO', 'EN_REVISION', 'APROBADO'].includes(l.status)
  : s === 'terminados' ? !['DESEMBOLSADO', 'SOLICITADO', 'EN_REVISION', 'APROBADO'].includes(l.status) : true);

/** Baja en un ZIP la carpeta completa del socio: expediente, ahorro por tipo, préstamos por tipo y número, con sus datos. */
function DownloadAllButton({ memberId }: { memberId: string }) {
  const toast = useToast();
  const [progress, setProgress] = useState<string | null>(null);
  async function run() {
    setProgress('Preparando…');
    try {
      const z = await memberZip(memberId, (done, total) => setProgress(`Bajando ${done} de ${total}…`));
      const url = URL.createObjectURL(z.blob);
      const a = document.createElement('a');
      a.href = url; a.download = z.name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      if (z.missing.length) toast.push('info', `Se descargó, pero faltaron ${z.missing.length} archivos (vea FALTANTES.txt dentro del ZIP).`);
      else toast.push('ok', 'Listo: se descargó la carpeta completa.');
    } catch {
      toast.push('error', 'No se pudo preparar la descarga. Intente de nuevo.');
    } finally {
      setProgress(null);
    }
  }
  return <Button size="lg" icon="download" busy={progress !== null} onClick={() => void run()}>{progress ?? 'Descargar todo (ZIP)'}</Button>;
}

export function MemberProfileScreen({ id, tab }: { id: string; tab: string }) {
  const { can } = useAuth();
  const { productAdmin } = useProductScope();
  const toast = useToast();
  const p = useAsync(() => api.memberProfile(id), [id]);
  const [statusModal, setStatusModal] = useState(false);
  const [activateModal, setActivateModal] = useState(false);
  const act = useSubmit();
  const [oState, setOState] = useState<ObligationState>('todas');
  const [year, setYear] = useState('');
  const [lState, setLState] = useState<LoanState>('todos');
  const [hq, setHq] = useState('');
  // Los filtros son de cada persona: al abrir otra ficha se empieza de cero.
  useEffect(() => { setOState('todas'); setYear(''); setLState('todos'); setHq(''); }, [id]);

  return (
    <Async state={p}>
      {(prof) => {
        const m = prof.member;
        const obligations: ContributionObligation[] = profileObligations(prof);
        const loans: LoanView[] = prof.loans ?? [];
        const c = !Array.isArray(prof.contributions) ? prof.contributions : undefined;
        const cr = prof.credit ?? {};
        const live = loans.filter((l) => l.status === 'DESEMBOLSADO');
        const next = live.flatMap((l) => (l.summary?.next_due ? [{ ...l.summary.next_due, number: l.number }] : [])).sort((a, b) => a.due_date.localeCompare(b.due_date))[0];
        const more: [string, string | number | undefined, boolean][] = [
          ['Aportaciones que puede usar como respaldo', c?.free, true], ['Aportaciones que respaldan préstamos', c?.committed_as_guarantee, true],
          ['Aportaciones por pagar', c?.pending_ordinary, true], ['Préstamos vigentes', cr.active_loans, false],
          ['Intereses acumulados', cr.interest_accrued, true], ['Recargo por atraso', cr.late_due, true], ['Gastos pendientes', cr.fees_due, true]];
        const timeline = prof.timeline ?? [];
        const setTab = (t: string) => navigate(`/members/${id}?tab=${t}`);
        const active = TABS.includes(tab) ? tab : 'resumen';
        const isActive = m.status === 'ACTIVO';
        return (
          <>
            {/* Al imprimir la ficha solo sale la ficha. */}
            <div className={active === 'datos' ? 'no-print' : undefined}>
              <BackLink href={href('/members')}>Todos los afiliados</BackLink>
              <PageHead title={fullName(m)} subtitle={<span>{label(m.kind ?? 'SOCIO')} · Código {m.code} · <StatusBadge status={m.status} />{m.phone ? ` · ${m.phone}` : ''}</span>}
                actions={<>
                  {can('members.read') && <DownloadAllButton memberId={id} />}
                  {can('members.activate') && m.status === 'BORRADOR' && <Button variant="success" size="lg" icon="check" onClick={() => { act.reset(); setActivateModal(true); }}>Activar afiliado</Button>}
                  {can('receipts.write') && isActive && <LinkButton href={href(`/collections?member=${id}`)} variant="primary" size="lg" icon="cash">Registrar un pago</LinkButton>}
                  {can('receipts.write') && isActive && m.kind !== 'CLIENTE' && <LinkButton href={href(`/contributions/new?member=${id}`)} size="lg" icon="coins">Registrar una aportación</LinkButton>}
                  {can('loans.request') && isActive && <LinkButton href={href(`/loans/new?member=${id}`)} size="lg" icon="document">Nueva solicitud de préstamo</LinkButton>}
                </>} />
              {m.status === 'BORRADOR' && (
                <div style={{ marginBottom: '1.25rem' }}><Alert tone="warn" title="Esta persona todavía no está activa">Complete su teléfono, correo, dirección y RTN en «Corregir datos», y luego pulse «Activar afiliado». Mientras tanto no se le pueden registrar pagos.</Alert></div>
              )}
              <div className="stats" style={{ marginBottom: '1.5rem' }}>
                {m.kind === 'CLIENTE'
                  ? <Stat label="Cliente" value="No es socio" note="Solo tiene préstamos; necesita un socio aval" />
                  : <Stat label="Saldo de su cuenta" value={formatMoney(c?.confirmed)} note="Aportes + dividendos − retiros" tone="ok" />}
                <Stat label="Debe en préstamos" value={formatMoney(String(cr.principal_outstanding ?? '0'))} note={live.length ? `${live.length} ${live.length === 1 ? 'préstamo vigente' : 'préstamos vigentes'}` : 'No tiene préstamos vigentes'} tone="warn" />
                <Stat label="Próximo pago" value={next ? formatMoney(next.payment) : 'Ninguno'} note={next ? `El ${formatDate(next.due_date)}` : 'No hay cuotas por vencer'} />
              </div>
            </div>
            <Tabs active={active} onChange={setTab} label="Secciones del afiliado"
              tabs={[{ id: 'resumen', label: 'Resumen' }, ...(m.kind === 'CLIENTE' ? [] : [{ id: 'ahorro', label: 'Cuenta de ahorro' }]), { id: 'datos', label: 'Ficha y documentos' }, { id: 'aportaciones', label: 'Aportaciones del mes' }, { id: 'creditos', label: 'Préstamos' }, { id: 'historial', label: 'Historial' }]}>
              {active === 'ahorro' ? (
                <SavingsTab memberId={id} retired={m.status === 'RETIRADO'} onChanged={p.reload} />
              ) : active === 'datos' ? (
                <div className="stack">
                  {can('members.write') && <div className="no-print"><LinkButton href={href(`/members/${id}/edit`)} icon="document">Corregir datos</LinkButton></div>}
                  <MemberFile member={m} onChanged={p.reload} />
                </div>
              ) : active === 'aportaciones' ? (
                obligations.length === 0 ? <Empty title="Todavía no hay aportaciones preparadas">Se preparan cada mes desde «Pendientes».</Empty> : (
                  <div className="stack tight">
                  <ListTools>
                    <ChipFilter label="Mostrar aportaciones" value={oState} onChange={setOState} options={OBLIGATION_STATES}
                      count={(id) => obligations.filter((o) => isObligation(id, o) && (!year || o.period.startsWith(year))).length} />
                    <SelectField label="Año" value={year} onChange={setYear} placeholder="Todos los años"
                      options={[...new Set(obligations.map((o) => o.period.slice(0, 4)))].sort().reverse().map((y) => ({ value: y, label: y }))} />
                  </ListTools>
                  {obligations.every((o) => !isObligation(oState, o) || (year && !o.period.startsWith(year))) && <Alert tone="info">Ninguna aportación coincide. Pruebe con otra opción o con otro año.</Alert>}
                  <div className="pick-list">
                    {[...obligations].reverse().filter((o) => isObligation(oState, o) && (!year || o.period.startsWith(year))).map((o) => (
                      <div key={o.id} className="item-card">
                        <span className="ic-main"><span className="ic-title">Aportación de {periodLabel(o.period)}</span><span className="ic-sub">Pagó {formatMoney(o.paid)} de {formatMoney(o.expected)} · vence el {formatDate(o.due_date)}</span></span>
                        <span className="ic-side"><StatusBadge status={o.status} /></span>
                      </div>
                    ))}
                  </div>
                  </div>
                )
              ) : active === 'creditos' ? (
                loans.length === 0 ? <Empty title="Esta persona no tiene préstamos">Puede pedir uno con el botón «Nueva solicitud de préstamo».</Empty> : (
                  <div className="stack tight">
                  <ChipFilter label="Mostrar préstamos" value={lState} onChange={setLState} options={LOAN_STATES} count={(id) => loans.filter((l) => isLoan(id, l)).length} />
                  {!loans.some((l) => isLoan(lState, l)) && <Alert tone="info">No tiene préstamos en esta lista. Pruebe con otra opción.</Alert>}
                  <div className="pick-list">
                    {loans.filter((l) => isLoan(lState, l)).map((l) => (
                      <a key={l.id} className="item-card" href={href(`/loans/${l.id}`)}>
                        <span className="ic-main"><span className="ic-title">Préstamo {label(l.product_code)} de {formatMoney(l.principal)}</span><span className="ic-sub">{l.number} · {l.installments} {l.installments === 1 ? 'pago' : 'meses'}{l.disbursement_date ? ` · otorgado el ${formatDate(l.disbursement_date)}` : ''}{l.summary ? ` · saldo ${formatMoney(l.summary.outstanding)}` : l.closed_reason ? ` · ${l.closed_reason}` : ''}</span></span>
                        <span className="ic-side"><StatusBadge status={l.status} /><Icon name="right" /></span>
                      </a>
                    ))}
                  </div>
                  </div>
                )
              ) : active === 'historial' ? (
                timeline.length === 0 ? <Empty title="Todavía no hay movimientos" icon="clock" /> : (
                  <div className="stack tight">
                  <ListTools>
                    <SearchBox label="Buscar en el historial" value={hq} onChange={setHq} placeholder="Por ejemplo: pago, préstamo o nombre de usuario" />
                  </ListTools>
                  {!timeline.some((t) => matchesText(hq, actionLabel(t.action), t.actor, formatDateTime(t.at))) && <Alert tone="info">Nada del historial coincide con «{hq.trim()}».</Alert>}
                  <ol className="timeline">{timeline.filter((t) => matchesText(hq, actionLabel(t.action), t.actor, formatDateTime(t.at))).map((t) => <li key={t.id}><strong>{actionLabel(t.action)}</strong><br /><span className="muted">{formatDateTime(t.at)} · {t.actor}</span></li>)}</ol>
                  </div>
                )
              ) : (
                <div className="stack">
                  {live.length > 0 && (
                    <section aria-labelledby="vig" className="stack tight">
                      <h2 id="vig">Préstamos vigentes</h2>
                      <div className="pick-list">
                        {live.map((l) => (
                          <a key={l.id} className="item-card" href={href(`/loans/${l.id}`)}>
                            <span className="ic-main"><span className="ic-title">{formatMoney(l.principal)} · Préstamo {label(l.product_code)}</span><span className="ic-sub">{l.number}{l.summary?.next_due ? ` · próxima cuota ${formatMoney(l.summary.next_due.payment)} el ${formatDate(l.summary.next_due.due_date)}` : ''}</span></span>
                            <span className="ic-side">{(l.summary?.overdue_days ?? 0) > 0 ? <span className="badge danger">Atrasado</span> : <span className="badge ok">Al día</span>}<Icon name="right" /></span>
                          </a>
                        ))}
                      </div>
                    </section>
                  )}
                  {live.length === 0 && <Alert tone="info">Esta persona no tiene préstamos vigentes.</Alert>}
                  <Disclosure title="Ver más cifras">
                    <div>{more.filter(([, v]) => v !== undefined).map(([l, v, money]) => <div key={l} className="summary-line"><span>{l}</span><strong>{money ? formatMoney(String(v)) : String(v)}</strong></div>)}</div>
                  </Disclosure>
                  {/* Suspender, retirar o reactivar es de gerencia; el administrador de un producto solo activa expedientes nuevos. */}
                  {can('members.activate') && !productAdmin && m.status !== 'BORRADOR' && <div><Button icon="gear" onClick={() => setStatusModal(true)}>Cambiar la situación de esta persona</Button></div>}
                </div>
              )}
            </Tabs>
            {activateModal && (
              <Modal title="Activar afiliado" onClose={() => setActivateModal(false)} busy={act.pending}
                footer={<><Button onClick={() => setActivateModal(false)} disabled={act.pending}>Atrás</Button>
                  <Button variant="success" busy={act.pending} onClick={async () => { const r = await act.run((k) => api.memberActivate(id, k)); if (r) { toast.push('ok', 'La persona ya está activa.'); setActivateModal(false); p.reload(); } }}>Sí, activar</Button></>}>
                <div className="stack">
                  <ConfirmSentence>Va a activar a {fullName(m)}. Desde ese momento se le podrán registrar pagos y préstamos.</ConfirmSentence>
                  {act.error && <ErrorBox error={act.error} />}
                </div>
              </Modal>
            )}
            {statusModal && <StatusModal id={id} name={fullName(m)} current={m.status} onClose={() => setStatusModal(false)} onDone={() => { setStatusModal(false); p.reload(); }} />}
          </>
        );
      }}
    </Async>
  );
}

function StatusModal({ id, name, current, onClose, onDone }: { id: string; name: string; current: string; onClose: () => void; onDone: () => void }) {
  const choices = ['ACTIVO', 'SUSPENDIDO', 'RETIRO_EN_TRAMITE', 'RETIRADO', 'FALLECIDO'].filter((x) => x !== current);
  const [status, setStatus] = useState(current === 'ACTIVO' ? 'SUSPENDIDO' : 'ACTIVO');
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const s = useSubmit();
  const toast = useToast();
  const short = reason.trim().length < 3;
  return (
    <Modal title="Cambiar la situación de esta persona" onClose={onClose} busy={s.pending}
      footer={<><Button onClick={onClose} disabled={s.pending}>Atrás</Button>
        <Button variant="primary" busy={s.pending} onClick={async () => {
          setTried(true);
          if (short) return;
          const r = await s.run((k) => api.memberStatus(id, status, reason.trim(), k));
          if (r) { toast.push('ok', 'Listo, la situación quedó cambiada.'); onDone(); }
        }}>Guardar el cambio</Button></>}>
      <div className="stack">
        <ChoiceGroup label="Nueva situación" value={status} onChange={setStatus} options={choices.map((x) => ({ value: x, label: label(x) }))} />
        <TextField label="¿Por qué hace este cambio?" required value={reason} onChange={setReason} error={tried && short ? 'Escriba el motivo en pocas palabras.' : undefined}
          hint="Queda anotado en el historial. Retirar a una persona no borra sus deudas ni le devuelve sus aportaciones." />
        <ConfirmSentence>Va a cambiar a {name} a «{label(status)}».</ConfirmSentence>
        {s.error && <ErrorBox error={s.error} />}
      </div>
    </Modal>
  );
}
