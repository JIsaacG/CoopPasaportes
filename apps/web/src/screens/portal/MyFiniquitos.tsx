import { api } from '../../api/endpoints';
import { useAsync } from '../../lib/useAsync';
import { formatDate, formatMoney, label } from '../../lib/format';
import { href } from '../../lib/router';
import { Async, BackLink, Badge, Empty, PageHead } from '../../ui/basic';
import { closedDay, FiniquitoDocument } from '../FiniquitoDocument';

/** Finiquitos: los préstamos que el socio o cliente ya terminó de pagar, cada uno con su certificado para descargar. */
export function MyFiniquitos() {
  const q = useAsync(() => api.myFiniquitos(), []);
  return (
    <>
      <BackLink href={href('/')}>Inicio</BackLink>
      <PageHead title="Finiquitos" subtitle="Cuando termina de pagar un préstamo, aquí aparece su certificado de finiquito para descargarlo." />
      <Async state={q}>
        {(list) => list.length === 0 ? (
          <Empty title="Todavía no tiene préstamos terminados" icon="document">
            Cuando cancele un préstamo por completo, su certificado de finiquito aparecerá aquí.
          </Empty>
        ) : (
          <div className="stack tight">
            {list.map((f) => (
              <a key={f.loan_id} className="item-card" href={href(`/my/finiquitos/${f.loan_id}`)}>
                <span className="ic-main">
                  <span className="ic-title">Préstamo {f.number} · {formatMoney(f.principal)}</span>
                  <span className="ic-sub">
                    {label(f.product_code)} · Cancelado el {formatDate(closedDay(f.closed_at))}
                    {f.refinanced_by_number ? ` · Pagado con el préstamo ${f.refinanced_by_number}` : ''}
                  </span>
                </span>
                <span className="ic-side"><Badge tone="ok">Descargar certificado</Badge></span>
              </a>
            ))}
          </div>
        )}
      </Async>
    </>
  );
}

/** Certificado de finiquito de un préstamo propio. */
export function MyFiniquito({ id }: { id: string }) {
  return <FiniquitoDocument load={() => api.myFiniquito(id)} back={{ href: '/my/finiquitos', label: 'Finiquitos' }} />;
}
