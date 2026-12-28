import type { Permission, ProductCode } from '@coopasaportes/contracts';
import { api } from '../api/endpoints';
import { useAsync } from '../lib/useAsync';
import { useEffect, useRef, useState } from 'react';
import { formatDate, formatDateWithWeekday, greetingName, isFixedWorkingDay, periodLabel, todayIso } from '../lib/format';
import { href } from '../lib/router';
import { AlertRow, Async, LinkButton } from '../ui/basic';
import { Icon, type IconName } from '../ui/icons';
import { useFocusTitle } from '../lib/useFocus';
import { useAuth } from '../auth';
import { HomeReport } from './HomeReport';
import { useProductScope } from '../lib/scope';

/** Forma real de GET /api/dashboard (ver apps/api/src/handlers/queries.ts). */
export interface Dashboard {
  as_of: string;
  members: { active: number; clients?: number; draft: number; total: number };
  contributions: { period: string; expected: string; received: string; pending_count: number; overdue_previous: string };
  portfolio: { active_loans: number; principal_outstanding: string; interest_due: string; late_due: string; overdue_loans: number };
  loans_pending_decision: number;
  /** Pagos reportados desde el portal por verificar (ausente en servidores anteriores). */
  payment_reports_pending?: number;
  /** Los mismos, separados: Créditos (cuota y abono) y Ahorro (aportación y aportaciones). */
  payment_reports_pending_by?: { CREDITO: number; AHORRO: number };
  /** Peticiones de préstamo del portal por responder (ausente en servidores anteriores). */
  loan_requests_pending?: number;
  savings: { regular: string; aportaciones: string; accounts: number };
  users_active: number;
  treasury: { accounts: { id: string; code: string; name: string; kind: string; balance: string }[]; total: string };
  alerts: { level: 'info' | 'warning' | 'danger'; code: string; message: string }[];
}

const TONE = { info: 'info', warning: 'warn', danger: 'danger' } as const;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? 'Buenos días' : h < 19 ? 'Buenas tardes' : 'Buenas noches';
}

/** Cada alerta se dice en una frase y lleva su botón de acción. */
function alertView(a: Dashboard['alerts'][number], d: Dashboard): { text: string; to: string; action: string } {
  const n = Number(/^(\d+)/.exec(a.message)?.[1] ?? '0');
  switch (a.code) {
    case 'LOANS_OVERDUE': return { text: `Hay ${plural(n, 'préstamo atrasado', 'préstamos atrasados')}`, to: '/loans?filter=atrasados', action: 'Ver' };
    case 'LOANS_PENDING': return { text: `Hay ${plural(n, 'solicitud de préstamo esperando', 'solicitudes de préstamo esperando')} su decisión`, to: '/loans?filter=pendientes', action: 'Ver' };
    case 'OBLIGATIONS_NOT_GENERATED': return { text: `Todavía no se prepararon las aportaciones de ${periodLabel(d.contributions.period)}`, to: '/contributions', action: 'Preparar' };
    case 'CONTRIBUTIONS_PENDING_PREVIOUS': return { text: `Hay ${plural(n, 'aportación de un mes anterior sin pagar', 'aportaciones de meses anteriores sin pagar')}`, to: '/contributions', action: 'Ver' };
    default: return { text: a.message, to: '/pending', action: 'Ver' };
  }
}

/** Un enlace dentro de un módulo; se oculta si el usuario no tiene el permiso. */
interface ModLink {
  to: string; icon: IconName; label: string; perm?: Permission; count?: number; urgent?: boolean;
  /** Productos a los que pertenece (basta uno): una cuenta por producto no lo ve si no opera ninguno. */
  products?: ProductCode[];
  /** De toda la cooperativa (cierres, fondos, recordatorios): un administrador de producto no lo ve. */
  coopWide?: true;
}
const SAVINGS: ProductCode[] = ['NORMAL'];
/** Sin cifras del negocio en el inicio: cada módulo dice qué contiene y guarda sus opciones en un submenú. */
interface Module { key: string; title: string; icon: IconName; about: string; links: ModLink[] }

/** Una cuenta de producto (administrador de aportaciones, Cuenta General o General) solo ve estos módulos del panel. */
const PRODUCT_ADMIN_MODULES = new Set(['creditos', 'ahorro']);

/** Los seis módulos del panel. Ahorro y Créditos van separados; cada enlace lleva a una pantalla que ya existe. */
function modules(d: Dashboard): Module[] {
  return [
    {
      key: 'creditos', title: 'Créditos', icon: 'cash', about: 'Pagos, préstamos, solicitudes y mora',
      links: [
        { to: '/collections', icon: 'calendar', label: 'Registrar un pago', perm: 'receipts.write' },
        { to: '/receipts/reported?tipo=credito', icon: 'check', label: 'Pagos por verificar', perm: 'receipts.write', count: d.payment_reports_pending_by?.CREDITO, urgent: true },
        { to: '/loans/requests', icon: 'mail', label: 'Peticiones del portal', perm: 'loans.request', count: d.loan_requests_pending, urgent: true },
        { to: '/loans/new', icon: 'document', label: 'Nueva solicitud de préstamo', perm: 'loans.request' },
        { to: '/loans?filter=pendientes', icon: 'check', label: 'Solicitudes por decidir', perm: 'loans.read', count: d.loans_pending_decision },
        { to: '/loans?filter=vigentes', icon: 'list', label: 'Préstamos vigentes', perm: 'loans.read' },
        { to: '/loans?filter=atrasados', icon: 'alert', label: 'Mora y recuperación', perm: 'loans.read', count: d.portfolio.overdue_loans, urgent: true },
        { to: '/config/reminders', icon: 'mail', label: 'Recordatorios por correo', perm: 'loans.read', coopWide: true },
        { to: '/funds', icon: 'coins', label: 'Dinero para prestar', perm: 'loans.read', coopWide: true }]},
    {
      key: 'ahorro', title: 'Ahorro', icon: 'piggy', about: 'Aportaciones, ahorro por socio y cierres',
      links: [
        { to: '/contributions/new', icon: 'coins', label: 'Registrar una aportación', perm: 'receipts.write', products: SAVINGS },
        { to: '/members', icon: 'piggy', label: 'Ahorro por socio', perm: 'members.read', products: SAVINGS },
        { to: '/contributions', icon: 'list', label: 'Aportaciones pendientes', count: d.contributions.pending_count, products: ['NORMAL'] },
        { to: '/closings', icon: 'percent', label: 'Cierres y dividendos', perm: 'reports.read', coopWide: true },
        { to: '/receipts/reported?tipo=ahorro', icon: 'check', label: 'Pagos por verificar', perm: 'receipts.write', count: d.payment_reports_pending_by?.AHORRO, urgent: true, products: SAVINGS },
        { to: '/receipts/pending', icon: 'alert', label: 'Comprobantes pendientes', perm: 'members.read', products: SAVINGS },
        { to: '/reports', icon: 'chart', label: 'Reportes de ahorro', perm: 'reports.read', products: SAVINGS }]},
    {
      key: 'socios', title: 'Socios', icon: 'people', about: 'Búsqueda, registro y expedientes',
      links: [
        { to: '/members?kind=socios', icon: 'search', label: 'Buscar un socio', perm: 'members.read' },
        { to: '/members?kind=clientes', icon: 'search', label: 'Buscar un no socio', perm: 'members.read' },
        { to: '/members/new', icon: 'user', label: 'Registrar un afiliado', perm: 'members.write' },
        { to: '/members', icon: 'document', label: 'Expediente del socio', perm: 'members.read' },
        { to: '/reports', icon: 'chart', label: 'Reportes de socios', perm: 'reports.read' }]},
    {
      key: 'finanzas', title: 'Contabilidad y Finanzas', icon: 'chart', about: 'Caja y bancos, reportes e informe anual',
      links: [
        { to: '/treasury', icon: 'bank', label: 'Caja y bancos', perm: 'treasury.read' },
        { to: '/reports', icon: 'chart', label: 'Reportes financieros', perm: 'reports.read' },
        { to: '/annual', icon: 'document', label: 'Informe anual', perm: 'reports.read' },
        { to: '/closings', icon: 'percent', label: 'Cierres del período', perm: 'reports.read' },
        { to: '/import', icon: 'swap', label: 'Importación y conciliación', perm: 'reports.read' }]},
    {
      key: 'seguridad', title: 'Seguridad', icon: 'shield', about: 'Usuarios, historial de cambios y respaldo',
      links: [
        { to: '/config/users', icon: 'user', label: 'Usuarios y permisos', perm: 'users.manage' },
        { to: '/config/movements', icon: 'list', label: 'Bitácora de movimientos', perm: 'movements.review' },
        { to: '/config/audit', icon: 'clock', label: 'Historial de cambios', perm: 'audit.read' },
        { to: '/config/backup', icon: 'download', label: 'Respaldo de datos', perm: 'backup.read' },
        { to: '/verify', icon: 'lock', label: 'Verificar un documento', perm: 'loans.read' }]},
    {
      key: 'admin', title: 'Administración', icon: 'gear', about: 'Ajustes, tasas y autorizaciones',
      links: [
        { to: '/config/settings', icon: 'gear', label: 'Ajustes generales', perm: 'settings.write' },
        { to: '/config/products', icon: 'percent', label: 'Tasas y productos', perm: 'products.read' },
        { to: '/pending', icon: 'check', label: 'Pendientes y autorizaciones' },
        { to: '/annual', icon: 'document', label: 'Informes para la Junta', perm: 'reports.read' },
        { to: '/more', icon: 'more', label: 'Más opciones' }]}];
}

/**
 * Tarjeta de módulo: franja de su color, el nombre y qué contiene. Al tocarla despliega su submenú de accesos.
 * Lo urgente (p. ej. préstamos en mora) se avisa en la cabecera aunque el submenú esté cerrado.
 */
function ModuleCard({ m, links, open, onToggle, onClose }: { m: Module; links: ModLink[]; open: boolean; onToggle: () => void; onClose: () => void }) {
  const btn = useRef<HTMLButtonElement>(null);
  const listId = `mod-${m.key}-menu`;
  const urgent = links.reduce((n, l) => n + (l.urgent ? l.count ?? 0 : 0), 0);
  return (
    <article className={`module mod-${m.key}`} data-open={open || undefined}
      onBlur={(e) => { if (open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) onClose(); }}>
      <h2 className="mod-title">
        <button ref={btn} type="button" className="mod-head" aria-expanded={open} aria-controls={listId} onClick={onToggle}>
          <span className="mod-ico" aria-hidden="true"><Icon name={m.icon} /></span>
          <span className="mod-name">{m.title}</span>
          <span className="mod-about">{m.about}</span>
          {urgent > 0 && <span className="ml-count urgent mod-flag">{urgent}<span className="sr-only"> por atender</span></span>}
          <Icon name="down" className="mod-chev" />
        </button>
      </h2>
      <ul className="mod-links" id={listId} hidden={!open}
        onKeyDown={(e) => { if (e.key === 'Escape') { onClose(); btn.current?.focus(); } }}>
        {links.map((l) => (
          <li key={l.label}>
            <a href={href(l.to)}>
              <Icon name={l.icon} className="ml-ico" />
              <span className="ml-label">{l.label}</span>
              {l.count ? <span className={`ml-count ${l.urgent ? 'urgent' : ''}`}>{l.count}</span> : null}
              <Icon name="right" className="ml-go" />
            </a>
          </li>
        ))}
      </ul>
    </article>
  );
}

export function Home() {
  const { user, can } = useAuth();
  const { inScope } = useProductScope();
  const dash = useAsync(() => api.dashboard(), []);
  const name = greetingName(user?.display_name);
  // Administrador de producto: solo Créditos y Ahorro, sin el reporte rápido de toda la cooperativa.
  const productAdmin = user?.role === 'OPERADOR' && Boolean(user.product_scope?.length);
  const visible = (l: ModLink) => (!l.perm || can(l.perm)) && (!l.products || l.products.some(inScope)) && !(productAdmin && l.coopWide);
  const h1 = useFocusTitle<HTMLHeadingElement>();
  /** Un solo submenú abierto a la vez. */
  const [open, setOpen] = useState<string | null>(null);
  // Un clic fuera del submenú abierto lo cierra.
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!(e.target as Element).closest?.('.module[data-open]')) setOpen(null); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  return (
    <div className="stack dash" style={{ gap: '1.4rem' }}>
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1 tabIndex={-1} ref={h1}>Panel de control</h1>
          <p>{greeting()}{name ? `, ${name}` : ''} · {formatDateWithWeekday(todayIso())}{isFixedWorkingDay() && <> · <strong>fecha de trabajo de la demostración</strong> (los datos históricos llegan hasta el {formatDate(todayIso())})</>}</p>
        </div>
      </div>

      <Async state={dash}>
        {(d) => {
          // Los préstamos atrasados no se anuncian aquí: se ven en Créditos › Mora y recuperación.
          const alerts = d.alerts.filter((a) => a.code !== 'LOANS_OVERDUE').sort((a, b) => Number(b.level === 'danger') - Number(a.level === 'danger'));
          return (
            <>
              {alerts.length > 0 && (
                <section aria-label="Avisos" className="stack tight">
                  {alerts.map((a) => {
                    const v = alertView(a, d);
                    return <AlertRow key={a.code} tone={TONE[a.level]} action={<LinkButton href={href(v.to)} size="sm" icon="forward">{v.action}</LinkButton>}>{v.text}</AlertRow>;
                  })}
                </section>
              )}

              <section aria-label="Módulos de la cooperativa" className="modules">
                {modules(d).filter((m) => !productAdmin || PRODUCT_ADMIN_MODULES.has(m.key)).map((m) => {
                  const links = m.links.filter(visible);
                  return links.length > 0 && (
                    <ModuleCard key={m.key} m={m} links={links} open={open === m.key} onToggle={() => setOpen((o) => (o === m.key ? null : m.key))} onClose={() => setOpen(null)} />
                  );
                })}
              </section>

              {!productAdmin && <HomeReport d={d} />}
            </>
          );
        }}
      </Async>
    </div>
  );
}
