import { useEffect, useRef, type ReactNode } from 'react';
import { Icon } from './icons';

/** Pantalla de éxito grande: marca verde, título, número (recibo / solicitud) y botones. */
export function SuccessPanel({ title, number, numberLabel, children, actions }: { title: string; number?: string; numberLabel?: string; children?: ReactNode; actions: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return (
    <div className="success-panel" role="status">
      <div className="sp-ico"><Icon name="check" /></div>
      <h1 ref={ref} tabIndex={-1}>{title}</h1>
      {number && (
        <div>
          {numberLabel && <div className="muted" style={{ fontSize: '1.1rem' }}>{numberLabel}</div>}
          <div className="sp-number">{number}</div>
        </div>
      )}
      {children}
      <div className="sp-actions no-print">{actions}</div>
    </div>
  );
}
