import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from './icons';

export interface Choice { value: string; label: string; sub?: ReactNode }
/** Botones grandes de elección única (grupo de opciones con flechas del teclado). */
export function ChoiceGroup({ label, options, value, onChange }: { label: string; options: Choice[]; value: string; onChange: (v: string) => void }) {
  const id = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const idx = Math.max(0, options.findIndex((o) => o.value === value));
  function onKey(e: KeyboardEvent) {
    let n = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') n = (idx + 1) % options.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') n = (idx - 1 + options.length) % options.length;
    if (n >= 0) { e.preventDefault(); const o = options[n]; if (o) { onChange(o.value); refs.current[n]?.focus(); } }
  }
  return (
    <div>
      <div id={id} className="label" style={{ fontWeight: 700, fontSize: '1.05rem', marginBottom: '.5rem' }}>{label}</div>
      <div className="choices" role="radiogroup" aria-labelledby={id} onKeyDown={onKey}>
        {options.map((o, i) => (
          <button key={o.value} type="button" role="radio" aria-checked={o.value === value} tabIndex={i === idx ? 0 : -1}
            ref={(el) => { refs.current[i] = el; }} className="choice" onClick={() => onChange(o.value)}>
            <span className="ch-tick" aria-hidden="true"><Icon name="check" /></span>
            <span>{o.label}</span>
            {o.sub && <span className="ch-sub">{o.sub}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}
