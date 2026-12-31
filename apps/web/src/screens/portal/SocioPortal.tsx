import { useState } from 'react';
import type { CalendarRow, InstallmentStatus, MonthlyContribution, SelfAlert } from '@coopasaportes/contracts';
import { api, type SelfAccount } from '../../api/endpoints';
import { useAuth } from '../../auth';
import { useAsync } from '../../lib/useAsync';
import { useFocusTitle } from '../../lib/useFocus';
import { formatDate, formatDateWithWeekday, formatMoney, greetingName, label, periodLabel, todayIso, toCents } from '../../lib/format';
import { href, navigate } from '../../lib/router';
import { pct } from '../../lib/productText';
import { Alert, AlertRow, Async, BackLink, Badge, Empty, LinkButton, PageHead, Stat, StatusBadge, SummaryLine, Money } from '../../ui/basic';
import { BigActionCard } from '../../ui/BigActionCard';
import { CsvButton } from '../../ui/Compare';
import { Disclosure } from '../../ui/Disclosure';
import { LedgerTable, monthlyRateText } from '../../ui/CoopLoan';
import { ScheduleTable } from '../../ui/SimulationView';
import { Table } from '../../ui/Table';
import { SelectField } from '../../ui/Field';
import { ChipFilter } from '../../ui/ListFilters';
import { ExpedienteBanner } from './MyExpediente';

/*
 * Portal del socio: consulta de su propia cuenta. Lo que puede enviar es el reporte de un pago con su comprobante
 * (MyPayments.tsx) y la petición de un préstamo (MyLoanRequests.tsx); ninguno cambia saldos hasta que la cooperativa lo revisa.
 * Todo sale de /api/me/* (el servidor decide de qué socio es la cuenta; la URL no lleva su id).
 */

const ALERT_TONE = { danger: 'danger', warning: 'warn', info: 'info' } as const;
const CAL_TONE: Record<InstallmentStatus, 'ok' | 'danger' | 'warn' | 'info' | 'neutral'> = {
  PAGADA: 'ok', VENCIDA: 'danger', EN_GRACIA: 'warn', PROXIMA: 'info', PARCIAL: 'warn', PENDIENTE: 'neutral'};
const CAL_TEXT: Record<InstallmentStatus, string> = {
  PAGADA: 'Pagada', VENCIDA: 'Vencida (sin pagar)', EN_GRACIA: 'Venció: pague pronto', PROXIMA: 'Próxima a pagar', PARCIAL: 'Abonada en parte', PENDIENTE: 'Por pagar'};

function useAccount() {
  return useAsync(() => api.myAccount(), []);
}

function Alerts({ alerts }: { alerts: SelfAlert[] }) {
  if (!alerts.length) return <Alert tone="ok" title="Está al día">No tiene cuotas atrasadas ni aportaciones pendientes.</Alert>;
  const sorted = [...alerts].sort((a, b) => ['danger', 'warning', 'info'].indexOf(a.level) - ['danger', 'warning', 'info'].indexOf(b.level));
  return (
    <section aria-label="Avisos" className="stack tight">
      {sorted.map((a, i) => (
        <AlertRow key={`${a.code}-${i}`} tone={ALERT_TONE[a.level]}
          action={a.loan_id ? <LinkButton href={href(`/my/loans/${a.loan_id}`)} size="sm" icon="forward">Ver préstamo</LinkButton> : <LinkButton href={href('/my/savings')} size="sm" icon="forward">Ver aportaciones</LinkButton>}>
          {a.level === 'danger' && <strong>Pago atrasado. </strong>}{a.message}
        </AlertRow>
      ))}
    </section>
  );
}

/** Inicio del socio: avisos de impago, saldos y accesos. */
export function PortalHome() {
  const { user } = useAuth();
  const q = useAccount();
  const h1 = useFocusTitle<HTMLHeadingElement>();
  const name = greetingName(user?.display_name);
  return (
    <div className="stack" style={{ gap: '1.8rem' }}>
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1 tabIndex={-1} ref={h1}>Hola{name ? `, ${name}` : ''}</h1>
          <p>{formatDateWithWeekday(todayIso())} · Su cuenta en la cooperativa</p>
        </div>
      </div>
      <Async state={q}>
        {(a) => {
          const live = a.loans.filter((l) => l.status === 'DESEMBOLSADO');
          const owed = live.reduce((t, l) => t + toCents(l.outstanding ?? '0'), 0n);
          const expOk = a.expediente_complete;
          return (
            <>
              {!expOk && <ExpedienteBanner pending={a.expediente_pending} onGo={() => navigate('/my/expediente')} />}
              <Alerts alerts={a.alerts} />
              <div className="stats">
                {expOk
                  ? <Stat label="Sus ahorros (aportaciones)" value={formatMoney(a.savings.balances.regular)} note="Aportes + dividendos − retiros" tone="ok" />
                  : <Stat label="Sus ahorros (aportaciones)" value="—" note="Complete su expediente para verlas" />}
                <Stat label="Lo que debe en préstamos" value={formatMoney((Number(owed) / 100).toFixed(2))} note={live.length ? `${live.length} ${live.length === 1 ? 'préstamo vigente' : 'préstamos vigentes'}` : 'No tiene préstamos vigentes'} tone={a.alerts.some((x) => x.code === 'LOAN_OVERDUE') ? 'warn' : undefined} />
              </div>
              <div className="big-actions">
                {!expOk && <BigActionCard icon="user" title="Completar expediente" text="Actualice sus datos personales para desbloquear sus aportaciones" href={href('/my/expediente')} />}
                {expOk && <BigActionCard icon="cash" title="Mis ahorros" text="Lo que ha aportado mes a mes y el saldo de su cuenta" href={href('/my/savings')} />}
                <BigActionCard icon="document" title="Mis préstamos" text="Saldo, tabla de amortización y calendario de pagos" href={href('/my/loans')} />
                <BigActionCard icon="check" title="Reportar un pago" text="¿Ya depositó? Suba la foto o el PDF del comprobante para que la cooperativa lo verifique" href={href('/my/payments/new')} />
                <BigActionCard icon="plus" title="Pedir un préstamo" text="Escoja el préstamo, cuánto y en cuántos meses; la cooperativa le responde aquí" href={href('/my/requests/new')} />
                <BigActionCard icon="shield" title="Finiquitos" text="Descargue el certificado de cada préstamo que ya terminó de pagar" href={href('/my/finiquitos')} />
              </div>
              <p className="muted small" style={{ margin: 0 }}>{a.member.kind === 'SOCIO' ? 'Socio' : 'Cliente'} {a.member.code} · {a.member.name}. Los pagos que reporta quedan pendientes de verificación; para retiros o correcciones, comuníquese con la cooperativa.</p>
            </>
          );
        }}
      </Async>
    </div>
  );
}

/** Ahorros: saldo, aportaciones mes a mes y registro de cuenta. */
export function MySavings() {
  const q = useAccount();
  return (
    <>
      <BackLink href={href('/')}>Inicio</BackLink>
      <Async state={q}>
        {(a) => !a.expediente_complete ? (
          <div className="stack">
            <PageHead title="Mis ahorros" />
            <ExpedienteBanner pending={a.expediente_pending} onGo={() => navigate('/my/expediente')} />
          </div>
        ) : (
          <>
            <PageHead title="Mis ahorros" subtitle="Cuánto tiene ahorrado y lo que ha aportado cada mes."
              actions={<LinkButton href={href('/my/payments/new?kind=APORTACION')} icon="check">Reportar una aportación</LinkButton>} />
            <SavingsBody a={a} />
          </>
        )}
      </Async>
    </>
  );
}

function SavingsBody({ a }: { a: SelfAccount }) {
  const s = a.savings;
  const [year, setYear] = useState('');
  const allMonths = [...a.monthly].reverse();
  const years = [...new Set(allMonths.map((m) => m.period.slice(0, 4)))];
  const months = allMonths.filter((m) => !year || m.period.startsWith(year));
  const regular = s.rows;
  return (
    <div className="stack">
      <div className="stats">
        <Stat label="Saldo de su cuenta" value={formatMoney(s.balances.regular)} note="Aportes + dividendos − retiros" tone="ok" />
        <Stat label="Total aportado" value={formatMoney(s.balances.aportes)} note={toCents(s.balances.retiros) > 0n ? `Ha retirado ${formatMoney(s.balances.retiros)}` : 'Sin retiros'} />
        <Stat label="Dividendos recibidos" value={formatMoney(s.balances.dividendos)} note="Sumados a su cuenta" />
      </div>
      {s.open_period && (
        <Alert tone="info" title={`Dividendo que lleva ganado en este período: ${formatMoney(s.open_period.estimate)}`}>
          Desde el {formatDate(s.open_period.start)} hasta hoy. Es un estimado: la cifra final se conoce en el cierre del período.
        </Alert>
      )}
      <section className="stack tight">
        <div className="row between"><h2 style={{ margin: 0 }}>Aportaciones mes a mes</h2>
          <CsvButton name={`aportaciones-${a.member.code}`} rows={a.monthly.map((m) => ({ mes: m.period, cuota_del_mes: m.expected ?? '', aportado: m.aportes, retiros: m.retiros, dividendos: m.dividendos, saldo_al_cierre: m.balance, estado: m.obligation_status ?? '' }))} /></div>
        {years.length > 1 && <div style={{ maxWidth: 260 }}><SelectField label="Año" value={year} onChange={setYear} placeholder="Todos los años" options={years.map((y) => ({ value: y, label: y }))} /></div>}
        <Table<MonthlyContribution> caption="Aportaciones mes a mes" rows={months} rowKey={(m) => m.period} stackOnMobile={false} emptyTitle="Todavía no tiene aportaciones" columns={[
          { key: 'p', header: 'Mes', render: (m) => <span style={{ whiteSpace: 'nowrap' }}>{periodLabel(m.period)}</span> },
          { key: 'a', header: 'Aportó', numeric: true, render: (m) => <strong>{formatMoney(m.aportes)}</strong> },
          { key: 'e', header: 'Cuota del mes', numeric: true, render: (m) => (m.expected ? formatMoney(m.expected) : '') },
          { key: 's', header: 'Estado', render: (m) => (m.obligation_status ? <StatusBadge status={m.obligation_status} /> : '') },
          // Retiros y dividendos solo aparecen si alguna vez los hubo (la tabla cabe mejor en pantallas pequeñas).
          ...(months.some((m) => toCents(m.retiros) > 0n) ? [{ key: 'r', header: 'Retiros', numeric: true, render: (m: MonthlyContribution) => (toCents(m.retiros) > 0n ? formatMoney(m.retiros) : '') }] : []),
          ...(months.some((m) => toCents(m.dividendos) > 0n) ? [{ key: 'd', header: 'Dividendos', numeric: true, render: (m: MonthlyContribution) => (toCents(m.dividendos) > 0n ? formatMoney(m.dividendos) : '') }] : []),
          { key: 'b', header: 'Saldo al cierre', numeric: true, render: (m) => formatMoney(m.balance) }]} />
      </section>
      <Disclosure title="Ver cada movimiento (registro de cuenta)">
        {regular.length === 0 ? <Empty title="Todavía no tiene movimientos" /> : (
          <Table caption="Registro de cuenta" rows={[...regular].reverse()} rowKey={(r) => r.id} stackOnMobile={false} columns={[
            { key: 'f', header: 'Fecha', render: (r) => <span style={{ whiteSpace: 'nowrap' }}>{formatDate(r.date)}</span> },
            { key: 'k', header: 'Movimiento', render: (r) => label(r.kind) },
            { key: 'm', header: 'Monto', numeric: true, render: (r) => (r.kind === 'RETIRO' ? `− ${formatMoney(r.amount)}` : formatMoney(r.amount)) },
            { key: 's', header: 'Saldo', numeric: true, render: (r) => <strong>{formatMoney(r.balance)}</strong> }]} />
        )}
      </Disclosure>
      {s.closings.length > 0 && (
        <Disclosure title="Dividendos por período">
          <Table caption="Dividendos por período" rows={[...s.closings].reverse()} rowKey={(c) => c.closing_id} stackOnMobile={false} columns={[
            { key: 'l', header: 'Período', render: (c) => c.label },
            { key: 'a', header: 'Dividendo', numeric: true, render: (c) => <strong>{formatMoney(c.adjusted)}</strong> }]} />
        </Disclosure>
      )}
    </div>
  );
}

/** Lista de préstamos del socio. */
export function MyLoans() {
  const q = useAccount();
  const [show, setShow] = useState<'todos' | 'vigentes' | 'terminados'>('todos');
  return (
    <>
      <BackLink href={href('/')}>Inicio</BackLink>
      <PageHead title="Mis préstamos" subtitle="Toque un préstamo para ver su tabla de amortización y su calendario de pagos." />
      <Async state={q}>
        {(a) => a.loans.length === 0 ? <Empty title="No tiene préstamos" icon="document" /> : (
          <div className="stack tight">
            {a.loans.length > 1 && <ChipFilter label="Mostrar préstamos" value={show} onChange={setShow} options={[['todos', 'Todos'], ['vigentes', 'Vigentes'], ['terminados', 'Terminados']]}
              count={(id) => a.loans.filter((l) => id === 'todos' || (id === 'vigentes') === (l.status === 'DESEMBOLSADO')).length} />}
            {!a.loans.some((l) => show === 'todos' || (show === 'vigentes') === (l.status === 'DESEMBOLSADO')) && <Empty title={show === 'vigentes' ? 'No tiene préstamos vigentes' : 'No tiene préstamos terminados'} icon="document" />}
            {a.loans.filter((l) => show === 'todos' || (show === 'vigentes') === (l.status === 'DESEMBOLSADO')).map((l) => {
              const late = l.overdue_days > 0;
              return (
                <a key={l.id} className="item-card" href={href(`/my/loans/${l.id}`)}>
                  <span className="ic-main">
                    <span className="ic-title">Préstamo {l.number} · {formatMoney(l.principal)}{l.delivery ? ` (entregados ${formatMoney(l.delivery.delivered)})` : ''}</span>
                    <span className="ic-sub">
                      {label(l.product_code)} · {l.installments} {l.installments === 1 ? 'cuota' : 'cuotas'}
                      {l.status === 'DESEMBOLSADO' && <> · Debe {formatMoney(l.outstanding)}{l.next_due && !late ? ` · Próxima cuota ${formatMoney(l.next_due.payment)} el ${formatDate(l.next_due.due_date)}` : ''}</>}
                    </span>
                  </span>
                  <span className="ic-side">
                    {late ? <Badge tone="danger">{l.overdue_days} días de atraso</Badge> : <StatusBadge status={l.status} />}
                  </span>
                </a>
              );
            })}
          </div>
        )}
      </Async>
    </>
  );
}

function CalendarTable({ rows }: { rows: CalendarRow[] }) {
  return (
    <Table<CalendarRow> caption="Calendario de pagos" rows={rows} rowKey={(r) => String(r.n)} stackOnMobile={false} columns={[
      { key: 'n', header: 'Cuota', render: (r) => r.n },
      { key: 'd', header: 'Fecha de pago', render: (r) => <span style={{ whiteSpace: 'nowrap' }}>{formatDate(r.due_date)}</span> },
      { key: 'p', header: 'Monto', numeric: true, render: (r) => formatMoney(r.payment) },
      { key: 's', header: 'Estado', render: (r) => <Badge tone={CAL_TONE[r.status]}>{CAL_TEXT[r.status]}</Badge> },
      { key: 'x', header: 'Detalle', render: (r) => <span className="small">{r.status === 'VENCIDA' ? `${r.days_late} días de atraso${r.partial ? ' · abonada en parte' : ''}` : r.status === 'EN_GRACIA' ? `Venció hace ${r.days_late} ${r.days_late === 1 ? 'día' : 'días'}` : ''}</span> }]} />
  );
}

/** Detalle de un préstamo propio: saldo, alerta de impago, calendario, amortización y tabla real. */
export function MyLoan({ id }: { id: string }) {
  const q = useAsync(() => api.myLoan(id), [id]);
  return (
    <>
      <BackLink href={href('/my/loans')}>Mis préstamos</BackLink>
      <Async state={q}>
        {(l) => {
          const live = l.status === 'DESEMBOLSADO';
          const late = l.overdue_days > 0;
          const vencidas = l.calendar.filter((r) => r.status === 'VENCIDA');
          const grace = l.calendar.find((r) => r.status === 'EN_GRACIA');
          const coop = l.basis === 'MENSUAL_SALDO';
          return (
            <>
              <PageHead title={`Préstamo de ${formatMoney(l.principal)}`} subtitle={<span>{l.number} · {label(l.product_code)} · <StatusBadge status={l.status} /></span>}
                actions={live ? <LinkButton href={href(`/my/payments/new?kind=CUOTA&loan=${l.id}`)} variant="primary" icon="check">Reportar un pago</LinkButton>
                  : l.status === 'CANCELADO_POR_PAGO' ? <LinkButton href={href(`/my/finiquitos/${l.id}`)} variant="primary" icon="download">Certificado de finiquito</LinkButton> : undefined} />
              <div className="stack">
                {late && (
                  <Alert tone="danger" title={`Su préstamo tiene ${l.overdue_days} días de atraso`}>
                    {vencidas.length > 0 ? `${vencidas.length} ${vencidas.length === 1 ? 'cuota vencida' : 'cuotas vencidas'} sin pagar. ` : ''}
                    Monto atrasado: <strong>{formatMoney(l.arrears)}</strong>. Le pedimos ponerse al día lo antes posible para evitar más intereses. Si ya pagó, use «Reportar un pago» y suba su comprobante.
                  </Alert>
                )}
                {!late && grace && <Alert tone="warn" title="Tiene una cuota vencida">La cuota {grace.n} de {formatMoney(grace.payment)} venció el {formatDate(grace.due_date)}. Págela pronto para no caer en atraso.</Alert>}
                {live && (
                  <div className="stats">
                    <Stat label="Lo que debe" value={formatMoney(l.outstanding)} note={coop ? 'Capital + interés no pagado' : 'Sin contar intereses futuros'} />
                    {l.payoff && <Stat label="Para cancelarlo hoy" value={formatMoney(l.payoff)} note="Incluye el interés del mes en curso" />}
                    <Stat label={late ? 'Atrasado' : 'Próxima cuota'} tone={late ? 'warn' : 'ok'}
                      value={late ? formatMoney(l.arrears) : l.next_due ? formatMoney(l.next_due.payment) : 'Ninguna'}
                      note={late ? 'Póngase al día cuanto antes' : l.next_due ? `El ${formatDate(l.next_due.due_date)}` : undefined} />
                  </div>
                )}
                <div className="card stack tight">
                  <h2 style={{ margin: 0 }}>Condiciones</h2>
                  {l.rate && <SummaryLine label="Interés">{coop ? monthlyRateText(l.rate) : `${pct(l.rate)} al año`}</SummaryLine>}
                  {l.disbursement_date && <SummaryLine label={l.delivery ? 'Primera entrega' : 'Fecha de entrega'}>{formatDate(l.disbursement_date)}</SummaryLine>}
                  {l.delivery && <>
                    {l.delivery.draws.map((d, i) => <SummaryLine key={i} label={i === 0 ? 'Entregado el ' + formatDate(d.date) : `Entrega ${i + 1}, el ${formatDate(d.date)}`}><Money value={d.amount} /></SummaryLine>)}
                    <SummaryLine label="Entregado en total"><Money value={l.delivery.delivered} /></SummaryLine>
                    {toCents(l.delivery.pending) > 0n && <SummaryLine label="Falta que la cooperativa le entregue"><Money value={l.delivery.pending} /></SummaryLine>}
                    <p className="muted small" style={{ margin: 0 }}>Su préstamo se entrega por partes: paga interés solo sobre lo que ya recibió. El mes de cada entrega paga el interés de esa parte por los días que la tuvo; su cuota se recalcula con cada entrega y la fecha de la última cuota no cambia.</p>
                  </>}
                  <SummaryLine label="Plazo">{l.installments} {l.installments === 1 ? 'cuota' : 'cuotas'}{l.frequency ? ` (${label(l.frequency).toLowerCase()})` : ''}</SummaryLine>
                  {l.total_to_pay && !coop && <SummaryLine label="Total a pagar según la tabla"><Money value={l.total_to_pay} /></SummaryLine>}
                  <SummaryLine label="Para qué es">{l.purpose}</SummaryLine>
                  {l.guarantor_name && <SummaryLine label="Socio aval">{l.guarantor_name}</SummaryLine>}
                  {l.refinances.length > 0 && <SummaryLine label="Canceló los préstamos">{l.refinances.map((r) => `${r.number} (${formatMoney(r.amount)})`).join(', ')}</SummaryLine>}
                  {l.closed_reason && !live && <SummaryLine label="Terminó">{l.closed_reason}</SummaryLine>}
                </div>
                {live && l.calendar.length > 0 && (
                  <section className="stack tight">
                    <div className="row between"><h2 style={{ margin: 0 }}>Calendario de pagos</h2>
                      <CsvButton name={`calendario-${l.number}`} rows={l.calendar.map((r) => ({ cuota: r.n, fecha: r.due_date, monto: r.payment, estado: CAL_TEXT[r.status], dias_atraso: r.days_late || '' }))} /></div>
                    <CalendarTable rows={l.calendar} />
                  </section>
                )}
                {l.schedule.length > 0 && (
                  <section className="stack tight">
                    <div className="row between"><h2 style={{ margin: 0 }}>Tabla de amortización</h2>
                      <CsvButton name={`amortizacion-${l.number}`} rows={l.schedule.map((r) => ({ cuota: r.n, fecha: r.due_date, cuota_total: r.payment, capital: r.capital, interes: r.interest, gastos: r.fees, saldo: r.closing_balance }))} /></div>
                    <ScheduleTable rows={l.schedule} caption="Tabla de amortización" />
                  </section>
                )}
                {coop && l.ledger.length > 0 && (
                  <Disclosure title="Ver lo que pasó cada mes (pagos aplicados)">
                    <LedgerTable lines={l.ledger} caption="Pagos aplicados" />
                    <p className="muted small">Cada pago se aplica primero al interés del mes y lo demás al capital. Si un mes no se paga, el interés se suma al saldo.</p>
                  </Disclosure>
                )}
                {l.status === 'SOLICITADO' || l.status === 'EN_REVISION' ? <Alert tone="info">Su solicitud está en revisión. La tabla definitiva queda fija cuando se aprueba.</Alert> : null}
              </div>
            </>
          );
        }}
      </Async>
    </>
  );
}
