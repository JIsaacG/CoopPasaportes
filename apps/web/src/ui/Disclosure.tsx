import { useId, useState, type ReactNode } from 'react';
import { Icon } from './icons';

/** Sección plegable: lo avanzado queda oculto hasta que la persona lo pida. */
export function Disclosure({ title, children, defaultOpen = false, className }: { title: ReactNode; children: ReactNode; defaultOpen?: boolean; className?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className={`disclosure ${className ?? ''}`}>
      <button type="button" className="dc-btn" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        <span>{title}</span>
        <Icon name="down" />
      </button>
      <div id={id} className="dc-body" role="region" hidden={!open}>{open ? children : null}</div>
    </div>
  );
}
