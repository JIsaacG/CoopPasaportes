import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';

export interface TabDef { id: string; label: string }
interface TabsProps { tabs: TabDef[]; active: string; onChange: (id: string) => void; children: ReactNode; label?: string }
/** Pestañas con roles ARIA y navegación con flechas / Inicio / Fin. */
export function Tabs({ tabs, active, onChange, children, label = 'Secciones' }: TabsProps) {
  const base = useId();
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const onKey = (e: KeyboardEvent) => {
    const i = tabs.findIndex((t) => t.id === active);
    let n = -1;
    if (e.key === 'ArrowRight') n = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') n = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = tabs.length - 1;
    if (n >= 0) { e.preventDefault(); const t = tabs[n] as TabDef; onChange(t.id); refs.current[t.id]?.focus(); }
  };
  return (
    <div>
      <div className="tabs" role="tablist" aria-label={label} onKeyDown={onKey}>
        {tabs.map((t) => (
          <button key={t.id} ref={(el) => { refs.current[t.id] = el; }} role="tab" id={`${base}-t-${t.id}`} aria-selected={t.id === active}
            aria-controls={`${base}-p-${t.id}`} tabIndex={t.id === active ? 0 : -1} className="tab" onClick={() => onChange(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${base}-p-${active}`} aria-labelledby={`${base}-t-${active}`}>{children}</div>
    </div>
  );
}
