import type { ReactNode } from 'react';

/** Resumen en una frase antes de guardar: «Va a recibir L 1,388.49 de María López en Caja General». */
export function ConfirmSentence({ children, extra, label = 'Antes de guardar, revise', tone }: { children: ReactNode; extra?: ReactNode; label?: string; tone?: 'danger' }) {
  return (
    <div className={`confirm-sentence ${tone ?? ''}`} role="group" aria-label="Resumen antes de guardar">
      <span className="cs-label">{label}</span>
      <p className="cs-text">{children}</p>
      {extra && <div className="cs-extra">{extra}</div>}
    </div>
  );
}
