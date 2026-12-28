import {
  LOAN_FOLDER, MEMBER_DOC_LABELS, folderSlug, memberDocRel, memberFolder, proofPlace, receiptProofRel,
  type MemberDocKind, type ProductCode, type Receipt} from '@coopasaportes/contracts';
import { api, type LoanView } from '../api/endpoints';
import { coopApi } from '../api/coop';
import { label, todayIso, toCsv } from './format';
import { buildZip, dataUrlBytes, type ZipEntry } from './zip';

/**
 * Carpeta completa de un socio en un ZIP, con la misma estructura que sus adjuntos en el almacén (ver @coopasaportes/contracts):
 *   <socio>/ficha.csv · recibos.csv · expediente/ · ahorro/{general,aportaciones}/ · prestamos/<tipo>/<numero>/
 * Cada carpeta de ahorro y de préstamo lleva sus comprobantes y una hoja (CSV) con sus movimientos. Lo que no se pudo bajar
 * queda anotado en FALTANTES.txt en lugar de detener la descarga.
 */
export async function memberZip(memberId: string, onProgress?: (done: number, total: number) => void): Promise<{ name: string; blob: Blob; missing: string[] }> {
  const profile = await api.memberProfile(memberId);
  const m = profile.member;
  const who = memberFolder(m);
  const enc = new TextEncoder();
  const entries: ZipEntry[] = [];
  const missing: string[] = [];
  const add = (rel: string, data: Uint8Array) => entries.push({ path: `${who}/${rel}`, data });
  const csv = (rel: string, rows: Record<string, unknown>[], columns?: string[]) => add(rel, enc.encode(toCsv(rows, columns)));

  // Préstamos con su detalle completo (tabla real o calendario).
  const loans: LoanView[] = await Promise.all((profile.loans ?? []).map((l) => api.loanGet(l.id).catch(() => l)));
  const byId = new Map(loans.map((l) => [l.id, l]));
  const loanDir = (l: { product_code: ProductCode; number: string }) => `prestamos/${LOAN_FOLDER[l.product_code]}/${folderSlug(l.number, 24)}`;

  const receipts = (profile.receipts ?? []) as Receipt[];
  const kinds = Object.keys(m.documents ?? {}) as MemberDocKind[];
  const total = kinds.length + receipts.filter((r) => r.proof).length;
  let done = 0;
  const step = () => onProgress?.(++done, total);

  // Ficha del socio: un campo por fila.
  const { documents: _docs, revision: _rev, doc_key: _key, ...ficha } = m;
  csv('ficha.csv', Object.entries(ficha).map(([campo, valor]) => ({ campo, valor })), ['campo', 'valor']);

  // Expediente.
  for (const kind of kinds) {
    try {
      const d = await api.memberDocGet(memberId, kind);
      add(memberDocRel(who, kind, d.content_type), dataUrlBytes(d.data_url));
    } catch { missing.push(`Expediente: ${MEMBER_DOC_LABELS[kind]}`); }
    step();
  }

  // Comprobantes de cada recibo, en la carpeta de su ahorro o de su préstamo.
  const listed: Record<string, unknown>[] = [];
  for (const r of receipts) {
    let rel = '';
    try {
      const place = proofPlace(r.allocations, (id) => {
        const l = byId.get(id);
        if (!l) throw new Error('préstamo no encontrado');
        return l;
      });
      if (r.proof) {
        rel = receiptProofRel(who, place, r.business_date, r.folio, r.proof.content_type);
        const p = await api.receiptProof(r.id);
        add(rel, dataUrlBytes(p.data_url));
      }
    } catch { missing.push(`Comprobante del recibo ${r.folio}`); rel = ''; }
    if (r.proof) step();
    listed.push({
      recibo: r.folio, fecha: r.business_date, forma_de_pago: label(r.method), referencia: r.external_ref, total: r.total,
      concepto: r.allocations.map((a) => `${a.loan_id ? `${byId.get(a.loan_id)?.number ?? 'préstamo'} ` : ''}${label(a.component)} ${a.amount}`).join(' · '),
      anulado: r.reversed_by ? 'sí' : 'no', comprobante: rel || (r.proof_pending && !r.proof ? `PENDIENTE DE SUBSANAR: ${r.proof_pending.reason}` : '')});
  }
  csv('recibos.csv', listed, ['recibo', 'fecha', 'forma_de_pago', 'referencia', 'total', 'concepto', 'anulado', 'comprobante']);

  // Estado de cuenta del ahorro general y del aportaciones (los clientes no tienen ahorro).
  if ((m.kind ?? 'SOCIO') === 'SOCIO') {
    try {
      const s = await coopApi.savings(memberId);
      const isNav = (k: string) => k === || k === ;
      const row = (r: (typeof s.rows)[number], saldo: string) => ({ fecha: r.date, movimiento: label(r.kind === ? 'aportaciones_AHORRO' : r.kind), monto: r.amount, saldo, referencia: r.ref, nota: r.note });
      csv('ahorro/general/estado_de_cuenta.csv', s.rows.filter((r) => !isNav(r.kind)).map((r) => row(r, r.balance)), ['fecha', 'movimiento', 'monto', 'saldo', 'referencia', 'nota']);
      csv('ahorro/aportaciones/estado_de_cuenta.csv', s.rows.filter((r) => isNav(r.kind)).map((r) => row(r, r.aportaciones_balance)), ['fecha', 'movimiento', 'monto', 'saldo', 'referencia', 'nota']);
    } catch { missing.push('Estado de cuenta del ahorro'); }
  }

  // Cada préstamo: resumen y tabla de pagos.
  for (const l of loans) {
    const dir = loanDir(l);
    csv(`${dir}/resumen.csv`, [
      ['Préstamo', l.number], ['Tipo', label(l.product_code)], ['Estado', label(l.status)], ['Monto', l.principal], ['Cuotas', l.installments],
      ['Tasa anual', l.contract?.rate ?? ''], ['Solicitado', l.requested_at.slice(0, 10)], ['Aprobado', l.approved_at?.slice(0, 10) ?? ''],
      ['Desembolsado', l.disbursement_date ?? ''], ['Destino', l.purpose], ['Motivo de cierre', l.closed_reason ?? '']].map(([campo, valor]) => ({ campo, valor })), ['campo', 'valor']);
    if (l.ledger?.length) {
      csv(`${dir}/tabla_de_pagos.csv`, l.ledger.map((x) => ({
        cuota: x.n, vence: x.due_date, saldo_inicial: x.opening, interes: x.interest, pagado: x.paid, capital: x.capital, saldo_final: x.closing,
        pagos: x.payments.map((p) => `${p.date} ${p.amount}${p.ref ? ` (${p.ref})` : ''}`).join(' · '), nota: x.note})), ['cuota', 'vence', 'saldo_inicial', 'interes', 'pagado', 'capital', 'saldo_final', 'pagos', 'nota']);
    } else if (l.schedule?.length) {
      csv(`${dir}/tabla_de_pagos.csv`, l.schedule.map((x) => ({
        cuota: x.n, vence: x.due_date, saldo_inicial: x.opening_balance, capital: x.capital, interes: x.interest, gastos: x.fees, cuota_total: x.payment, saldo_final: x.closing_balance})), ['cuota', 'vence', 'saldo_inicial', 'capital', 'interes', 'gastos', 'cuota_total', 'saldo_final']);
    }
  }

  if (missing.length) add('FALTANTES.txt', enc.encode(`No se pudieron bajar estos archivos:\r\n${missing.map((x) => `- ${x}`).join('\r\n')}\r\n`));
  return { name: `${who}_${todayIso()}.zip`, blob: buildZip(entries), missing };
}
