import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { useFocusTitle } from '../lib/useFocus';
import { friendlyError } from '../lib/friendly';
import { formatMoney, label } from '../lib/format';
import { Icon, type IconName } from './icons';

/* Money: valor decimal (cadena) con formato L 10,000.00 */
export function Money({ value, className, strong }: { value: string | null | undefined; className?: string; strong?: boolean }) {
  const s = formatMoney(value);
  return <span className={`num ${className ?? ''}`} style={strong ? { fontWeight: 700 } : undefined}>{s}</span>;
}

type Tone = 'neutral' | 'info' | 'ok' | 'warn' | 'danger';
const STATUS_TONE: Record<string, Tone> = {
  ACTIVE: 'ok', ACTIVO: 'ok', DESEMBOLSADO: 'info', APPROVED: 'info', APROBADO: 'info', PAGADA: 'ok', CANCELADO_POR_PAGO: 'ok', ANULADO: 'neutral',
  DRAFT: 'neutral', BORRADOR: 'warn', SOLICITADO: 'warn', EN_REVISION: 'warn', PENDIENTE: 'warn', PARCIAL: 'warn', SUSPENDIDO: 'warn', RETIRO_EN_TRAMITE: 'warn',
  RETIRED: 'neutral', RETIRADO: 'neutral', RECHAZADO: 'danger', DESISTIDO: 'neutral', APROBACION_VENCIDA: 'danger', FALLECIDO: 'neutral'};
/** Etiqueta de estado: siempre color y palabra (nunca solo color). */
export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: Tone }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}
export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status] ?? 'neutral'}>{label(status)}</Badge>;
}

interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> { variant?: 'primary' | 'success' | 'danger' | 'ghost' | 'default'; size?: 'sm' | 'md' | 'lg'; busy?: boolean; icon?: IconName }
export function Button({ variant = 'default', size = 'md', busy, icon, children, disabled, className, type = 'button', ...rest }: BtnProps) {
  return (
    <button {...rest} type={type} disabled={disabled || busy} aria-busy={busy || undefined}
      className={`btn ${variant === 'default' ? '' : variant} ${size === 'md' ? '' : size} ${className ?? ''}`}>
      {busy ? <span className="spinner" aria-hidden="true" /> : icon ? <Icon name={icon} /> : null}
      {children}
    </button>
  );
}
/** Enlace con aspecto de botón (misma altura táctil). */
export function LinkButton({ href, variant = 'default', size = 'md', icon, children, className }: { href: string; variant?: BtnProps['variant']; size?: BtnProps['size']; icon?: IconName; children: ReactNode; className?: string }) {
  return (
    <a href={href} className={`btn ${variant === 'default' ? '' : variant} ${size === 'md' ? '' : size} ${className ?? ''}`}>
      {icon && <Icon name={icon} />}{children}
    </a>
  );
}

export function Card({ title, actions, children, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className ?? ''}`}>
      {(title || actions) && (
        <div className="row between" style={{ marginBottom: '.8rem' }}>
          {title && <h2 style={{ margin: 0 }}>{title}</h2>}
          {actions && <div className="row">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Kpi({ label: l, value, note, tone }: { label: string; value: ReactNode; note?: ReactNode; tone?: 'accent' | 'primary' | 'warn' }) {
  return (
    <div className={`card kpi ${tone ?? ''}`}>
      <span className="k-label">{l}</span>
      <span className="k-value">{value}</span>
      {note && <span className="k-note">{note}</span>}
    </div>
  );
}

/** Cifra grande y simple: etiqueta, valor y una nota corta. */
export function Stat({ label: l, value, note, tone }: { label: string; value: ReactNode; note?: ReactNode; tone?: 'warn' | 'ok' }) {
  return (
    <div className={`stat ${tone ?? ''}`}>
      <span className="s-label">{l}</span>
      <span className="s-value">{value}</span>
      {note && <span className="s-note">{note}</span>}
    </div>
  );
}

/** Título de página. Recibe el foco al abrir la pantalla (si nada más lo tiene) para que lectores de pantalla anuncien dónde está. */
export function PageHead({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  const ref = useFocusTitle<HTMLHeadingElement>(title);
  return (
    <div className="page-head">
      <div><h1 ref={ref} tabIndex={-1}>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
      {actions && <div className="row">{actions}</div>}
    </div>
  );
}

/** Enlace «volver» con flecha y texto. */
export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return <a className="back-link" href={href}><Icon name="back" />{children}</a>;
}

/* Estados: carga / vacío / error */
export function Loading({ lines = 4 }: { lines?: number }) {
  return (
    <div role="status" aria-live="polite" aria-label="Cargando">
      <span className="sr-only">Un momento, cargando…</span>
      {Array.from({ length: lines }, (_, i) => <div key={i} className="skeleton" style={{ width: `${95 - i * 12}%` }} />)}
    </div>
  );
}
export function Empty({ title, children, icon = 'search' }: { title: string; children?: ReactNode; icon?: IconName }) {
  return (
    <div className="empty">
      <div className="big" aria-hidden="true"><Icon name={icon} /></div>
      <strong>{title}</strong>
      {children && <p style={{ marginTop: '.4rem' }}>{children}</p>}
    </div>
  );
}

/** Error en lenguaje simple. El código técnico queda en un detalle plegado. */
export function ErrorBox({ error, onRetry, title }: { error: unknown; onRetry?: () => void; title?: string }) {
  const f = friendlyError(error);
  return (
    <div className="alert danger" role="alert">
      <Icon name="alert" />
      <div>
        <strong>{title ?? f.title}</strong>
        <div>{f.message}</div>
        <details className="tech">
          <summary>Detalle técnico (para quien administra el sistema)</summary>
          <pre>{f.technical}</pre>
        </details>
      </div>
      {onRetry && <Button size="sm" onClick={onRetry}>Intentar otra vez</Button>}
    </div>
  );
}
const ALERT_ICON: Record<'info' | 'warn' | 'danger' | 'ok', IconName> = { info: 'info', warn: 'alert', danger: 'alert', ok: 'check' };
export function Alert({ tone = 'info', children, title }: { tone?: 'info' | 'warn' | 'danger' | 'ok'; children: ReactNode; title?: string }) {
  return (
    <div className={`alert ${tone}`} role={tone === 'danger' ? 'alert' : 'note'}>
      <Icon name={ALERT_ICON[tone]} />
      <div>{title && <strong>{title}</strong>}{title && <br />}{children}</div>
    </div>
  );
}
/** Aviso en una frase con su botón de acción: «Hay 1 préstamo atrasado — Ver». */
export function AlertRow({ tone = 'info', children, action }: { tone?: 'info' | 'warn' | 'danger' | 'ok'; children: ReactNode; action: ReactNode }) {
  return (
    <div className={`alert ${tone}`} role={tone === 'danger' ? 'alert' : 'note'}>
      <Icon name={ALERT_ICON[tone]} />
      <div className="alert-row"><span className="ar-text">{children}</span>{action}</div>
    </div>
  );
}

/** Estado de una carga asíncrona. */
export function Async<T>({ state, children, empty }: { state: { data: T | null; error: unknown; loading: boolean; reload: () => void }; children: (d: T) => ReactNode; empty?: ReactNode }) {
  if (state.loading && state.data === null) return <Loading />;
  if (state.error) return <ErrorBox error={state.error} onRetry={state.reload} />;
  if (state.data === null) return <>{empty ?? null}</>;
  return <>{children(state.data)}</>;
}

export function SummaryLine({ label: l, children, total, neg }: { label: ReactNode; children: ReactNode; total?: boolean; neg?: boolean }) {
  return <div className={`summary-line ${total ? 'total' : ''}`}><span>{l}</span><span className={`num ${neg ? 'neg' : ''}`}>{children}</span></div>;
}
