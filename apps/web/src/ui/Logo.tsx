import type { ReactNode } from 'react';
import horizontal from '../assets/brand/coopasaportes-horizontal.svg';
import horizontalBlanco from '../assets/brand/coopasaportes-horizontal-blanco.svg';
import principal from '../assets/brand/coopasaportes-principal.svg';
import principalBlanco from '../assets/brand/coopasaportes-principal-blanco.svg';

const ALT = 'COOPASAPORTES — Cooperativa de Empleados de Pasaportes';

/** Logotipo horizontal: versión a color en claro, versión blanca en oscuro. */
export function LogoHorizontal({ className, decorative }: { className?: string; decorative?: boolean }) {
  const alt = decorative ? '' : ALT;
  return (
    <span className={`logo-horizontal ${className ?? ''}`}>
      <img src={horizontal} alt={alt} className="logo-light" width={556} height={168} />
      <img src={horizontalBlanco} alt={alt} className="logo-dark" width={556} height={168} />
    </span>
  );
}

/**
 * Membrete de documentos imprimibles (recibos, informes, fichas): logotipo, razón social y título del documento.
 * Siempre en blanco y negro sobre papel, con la franja de colores de la marca. `printOnly` lo oculta en pantalla.
 */
export function Membrete({ title, meta, level = 2, printOnly }: {
  title: string; meta?: [string, ReactNode][]; level?: 1 | 2; printOnly?: boolean;
}) {
  const H = level === 1 ? 'h1' : 'h2';
  return (
    <header className={`membrete${printOnly ? ' print-only' : ''}`}>
      <div className="membrete-top">
        <img src={horizontal} alt={ALT} className="membrete-logo" width={556} height={168} />
        <div className="membrete-org">
          <strong>Cooperativa de Empleados<br />de Pasaportes</strong>
          <span>COOPASAPORTES</span>
        </div>
      </div>
      <div className="membrete-stripe" aria-hidden="true" />
      <div className="membrete-doc">
        <H>{title}</H>
        {meta && meta.length > 0 && (
          <dl>{meta.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        )}
      </div>
    </header>
  );
}

/** Pie del membrete: cuándo se emitió el documento y el aviso del entorno. */
export function MembretePie({ note, printOnly }: { note?: ReactNode; printOnly?: boolean }) {
  const emitted = new Date().toLocaleString('es-HN', { dateStyle: 'long', timeStyle: 'short' });
  return (
    <footer className={`membrete-pie${printOnly ? ' print-only' : ''}`}>
      <div className="membrete-stripe" aria-hidden="true" />
      <p>Documento emitido por el sistema coopasaportes el {emitted}{emitted.endsWith('.') ? '' : '.'}{note ? <> {note}</> : null}</p>
    </footer>
  );
}

/** Logo principal (con el nombre completo). En tema oscuro cambia a la versión blanca sobre azul. */
export function LogoPrincipal({ className }: { className?: string }) {
  return (
    <span className={`logo-principal ${className ?? ''}`}>
      <img src={principal} alt={ALT} className="logo-light" width={640} height={360} />
      <img src={principalBlanco} alt={ALT} className="logo-dark" width={640} height={360} />
    </span>
  );
}
