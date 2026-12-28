import { Alert, BackLink, PageHead } from '../ui/basic';
import type { ProductCode } from '@coopasaportes/contracts';
import { useProductScope } from '../lib/scope';
import { BigActionCard } from '../ui/BigActionCard';
import type { IconName } from '../ui/icons';
import { href } from '../lib/router';

/** Formas reales de GET /api/reports/* (apps/api/src/handlers/queries.ts). Las usan el inicio y Pendientes. */
export interface PortfolioRow {
  loan_id: string; number: string; member_code: string; member_name: string; product_code: string; principal: string; outstanding: string;
  interest_due: string; late_due: string; fees_due: string; total_due: string; overdue_days: number; bucket: string; next_due: { due_date: string; payment: string } | null;
}
export interface PortfolioReport { as_of: string; rows: PortfolioRow[]; aging: Record<string, { loans: number; outstanding: string }>; totals: { principal: string; outstanding: string; interest_due: string; late_due: string } }
export interface CashMovement { date: string; entry_id: string; description: string; debit: string; credit: string }
export interface CashReport { from: string | null; to: string | null; total_balance: string; accounts: { id: string; code: string; name: string; kind: string; balance: string; total_in: string; total_out: string; movements: CashMovement[] }[] }
export interface ContribRow { id: string; member_code: string; member_name: string; due_date: string; expected: string; paid: string; pending: string; status: string }
export interface ContribReport { period: string; rows: ContribRow[]; totals: { expected: string; received: string; pending: string } }

/**
 * Un reporte por producto, cada uno en su pantalla. Corresponden a las áreas de PRODUCT_AREAS (packages/contracts):
 * General = préstamo general, reestructura por mora y aportaciones · aportaciones = aportaciones · General = préstamos eventuales.
 */
interface ProductReport { id: string; icon: IconName; title: string; text: string; product: ProductCode }
const REPORTS: ProductReport[] = [
  { id: 'general', icon: 'coins', title: 'General', text: 'Préstamo general, reestructuras por mora y aportaciones', product: 'NORMAL' },
  { id: icon: 'gift', title: 'aportaciones', text: 'aportaciones y sus préstamos', product: },
  { id: 'spin-off', icon: 'bolt', title: 'General', text: 'Préstamos eventuales a un mes', product: }];

/** Reportes listos de cada producto (los demás siguen en preparación). */
const READY: Record<string, { icon: IconName; title: string; text: string; to: string }[]> = {
  general: [
    { icon: 'list', title: 'Ingresos por aportaciones', text: 'Cada aportación del período con fecha, nombre, monto y mes. Se descarga en PDF.', to: '/reports/general/aportaciones' },
    { icon: 'chart', title: 'Aportaciones: total por mes', text: 'El ingreso total de cada mes y el total del año. Se descarga en PDF.', to: '/reports/general/aportaciones?vista=mensual' },
    { icon: 'user', title: 'Aportaciones por persona', text: 'Las aportaciones de cada socio, una por una con fecha y monto, y su total. Se descarga en PDF.', to: '/reports/general/aportaciones?vista=persona' },
    { icon: 'people', title: 'Aportaciones: total por persona', text: 'Cuánto aportó cada socio en el período, cuántas aportaciones hizo y el total de todos. Se descarga en PDF.', to: '/reports/general/aportaciones?vista=persona-total' },
    { icon: 'list', title: 'Préstamos colocados', text: 'Préstamo general y reestructuras: cada préstamo con fecha, nombre, número, plazo, monto y mes. Se descarga en PDF.', to: '/reports/general/prestamos' },
    { icon: 'chart', title: 'Préstamos colocados: total por mes', text: 'Lo prestado en cada mes y el total del año. Se descarga en PDF.', to: '/reports/general/prestamos?vista=mensual' },
    { icon: 'chart', title: 'Intereses generados por persona', text: 'El interés que dejó cada persona con los préstamos generales y reestructuras del año: lo ya cobrado, lo que falta cobrar y el total. Se descarga en PDF.', to: '/reports/general/intereses' }],
  aportaciones: [
    { icon: 'list', title: 'Ingresos por aportaciones', text: 'Cada aportación al aportaciones con fecha, nombre, monto y mes. Se descarga en PDF.', to: '/reports/aportaciones/aportaciones' },
    { icon: 'chart', title: 'Aportaciones: total por mes', text: 'El ingreso total de cada mes y el total del año. Se descarga en PDF.', to: '/reports/aportaciones/aportaciones?vista=mensual' },
    { icon: 'user', title: 'Aportaciones por persona', text: 'Las aportaciones de cada aportante, una por una con fecha y monto, y su total. Se descarga en PDF.', to: '/reports/aportaciones/aportaciones?vista=persona' },
    { icon: 'people', title: 'Aportaciones: total por persona', text: 'Cuánto aportó cada persona en el período, cuántas aportaciones hizo y el total de todos. Se descarga en PDF.', to: '/reports/aportaciones/aportaciones?vista=persona-total' },
    { icon: 'list', title: 'Préstamos colocados', text: 'Préstamos con el aportaciones: cada préstamo con fecha, nombre, número, plazo, monto y mes. Se descarga en PDF.', to: '/reports/aportaciones/prestamos' },
    { icon: 'chart', title: 'Préstamos colocados: total por mes', text: 'Lo prestado en cada mes y el total del año. Se descarga en PDF.', to: '/reports/aportaciones/prestamos?vista=mensual' },
    { icon: 'chart', title: 'Intereses generados por persona', text: 'El interés que dejó cada persona con sus préstamos aportacioness: lo ya cobrado, lo que falta cobrar y el total. Se descarga en PDF.', to: '/reports/aportaciones/intereses' },
    { icon: 'piggy', title: 'Reparto del aportaciones', text: 'Lo que le corresponde a cada aportante: lo ahorrado más su parte de los intereses de los préstamos aportacioness. Provisional; se actualiza con cada pago. Se descarga en PDF.', to: '/reports/aportaciones/reparto' },
    { icon: 'document', title: 'Rendición de cuentas por aportante', text: 'Una hoja por aportante para el sobre del reparto: lo que ahorró cada mes, los intereses que generó y el total a recibir. Se descarga en PDF, un archivo por persona.', to: '/reports/aportaciones/rendicion' }],
  'spin-off': [
    { icon: 'list', title: 'Préstamos colocados', text: 'Préstamos eventuales: cada préstamo con fecha, nombre, número, plazo, monto y mes. Se descarga en PDF.', to: '/reports/spin-off/prestamos' },
    { icon: 'chart', title: 'Préstamos colocados: total por mes', text: 'Lo prestado en cada mes y el total del año. Se descarga en PDF.', to: '/reports/spin-off/prestamos?vista=mensual' },
    { icon: 'chart', title: 'Intereses generados por persona', text: 'El interés que dejó cada persona con sus préstamos General del año: lo ya cobrado, lo que falta cobrar y el total. Se descarga en PDF.', to: '/reports/spin-off/intereses' }]};

function ReportScreen({ r }: { r: ProductReport }) {
  const ready = READY[r.id];
  if (ready) return (
    <>
      <BackLink href={href('/reports')}>Reportes</BackLink>
      <PageHead title={`Reporte ${r.title}`} subtitle={`${r.text}. Elija un reporte; en cada uno puede escoger el año y los meses.`} />
      <div className="big-actions">
        {ready.map((x) => <BigActionCard key={x.to} icon={x.icon} title={x.title} text={x.text} href={href(x.to)} />)}
      </div>
    </>
  );
  return (
    <>
      <BackLink href={href('/reports')}>Reportes</BackLink>
      <PageHead title={`Reporte ${r.title}`} subtitle={r.text} />
      <Alert title="Reporte en preparación">
        <p style={{ margin: '.4rem 0 0' }}>Las reglas de este reporte todavía no están definidas. Cuando se definan, aquí aparecerán sus cifras.</p>
      </Alert>
    </>
  );
}

/** /reports: solo las tres tarjetas. /reports/<producto>: el reporte de ese producto. */
export function Reports({ product }: { product?: string | undefined }) {
  // Una cuenta por producto ve solo el reporte de su producto (el servidor también lo exige).
  const { inScope, productAdmin } = useProductScope();
  const r = REPORTS.find((x) => x.id === product);
  if (r) return <ReportScreen r={r} />;
  return (
    <>
      <BackLink href={href(productAdmin ? '/' : '/more')}>{productAdmin ? 'Inicio' : 'Más opciones'}</BackLink>
      <PageHead title="Reportes" subtitle="Cada producto tiene su propio reporte. Toque el que necesite." />
      <div className="big-actions">
        {REPORTS.filter((x) => inScope(x.product)).map((x) => <BigActionCard key={x.id} icon={x.icon} title={x.title} text={x.text} href={href(`/reports/${x.id}`)} />)}
      </div>
    </>
  );
}
