import { useEffect, useState } from 'react';
import { Button } from './basic';
import { Icon } from './icons';

const EVENTO = 'coopasaportes-theme';

function temaActual(): boolean {
  return (document.documentElement.dataset.theme ?? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark';
}

/** Cambia entre fondo claro y oscuro (se recuerda en este navegador). Con `compact`, solo el sol o la luna. */
export function ThemeToggle({ className, compact }: { className?: string; compact?: boolean }) {
  const [dark, setDark] = useState(temaActual);
  // Varios botones a la vez (barra lateral, barra del teléfono, Más opciones): todos muestran el mismo tema.
  useEffect(() => {
    const sync = () => setDark(temaActual());
    window.addEventListener(EVENTO, sync);
    return () => window.removeEventListener(EVENTO, sync);
  }, []);
  const cambiar = () => {
    const t = dark ? 'light' : 'dark';
    document.documentElement.dataset.theme = t;
    try { window.localStorage.setItem('coopasaportes.theme', t); } catch { /* ignorar */ }
    window.dispatchEvent(new Event(EVENTO));
  };
  if (compact) {
    return (
      <button type="button" className={`theme-btn ${className ?? ''}`} onClick={cambiar}
        aria-label={dark ? 'Cambiar a fondo claro' : 'Cambiar a fondo oscuro'} title={dark ? 'Fondo claro' : 'Fondo oscuro'}>
        <Icon name={dark ? 'sun' : 'moon'} />
      </button>
    );
  }
  return (
    <Button size="sm" className={className} icon={dark ? 'sun' : 'moon'} onClick={cambiar} aria-pressed={dark}>
      {dark ? 'Fondo claro' : 'Fondo oscuro'}
    </Button>
  );
}
