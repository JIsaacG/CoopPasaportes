import { useMemo, useState, type ReactNode } from 'react';
import type { Receipt } from '@coopasaportes/contracts';
import { api, type LoanView } from '../api/endpoints';
import { useAsync } from '../lib/useAsync';
import { useSubmit } from '../lib/useSubmit';
import { formatDate, formatDateTime, formatMoney, fullName, isCustomReceiptDate, label, periodLabel, todayIso } from '../lib/format';
import { href } from '../lib/router';
import { useAuth } from '../auth';
import { useProductScope } from '../lib/scope';
import { Alert, Async, Button, Empty, ErrorBox, LinkButton, PageHead, StatusBadge } from '../ui/basic';
import { ConfirmSentence } from '../ui/ConfirmSentence';
import { Disclosure } from '../ui/Disclosure';
import { Icon } from '../ui/icons';
import { Modal } from '../ui/Modal';
import { TextField } from '../ui/Field';
import { ProofButton } from '../ui/ReceiptProof';
import { useToast } from '../ui/Toast';
import { ChipFilter, DateRange, ListTools, SearchBox } from '../ui/ListFilters';
import { inDateRange, matchesText } from '../lib/search';

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="stack tight">
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

const RECEIPT_STATES = [['todos', 'Todos'], ['validos', 'Válidos'], ['anulados', 'Anulados']] as const;
type ReceiptState = (typeof RECEIPT_STATES)[number][0];
const DEBT_STATES = [['todas', 'Todas'], ['PENDIENTE', 'No ha pagado nada'], ['PARCIAL', 'Pagó una parte']] as const;
type DebtState = (typeof DEBT_STATES)[number][0];
const RECEIPTS_SHOWN = 30;

/** Un recibo es de ahorro si no toca ningún préstamo. */
const isSavingsReceipt = (r: Receipt) => !r.allocations.some((a) => a.loan_id);

/** scope «aportaciones» = módulo de Ahorro: solo aportaciones y sus recibos, nada de préstamos. */
export function Pending({ scope }: { scope?: 'aportaciones' }) {
  const { can } = useAuth();
  const toast = useToast();
  const savingsOnly = scope === 'aportaciones';
  const members = useAsync(() => api.members(), []);
  const loans = useAsync(async () => (savingsOnly ? [] : api.loans()), [savingsOnly]);
  // Las aportaciones son de la Cuenta General: el administrador de General o de aportaciones no las ve.
  const seesContributions = useProductScope().inScope('NORMAL');
  const contrib = useAsync(async () => (seesContributions ? api.reportContributions() : null), [seesContributions]);
  const receipts = useAsync(() => api.receipts(), []);
  const gen = useSubmit();
  const [genPeriod, setGenPeriod] = useState<string | null>(null);
  const [otherPeriod, setOtherPeriod] = useState(todayIso().slice(0, 7));
  const [q, setQ] = useState('');
  const [debt, setDebt] = useState<DebtState>('todas');
  const [rState, setRState] = useState<ReceiptState>('todos');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const term = q.trim();
  const noMatch = <Alert tone="info">Nada en esta sección coincide con «{term}».</Alert>;

  const byId = useMemo(() => new Map((members.data ?? []).map((m) => [m.id, m])), [members.data]);
  const byCode = useMemo(() => new Map((members.data ?? []).map((m) => [m.code, m])), [members.data]);
  const nameOf = (id: string) => { const m = byId.get(id); return m ? fullName(m) : 'Afiliado'; };

  async function generate(period: string) {
    const r = await gen.run((k) => api.generateObligations(period, k));
    if (r) { toast.push('ok', `Listo: se prepararon las aportaciones de ${periodLabel(period)}.`); setGenPeriod(null); contrib.reload(); }
  }

  return (
    <>
      {savingsOnly
        ? <PageHead title="Aportaciones pendientes" subtitle="Quién debe su aportación del mes. Los préstamos se ven en el módulo de Créditos." />
        : <PageHead title="Pendientes" subtitle="Lo que necesita su atención." />}
      <div className="stack" style={{ gap: '2rem' }}>
        <ListTools>
          <SearchBox label={savingsOnly ? 'Buscar a una persona o un recibo' : 'Buscar a una persona, un préstamo o un recibo'} value={q} onChange={setQ}
            placeholder={savingsOnly ? 'Por ejemplo: López o el número de recibo' : 'Por ejemplo: López, P-0012 o el número de recibo'} />
        </ListTools>
        {!savingsOnly && <Section id="p-solicitudes" title="Solicitudes de préstamo por decidir">
          <Async state={loans}>
            {(rows) => {
              const waiting = rows.filter((l) => l.status === 'SOLICITADO' || l.status === 'EN_REVISION' || l.status === 'APROBADO');
              if (waiting.length === 0) return <Alert tone="ok">No hay solicitudes esperando.</Alert>;
              const list = waiting.filter((l) => matchesText(q, nameOf(l.member_id), l.number, label(l.product_code)));
              if (list.length === 0) return noMatch;
              return (
                <div className="pick-list">
                  {list.map((l) => (
                    <a key={l.id} className="item-card" href={href(`/loans/${l.id}`)}>
                      <span className="ic-main"><span className="ic-title">{nameOf(l.member_id)}</span><span className="ic-sub">{l.number} · {formatMoney(l.principal)} · Préstamo {label(l.product_code)}</span></span>
                      <span className="ic-side"><StatusBadge status={l.status} /><Icon name="right" /></span>
                    </a>
                  ))}
                </div>
              );
            }}
          </Async>
        </Section>}

        {!savingsOnly && <Section id="p-atrasos" title="Préstamos atrasados">
          <Async state={loans}>
            {(rows) => {
              const allLate = rows.filter((l: LoanView) => l.status === 'DESEMBOLSADO' && (l.summary?.overdue_days ?? 0) > 0);
              if (allLate.length === 0) return <Alert tone="ok">Ningún préstamo tiene atraso. Todo al día.</Alert>;
              const late = allLate.filter((l) => matchesText(q, nameOf(l.member_id), l.number, label(l.product_code)));
              if (late.length === 0) return noMatch;
              return (
                <div className="pick-list">
                  {late.map((l) => (
                    <div key={l.id} className="item-card">
                      <span className="ic-main">
                        <span className="ic-title">{nameOf(l.member_id)}</span>
                        <span className="ic-sub">{l.number} · lleva {l.summary?.overdue_days} {l.summary?.overdue_days === 1 ? 'día' : 'días'} de atraso · debe hoy {formatMoney(l.summary?.total_due)}</span>
                      </span>
                      <span className="ic-side">
                        {can('receipts.write') && <LinkButton href={href(`/collections?member=${l.member_id}`)} size="sm" icon="cash">Registrar un pago</LinkButton>}
                        <a href={href(`/loans/${l.id}`)}>Ver el préstamo</a>
                      </span>
                    </div>
                  ))}
                </div>
              );
            }}
          </Async>
        </Section>}

        {seesContributions && <Section id="p-aportaciones" title={`Aportaciones sin pagar${contrib.data ? ` de ${periodLabel(contrib.data.period)}` : ''}`}>
          <Async state={contrib}>
            {(d) => {
              const unpaid = d.rows.filter((r) => r.status !== 'PAGADA');
              const found = unpaid.filter((r) => matchesText(q, r.member_name, r.member_code));
              const open = found.filter((r) => debt === 'todas' || r.status === debt);
              return (
                <div className="stack tight">
                  {d.rows.length === 0 && (
                    <Alert tone="warn" title={`Todavía no se prepararon las aportaciones de ${periodLabel(d.period)}`}>
                      <p style={{ margin: '.4rem 0 .8rem' }}>Prepárelas para que el sistema sepa quién debe pagar este mes.</p>
                      {can('contributions.write') && <Button variant="primary" icon="calendar" onClick={() => { gen.reset(); setGenPeriod(d.period); }}>Preparar las aportaciones de {periodLabel(d.period)}</Button>}
                    </Alert>
                  )}
                  {d.rows.length > 0 && unpaid.length === 0 && <Alert tone="ok">Todas las aportaciones de {periodLabel(d.period)} están pagadas.</Alert>}
                  {unpaid.length > 0 && <ChipFilter label="Mostrar aportaciones" value={debt} onChange={setDebt} options={DEBT_STATES} count={(id) => found.filter((r) => id === 'todas' || r.status === id).length} />}
                  {unpaid.length > 0 && open.length === 0 && (term ? noMatch : <Alert tone="info">Nadie está en esta lista. Pruebe con otra de las opciones de arriba.</Alert>)}
                  <div className="pick-list">
                    {open.map((r) => {
                      const m = byCode.get(r.member_code);
                      return (
                        <div key={r.id} className="item-card">
                          <span className="ic-main"><span className="ic-title">{r.member_name}</span><span className="ic-sub">Debe {formatMoney(r.pending)} · vence el {formatDate(r.due_date)}</span></span>
                          <span className="ic-side">
                            <StatusBadge status={r.status} />
                            {m && can('receipts.write') && <LinkButton href={href(`/contributions/new?member=${m.id}`)} size="sm" icon="coins">Registrar la aportación</LinkButton>}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            }}
          </Async>
          {can('contributions.write') && (
            <Disclosure title="Opciones avanzadas: preparar las aportaciones de otro mes">
              <div className="stack tight">
                <TextField label="Mes" type="month" value={otherPeriod} onChange={setOtherPeriod} hint="Si ya estaban preparadas, no se repiten." />
                <div><Button disabled={!/^\d{4}-\d{2}$/.test(otherPeriod)} onClick={() => { gen.reset(); setGenPeriod(otherPeriod); }}>Preparar este mes</Button></div>
              </div>
            </Disclosure>
          )}
        </Section>}

        <Section id="p-recibos" title={savingsOnly ? 'Recibos de aportaciones' : 'Recibos anteriores'}>
          <Disclosure title="Ver los recibos que ya se hicieron">
            <Async state={receipts}>
              {(all) => {
                const scoped = savingsOnly ? all.filter(isSavingsReceipt) : all;
                if (scoped.length === 0) return <Empty title="Todavía no hay recibos">Cuando registre {savingsOnly ? 'una aportación' : 'un pago'}, su recibo aparecerá aquí.</Empty>;
                const found = scoped.filter((r) => matchesText(q, r.folio, nameOf(r.member_id), label(r.method), r.total, r.external_ref) && inDateRange(r.business_date, from, to));
                const rows = found.filter((r) => (rState === 'anulados' ? Boolean(r.reversed_by) : rState === 'validos' ? !r.reversed_by : true));
                return (
                <div className="stack tight">
                <ListTools>
                  <ChipFilter label="Mostrar recibos" value={rState} onChange={setRState} options={RECEIPT_STATES}
                    count={(id) => found.filter((r) => (id === 'anulados' ? Boolean(r.reversed_by) : id === 'validos' ? !r.reversed_by : true)).length} />
                  <DateRange from={from} to={to} onFrom={setFrom} onTo={setTo} />
                </ListTools>
                {rows.length === 0 ? <Alert tone="info">Ningún recibo coincide con lo que eligió. Cambie la búsqueda, las fechas o la opción de arriba.</Alert> : (
                <div className="pick-list">
                  {[...rows].sort((a: Receipt, b: Receipt) => b.created_at.localeCompare(a.created_at)).slice(0, RECEIPTS_SHOWN).map((r: Receipt) => (
                    <div key={r.id} className="item-card">
                      <span className="ic-main"><span className="ic-title">Recibo {r.folio}</span><span className="ic-sub">{nameOf(r.member_id)} · {formatDate(r.business_date)}{isCustomReceiptDate(r) ? ` (fecha personalizada; registrado el ${formatDateTime(r.created_at)})` : ''} · {label(r.method)} · {formatMoney(r.total)}</span></span>
                      <span className="ic-side">{r.reversed_by ? <span className="badge danger">Anulado</span> : null}<ProofButton receipt={r} /></span>
                    </div>
                  ))}
                </div>
                )}
                {rows.length > RECEIPTS_SHOWN && <p className="muted" style={{ margin: 0 }}>Se muestran los {RECEIPTS_SHOWN} más recientes de {rows.length}. Escriba el número de recibo o elija fechas para encontrar otros.</p>}
                </div>
                );
              }}
            </Async>
          </Disclosure>
        </Section>
      </div>

      {genPeriod && (
        <Modal title="Preparar aportaciones" onClose={() => setGenPeriod(null)} busy={gen.pending}
          footer={<><Button onClick={() => setGenPeriod(null)} disabled={gen.pending}>Atrás</Button><Button variant="primary" busy={gen.pending} onClick={() => void generate(genPeriod)}>Sí, preparar</Button></>}>
          <div className="stack">
            <ConfirmSentence>Va a preparar las aportaciones de {periodLabel(genPeriod)} para todos los afiliados activos.</ConfirmSentence>
            {gen.error && <ErrorBox error={gen.error} />}
          </div>
        </Modal>
      )}
    </>
  );
}
