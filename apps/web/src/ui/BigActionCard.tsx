import type { ReactNode } from 'react';
import { Icon, type IconName } from './icons';

interface Props { icon: IconName; title: string; text?: ReactNode; href?: string; onClick?: () => void; main?: boolean; compact?: boolean }
/** Tarjeta-botón grande: icono + título + una frase. Enlace si lleva href; botón si lleva onClick. */
export function BigActionCard({ icon, title, text, href, onClick, main, compact }: Props) {
  const cls = `big-card ${main ? 'main' : ''} ${compact ? 'compact' : ''}`;
  const body = (
    <>
      <span className="bc-ico"><Icon name={icon} /></span>
      <span>
        <span className="bc-title" style={{ display: 'block' }}>{title}</span>
        {text && <span className="bc-text" style={{ display: 'block' }}>{text}</span>}
      </span>
    </>
  );
  return href !== undefined
    ? <a className={cls} href={href}>{body}</a>
    : <button type="button" className={cls} onClick={onClick}>{body}</button>;
}
