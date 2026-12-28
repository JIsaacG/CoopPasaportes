import { useState } from 'react';
import type { Member } from '@coopasaportes/contracts';
import { api } from '../api/endpoints';
import { useAsync, useDebounced } from '../lib/useAsync';
import { fullName } from '../lib/format';
import { Async, Empty, StatusBadge } from './basic';
import { Icon } from './icons';

/** Tarjeta de una persona: nombre, código, identidad y estado (color + palabra). Botón si lleva onPick; enlace si lleva href. */
export function MemberCard({ member: m, onPick, href }: { member: Member; onPick?: (m: Member) => void; href?: string }) {
  const inner = (
    <>
      <span className="ic-main">
        <span className="ic-title">{fullName(m)}</span>
        <span className="ic-sub">{m.kind === 'CLIENTE' ? 'Cliente (no socio)' : 'Socio'} · Código {m.code}{m.doc_number.startsWith('0000-0000-') ? '' : ` · Identidad ${m.doc_number}`}</span>
      </span>
      <span className="ic-side"><StatusBadge status={m.status} /><Icon name="right" /></span>
    </>
  );
  return href !== undefined
    ? <a className="item-card" href={href}>{inner}</a>
    : <button type="button" className="item-card" onClick={() => onPick?.(m)} aria-label={`${fullName(m)}, código ${m.code}. Elegir`}>{inner}</button>;
}

/** Buscador grande de afiliados por nombre o identidad, con resultados como tarjetas. Con onlySocios oculta a los clientes. */
export function PersonPicker({ onPick, status = 'ACTIVO', autoFocus = true, limit = 8, onlySocios = false }: { onPick: (m: Member) => void; status?: string; autoFocus?: boolean; limit?: number; onlySocios?: boolean }) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q, 250);
  const list = useAsync(() => api.members(dq.trim() || undefined, status), [dq, status]);
  return (
    <div className="stack">
      <div className="field">
        <label htmlFor="person-q">Escriba el nombre o el número de identidad</label>
        <div className="search-big">
          <Icon name="search" />
          <input id="person-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} autoFocus={autoFocus} autoComplete="off" placeholder="Por ejemplo: María" />
        </div>
      </div>
      {onlySocios && <p className="muted" style={{ margin: 0 }}>Solo se muestran los socios. Los clientes (no socios) no hacen aportaciones.</p>}
      <div aria-live="polite">
        <Async state={list}>
          {(all) => {
            const rows = onlySocios ? all.filter((m) => (m.kind ?? 'SOCIO') === 'SOCIO') : all;
            const shown = rows.slice(0, limit);
            if (rows.length === 0) {
              return (
                <Empty title={dq.trim() ? `No encontramos a ${onlySocios ? 'ningún socio' : 'nadie'} que diga «${dq.trim()}»` : `Todavía no hay ${onlySocios ? 'socios' : 'afiliados'} activos`}>
                  {dq.trim() ? 'Revise cómo está escrito el nombre o el número de identidad, o pruebe con una parte más corta.' : 'Agregue o active un afiliado desde la sección Afiliados.'}
                </Empty>
              );
            }
            return (
              <div className="stack tight">
                <p className="muted" style={{ margin: 0 }}>{dq.trim() ? `Encontramos ${rows.length} ${rows.length === 1 ? 'persona' : 'personas'}. Toque a quien busca.` : 'Toque a la persona, o escriba arriba para buscarla.'}</p>
                <div className="pick-list">{shown.map((m) => <MemberCard key={m.id} member={m} onPick={onPick} />)}</div>
                {rows.length > shown.length && <p className="muted" style={{ margin: 0 }}>Se muestran {shown.length} de {rows.length}. Escriba más letras del nombre para ver a las demás.</p>}
              </div>
            );
          }}
        </Async>
      </div>
    </div>
  );
}
