import { useEffect, useRef } from 'react';

/** Da el foco al título de la pantalla al abrirla (si nada más lo tiene), para que lectores de pantalla anuncien dónde está. */
export function useFocusTitle<T extends HTMLElement>(dep?: unknown) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const a = document.activeElement;
    if (!a || a === document.body || a.id === 'contenido') ref.current?.focus({ preventScroll: true });
  }, [dep]);
  return ref;
}

/** Tras un intento fallido de continuar, lleva el foco al primer campo con error. */
export function focusFirstError(): void {
  setTimeout(() => {
    const el = document.querySelector<HTMLElement>('[aria-invalid="true"]');
    el?.focus();
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, 50);
}
