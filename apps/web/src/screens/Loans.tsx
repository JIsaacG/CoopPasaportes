import { useMemo, useState } from 'react';
import { api, type LoanView } from '../api/endpoints';
import { useAsync } from '../lib/useAsync';
import { formatDate, formatMoney, fullName, label } from '../lib/format';
import { href } from '../lib/router';
import { useAuth } from '../auth';
import { Async, Empty, LinkButton, PageHead, StatusBadge } from '../ui/basic';
import { Icon } from '../ui/icons';
import { ChipFilter, FilterSummary, ListTools, SearchBox } from '../ui/ListFilters';
import { matchesText } from '../lib/search';

type Filter = 'todos' | 'pendientes' | 'vigentes' | 'atrasados' | 'terminados';
const FILTERS: [Filter, string][] = [['todos', 'Todos'], ['pendientes', 'Por decidir'], ['vigentes', 'Vigentes'], ['atrasados', 'Atrasados'], ['terminados', 'Terminados']];
const matches = (f: Filter, l: LoanView): boolean => {
  switch (f) {
    case 'pendientes': return ['SOLICITADO', 'EN_REVISION', 'APROBADO'].includes(l.status);
    case 'vigentes': return l.status === 'DESEMBOLSADO';
    case 'atrasados': return l.status === 'DESEMBOLSADO' && (l.summary?.overdue_days ?? 0) > 0;
    case 'terminados': return ['CANCELADO_POR_PAGO', 'ANULADO', 'RECHAZADO', 'DESISTIDO', 'APROBACION_VENCIDA'].includes(l.status);
    default: return true;
  }
};

export function Loans({ filter: initial }: { filter?: string | undefined }) {
  const { can } = useAuth();
  const [filter, setFilter] = useState<Filter>(FILTERS.some(([id]) => id === initial) ? (initial as Filter) : 'todos');
  const members = useAsync(() => api.members(), []);
  const names = useMemo(() => new Map((members.data ?? []).map((m) => [m.id, fullName(m)])), [members.data]);
  const loans = useAsync(() => api.loans(), []);
  const [q, setQ] = useState('');
  return (
    <>
      <PageHead title="Préstamos" subtitle="Solicitudes, préstamos vigentes y su estado."
        actions={can('loans.request') ? <LinkButton href={href('/loans/new')} variant="primary" size="lg" icon="plus">Nueva solicitud de préstamo</LinkButton> : undefined} />
      <div className="stack">
        <Async state={loans}>
          {(all) => {
            const found = all.filter((l) => matchesText(q, names.get(l.member_id), l.number, label(l.product_code), l.principal));
            const rows = found.filter((l) => matches(filter, l));
            return (
              <>
                <ListTools>
                  <SearchBox label="Buscar por nombre o número de préstamo" value={q} onChange={setQ} placeholder="Por ejemplo: López o P-0012" />
                  <ChipFilter label="Mostrar" value={filter} onChange={setFilter} options={FILTERS} count={(f) => found.filter((l) => matches(f, l)).length} />
                </ListTools>
                <FilterSummary shown={rows.length} total={all.length} active={q.trim() !== '' || filter !== 'todos'} onClear={() => { setQ(''); setFilter('todos'); }} />
                <div aria-live="polite">
                  {rows.length === 0 ? (
                    <Empty title={q.trim() ? `No encontramos préstamos que digan «${q.trim()}»` : 'No hay préstamos en esta lista'} icon="document">
                      {q.trim() ? 'Revise cómo está escrito, o pruebe con otra de las opciones de arriba.' : filter === 'todos' ? 'Use el botón «Nueva solicitud de préstamo» para pedir el primero.' : 'Pruebe con otra de las opciones de arriba.'}
                    </Empty>
                  ) : (
                    <div className="pick-list">
                      {rows.map((l) => {
                        const late = l.status === 'DESEMBOLSADO' && (l.summary?.overdue_days ?? 0) > 0;
                        return (
                          <a key={l.id} className="item-card" href={href(`/loans/${l.id}`)}>
                            <span className="ic-main">
                              <span className="ic-title">{names.get(l.member_id) ?? 'Afiliado'} · {formatMoney(l.principal)}</span>
                              <span className="ic-sub">Préstamo {label(l.product_code)} · {l.number} · pedido el {formatDate(l.requested_at.slice(0, 10))}</span>
                            </span>
                            <span className="ic-side">{late ? <span className="badge danger">Atrasado {l.summary?.overdue_days} {l.summary?.overdue_days === 1 ? 'día' : 'días'}</span> : <StatusBadge status={l.status} />}<Icon name="right" /></span>
                          </a>
                        );
                      })}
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
