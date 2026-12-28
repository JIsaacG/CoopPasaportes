import { useState } from 'react';
import type { ProductDraftInput, ProductVersion } from '@coopasaportes/contracts';
import { api } from '../../api/endpoints';
import { useAuth } from '../../auth';
import { useAsync } from '../../lib/useAsync';
import { useSubmit } from '../../lib/useSubmit';
import { formatDate, label } from '../../lib/format';
import { href, navigate } from '../../lib/router';
import { activeFees, pct } from '../../lib/productText';
import { Alert, Async, BackLink, Button, ErrorBox, PageHead, StatusBadge } from '../../ui/basic';
import { Disclosure } from '../../ui/Disclosure';
import { ProductSummary } from '../../ui/ProductSummary';
import { Table } from '../../ui/Table';
import { useToast } from '../../ui/Toast';
import { ProductEditor } from './ProductEditor';
import { ChipFilter } from '../../ui/ListFilters';

const CODES = ['NORMAL'] as const;

/** Un tipo que todavía no existe se crea vacío y se completa en el mismo formulario. */
function blankInput(code: (typeof CODES)[number]): ProductDraftInput {
  return {
    product_code: code, name: `Préstamo ${label(code)}`, description: '', annual_nominal_rate: null, minimum_principal: null, maximum_principal: null,
    minimum_installments: code === ? 1 : null, maximum_installments: code === ? 1 : null, repayment_frequency: code === ? 'SINGLE' : 'MONTHLY',
    amortization_method: code === ? 'BULLET' : 'LEVEL_PAYMENT', interest_basis: code === ? 'ACT_365_FIXED' : 'PERIODIC_PRORATA',
    late_interest: { enabled: false, annual_nominal_rate: null, grace_days: null, allow_concurrent_ordinary_interest: false },
    fees: [], max_active_loans_per_member: null, guarantee_pct_of_contributions: null, required_documents: [], campaign: null, approval_reference: null};
}

export function Products({ selectedId }: { selectedId?: string | undefined }) {
  const { can } = useAuth();
  const toast = useToast();
  const q = useAsync(() => api.products(), []);
  const [editing, setEditing] = useState<string | null>(null);
  const [historyCode, setHistoryCode] = useState('todos');
  const create = useSubmit();
  const canChange = can('products.write') && can('products.approve');

  async function start(code: (typeof CODES)[number], hasVersions: boolean) {
    if (!hasVersions) {
      const r = await create.run((k) => api.productCreate(blankInput(code), k));
      if (!r) return;
      toast.push('ok', 'Se preparó el formulario. Complete la tasa y los montos.');
      q.reload();
    }
    setEditing(code);
  }

  return (
    <Async state={q}>
      {(rows) => {
        if (editing) {
          return <ProductEditor key={editing} code={editing} versions={rows} onBack={() => setEditing(null)} onChanged={() => q.reload()} />;
        }
        const sorted = [...rows].sort((a, b) => a.product_code.localeCompare(b.product_code) || b.version - a.version);
        return (
          <>
            <BackLink href={href('/more')}>Más opciones</BackLink>
            <PageHead title="Tasas y gastos de préstamos" subtitle="Cuánto interés y qué gastos tiene cada tipo de préstamo." />
            <div className="stack">
              {!canChange && <Alert tone="info">Puede ver las tasas y los gastos, pero su usuario no puede cambiarlos.</Alert>}
              {create.error && <ErrorBox error={create.error} />}
              <div className="stack">
                {CODES.map((code) => {
                  const mine = rows.filter((r) => r.product_code === code).sort((a, b) => b.version - a.version);
                  const inUse: ProductVersion | undefined = mine.find((v) => v.status === 'ACTIVE');
                  const pendingChange = mine.find((v) => v.status === 'DRAFT' || (v.status === 'APPROVED' && (!inUse || v.version > inUse.version)));
                  const shown = inUse ?? mine[0];
                  if (!shown) {
                    return (
                      <section key={code} className="card stack tight" aria-label={`Préstamo ${label(code)}`}>
                        <h2 style={{ margin: 0 }}>Préstamo {label(code)}</h2>
                        <p className="muted" style={{ margin: 0 }}>Todavía no está configurado.</p>
                        {canChange && <div><Button variant="primary" size="lg" busy={create.pending} onClick={() => void start(code, false)}>Configurar</Button></div>}
                      </section>
                    );
                  }
                  return (
                    <section key={code} className="card stack tight" aria-labelledby={`t-${code}`}>
                      <div className="row between">
                        <h2 id={`t-${code}`} style={{ margin: 0 }}>{shown.name}</h2>
                        {inUse ? <span className="badge ok">En uso</span> : <span className="badge warn">Sin usar</span>}
                      </div>
                      <ProductSummary product={shown} />
                      {pendingChange && <Alert tone="warn" title="Hay un cambio sin terminar">Se guardó un cambio de tasa o gastos, pero todavía no está en uso.</Alert>}
                      {canChange && (
                        <div><Button size="lg" icon="percent" variant={pendingChange ? 'primary' : 'default'} onClick={() => void start(code, true)}>{pendingChange ? 'Terminar el cambio' : 'Cambiar tasa o gastos'}</Button></div>
                      )}
                    </section>
                  );
                })}
              </div>

              <Disclosure title="Ver historial de versiones" defaultOpen={Boolean(selectedId)}>
                <div className="stack tight">
                <ChipFilter label="Tipo de préstamo" value={historyCode} onChange={setHistoryCode} options={[['todos', 'Todos'], ...CODES.map((c) => [c, label(c)] as const)]}
                  count={(id) => sorted.filter((p) => id === 'todos' || p.product_code === id).length} />
                <Table<ProductVersion> caption="Versiones anteriores y actuales" rows={sorted.filter((p) => historyCode === 'todos' || p.product_code === historyCode)} rowKey={(p) => p.id}
                  emptyTitle="Todavía no hay versiones" onRowClick={(p) => navigate(`/config/products/${p.id}`)}
                  columns={[
                    { key: 'p', header: 'Tipo', render: (p) => <strong>{p.name}</strong> },
                    { key: 'v', header: 'Versión', numeric: true, render: (p) => `Versión ${p.version}` },
                    { key: 's', header: 'Situación', render: (p) => (p.id === selectedId ? <strong>{label(p.status)} (la que abrió)</strong> : <StatusBadge status={p.status} />) },
                    { key: 'r', header: 'Interés', numeric: true, render: (p) => (p.annual_nominal_rate === null ? 'Sin definir' : p.interest_basis === 'MENSUAL_SALDO' ? `${Number((Number(p.annual_nominal_rate) / 12 * 100).toFixed(4))} % mensual` : `${pct(p.annual_nominal_rate)} al año`) },
                    { key: 'f', header: 'Gastos', render: (p) => { const n = activeFees(p).length; return n ? `${n} ${n === 1 ? 'gasto' : 'gastos'}` : 'Ninguno'; } },
                    { key: 'e', header: 'En uso desde', render: (p) => formatDate(p.effective_from) },
                    { key: 'a', header: 'Acta de aprobación', render: (p) => p.approval_reference ?? '—' }]} />
                </div>
              </Disclosure>
            </div>
          </>
        );
      }}
    </Async>
  );
}
