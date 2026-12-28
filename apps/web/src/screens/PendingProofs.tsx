import { useState } from 'react';
import type { Receipt } from '@coopasaportes/contracts';
import { api } from '../api/endpoints';
import { useAsync } from '../lib/useAsync';
import { formatDate, formatMoney } from '../lib/format';
import { href } from '../lib/router';
import { useAuth } from '../auth';
import { Alert, Async, BackLink, Button, Empty, PageHead } from '../ui/basic';
import { Table } from '../ui/Table';
import { AttachProofModal } from '../ui/ReceiptProof';

/** Cobros registrados sin comprobante (carga histórica), para revisarlos y subsanarlos con calma. */
export function PendingProofs() {
  const { can } = useAuth();
  const q = useAsync(async () => {
    const pending = await api.receiptsPendingProof();
    const members = pending.length ? await api.members() : [];
    return { pending, names: new Map(members.map((m) => [m.id, { code: m.code, name: `${m.first_names} ${m.last_names}` }])) };
  }, []);
  const [open, setOpen] = useState<Receipt | null>(null);
  return (
    <>
      <BackLink href={href('/')}>Panel de control</BackLink>
      <PageHead title="Comprobantes pendientes" subtitle="Cobros que se registraron sin comprobante. Al adjuntarlo, el cobro deja de estar en rojo." />
      <Async state={q}>
        {({ pending, names }) => pending.length === 0
          ? <Empty title="No hay comprobantes pendientes" icon="check">Todos los cobros tienen su comprobante.</Empty>
          : (
            <div className="stack">
              <Alert tone="danger" title={`${pending.length} ${pending.length === 1 ? 'cobro' : 'cobros'} por subsanar: ${formatMoney(pending.reduce((s, r) => s + Number(r.total), 0).toFixed(2))}`}>
                Ya cuentan en el saldo del socio y de la cuenta; solo falta el comprobante.
              </Alert>
              <Table caption="Comprobantes pendientes de subsanar" rows={[...pending].sort((a, b) => a.business_date.localeCompare(b.business_date))} rowKey={(r) => r.id}
                rowClassName={() => 'pending-proof'}
                columns={[
                  { key: 'f', header: 'Recibo', render: (r) => <strong>{r.folio}</strong> },
                  { key: 's', header: 'Socio', render: (r) => { const m = names.get(r.member_id); return m ? <a href={href(`/members/${r.member_id}?tab=ahorro`)}>{m.code} · {m.name}</a> : r.member_id; } },
                  { key: 'd', header: 'Fecha', render: (r) => <span style={{ whiteSpace: 'nowrap' }}>{formatDate(r.business_date)}</span> },
                  { key: 'm', header: 'Monto', numeric: true, render: (r) => formatMoney(r.total) },
                  { key: 'r', header: 'Motivo', render: (r) => <span className="small">{r.proof_pending?.reason}</span> },
                  { key: 'a', header: '', render: (r) => (can('receipts.write') ? <Button size="sm" onClick={() => setOpen(r)}>Subsanar</Button> : null) }]} />
            </div>
          )}
      </Async>
      {open && <AttachProofModal receipt={open} onClose={() => setOpen(null)} onDone={() => { setOpen(null); q.reload(); }} />}
    </>
  );
}
