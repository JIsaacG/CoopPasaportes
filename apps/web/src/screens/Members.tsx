import { useState } from 'react';
import type { Member } from '@coopasaportes/contracts';
import { api } from '../api/endpoints';
import { useAsync, useDebounced } from '../lib/useAsync';
import { href } from '../lib/router';
import { useAuth } from '../auth';
import { Async, Empty, LinkButton, PageHead } from '../ui/basic';
import { Icon } from '../ui/icons';
import { MemberCard } from '../ui/PersonPicker';

type Filter = 'todos' | 'activos' | 'otros';
type Kind = 'todos' | 'socios' | 'clientes';
const SHOW = 40;
const KINDS: [Kind, string][] = [['todos', 'Todos'], ['socios', 'Socios'], ['clientes', 'No socios']];
const STATES: [Filter, string][] = [['todos', 'Cualquier estado'], ['activos', 'Activos'], ['otros', 'Otros estados']];
const kindOf = (m: Member): Kind => (m.kind === 'CLIENTE' ? 'clientes' : 'socios');

export function Members({ initialKind }: { initialKind?: string }) {
  const { can } = useAuth();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('todos');
  const [kind, setKind] = useState<Kind>(KINDS.some(([id]) => id === initialKind) ? (initialKind as Kind) : 'todos');
  const dq = useDebounced(q, 250);
  const list = useAsync(() => api.members(dq.trim() || undefined), [dq]);

  return (
    <>
      <PageHead title="Afiliados" subtitle="Busque a una persona para ver su ficha, o agregue a una nueva."
        actions={can('members.write') ? <LinkButton href={href('/members/new')} variant="primary" size="lg" icon="plus">Agregar afiliado</LinkButton> : undefined} />
      <div className="stack">
        <div className="field">
          <label htmlFor="member-q">Buscar por nombre, número de identidad o código</label>
          <div className="search-big">
            <Icon name="search" />
            <input id="member-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} autoFocus autoComplete="off" placeholder="Por ejemplo: López" />
          </div>
        </div>
        <Async state={list}>
          {(all) => {
            const byStatus = all.filter((m) => (filter === 'activos' ? m.status === 'ACTIVO' : filter === 'otros' ? m.status !== 'ACTIVO' : true));
            const count = (k: Kind) => (k === 'todos' ? byStatus.length : byStatus.filter((m) => kindOf(m) === k).length);
            const rows = kind === 'todos' ? byStatus : byStatus.filter((m) => kindOf(m) === kind);
            return (
              <>
                <div className="filter-bar">
                  <div className="chips" role="group" aria-label="Tipo de afiliado">
                    {KINDS.map(([id, text]) => (
                      <button key={id} type="button" className="chip" aria-pressed={kind === id} onClick={() => setKind(id)}>{text} <span className="chip-n">{count(id)}</span></button>
                    ))}
                  </div>
                  <div className="chips" role="group" aria-label="Estado">
                    {STATES.map(([id, text]) => (
                      <button key={id} type="button" className="chip" aria-pressed={filter === id} onClick={() => setFilter(id)}>{text}</button>
                    ))}
                  </div>
                </div>
                <div aria-live="polite">
                  {rows.length === 0 ? (
                    <Empty title={dq.trim() ? `No encontramos a nadie que diga «${dq.trim()}»` : 'No hay afiliados para mostrar'}>
                      {dq.trim() ? 'Revise cómo está escrito, o pruebe con una parte más corta del nombre.' : kind !== 'todos' || filter !== 'todos' ? 'Pruebe con otra de las opciones de arriba.' : 'Use el botón «Agregar afiliado» para registrar a la primera persona.'}
                    </Empty>
                  ) : (
                    <div className="stack tight">
                      <p className="muted" style={{ margin: 0 }}>{rows.length} {rows.length === 1 ? 'persona' : 'personas'}. Toque una para ver su ficha.</p>
                      <div className="pick-list">{rows.slice(0, SHOW).map((m) => <MemberCard key={m.id} member={m} href={href(`/members/${m.id}`)} />)}</div>
                      {rows.length > SHOW && <p className="muted">Se muestran las primeras {SHOW}. Escriba en el buscador para ver a las demás.</p>}
                    </div>
                  )}
                </div>
              </>
            );
          }}
        </Async>
      </div>
    </>
  );
}
