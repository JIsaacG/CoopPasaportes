import { useId, type ReactNode } from 'react';
import { Button } from './basic';
import { TextField } from './Field';
import { Icon } from './icons';

/** Fila con el buscador y los filtros de una lista; se acomoda en varias líneas en pantallas pequeñas. No sale al imprimir. */
export function ListTools({ children }: { children: ReactNode }) {
  return <div className="list-tools no-print">{children}</div>;
}

/** Buscador de una lista que ya está en pantalla: filtra mientras se escribe. */
export function SearchBox({ value, onChange, label, placeholder }: { value: string; onChange: (v: string) => void; label: string; placeholder?: string }) {
  const id = useId();
  return (
    <div className="field search-box">
      <label htmlFor={id}>{label}</label>
      <div className="sb-wrap">
        <Icon name="search" />
        <input id={id} type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} autoComplete="off" />
      </div>
    </div>
  );
}

/** Grupo de botones de una sola elección (chips). Con count muestra cuántos hay en cada opción. */
export function ChipFilter<T extends string>({ label, value, onChange, options, count }: {
  label: string; value: T; onChange: (v: T) => void; options: readonly (readonly [T, string])[]; count?: (id: T) => number;
}) {
  return (
    <div className="chips" role="group" aria-label={label}>
      {options.map(([id, text]) => (
        <button key={id} type="button" className="chip" aria-pressed={value === id} onClick={() => onChange(id)}>
          {text}{count && <> <span className="chip-n">{count(id)}</span></>}
        </button>
      ))}
    </div>
  );
}

/** Desde / hasta: los dos son opcionales. */
export function DateRange({ from, to, onFrom, onTo }: { from: string; to: string; onFrom: (v: string) => void; onTo: (v: string) => void }) {
  return (
    <div className="date-range">
      <TextField label="Desde" type="date" value={from} onChange={onFrom} />
      <TextField label="Hasta" type="date" value={to} onChange={onTo} />
    </div>
  );
}

/** «Se muestran 12 de 80» y un botón para volver a ver todo. Solo aparece cuando hay algún filtro puesto. */
export function FilterSummary({ shown, total, active, onClear }: { shown: number; total: number; active: boolean; onClear: () => void }) {
  if (!active) return null;
  return (
    <div className="filter-summary no-print" aria-live="polite">
      <span className="muted">Se muestran {shown} de {total}.</span>
      <Button size="sm" variant="ghost" icon="x" onClick={onClear}>Quitar filtros</Button>
    </div>
  );
}
