import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Button } from './basic';

interface WizardProps {
  /** Nombre del asistente, p. ej. «Registrar un pago». */
  name: string;
  /** Nombres cortos de los pasos. */
  steps: string[];
  /** Paso actual (0 es el primero). */
  step: number;
  /** Título grande del paso actual (recibe el foco al cambiar de paso). */
  title: string;
  help?: ReactNode;
  onBack: () => void;
  backLabel?: string;
  /** Botón principal del paso (uno solo por pantalla). */
  primary?: ReactNode;
  children: ReactNode;
}
/** Asistente paso a paso: indicador «Paso 1 de 3», título enfocado, botón «Atrás» siempre visible. */
export function Wizard({ name, steps, step, title, help, onBack, backLabel = 'Atrás', primary, children }: WizardProps) {
  const h = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  const countId = useId();
  useEffect(() => {
    if (first.current) {
      first.current = false;
      if (document.activeElement && document.activeElement !== document.body) return; // no robar el foco a un campo con autoFocus
    }
    h.current?.focus({ preventScroll: false });
  }, [step]);
  return (
    <div className="wizard">
      <div className="wiz-top">
        <span className="wiz-count" id={countId}><span className="sr-only">{name}. </span>Paso {step + 1} de {steps.length}</span>
        <ol className="wiz-steps" aria-label={`Pasos de ${name}`}>
          {steps.map((s, i) => (
            <li key={s} data-state={i < step ? 'done' : i === step ? 'current' : 'todo'} aria-current={i === step ? 'step' : undefined}>
              <span className="bar" aria-hidden="true" />
              <span className="lbl">{s}</span>
            </li>
          ))}
        </ol>
        <h1 className="wiz-title" ref={h} tabIndex={-1} aria-describedby={countId}>{title}</h1>
        {help && <p className="wiz-help">{help}</p>}
      </div>
      {children}
      <div className="wiz-footer">
        <Button size="lg" icon="back" onClick={onBack}>{backLabel}</Button>
        {primary}
      </div>
    </div>
  );
}
