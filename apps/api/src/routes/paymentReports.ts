import { PaymentReportDecisionInput, PaymentReportGroup, PaymentReportInput } from '@coopasaportes/contracts';
import { z } from 'zod';
import { conflict, notFound } from '../errors.js';
import { decidePaymentReport, listPaymentReports, myPaymentReport, myPaymentReports, reportPaymentProof, reportPayment, staffPaymentReport } from '../handlers/paymentReports.js';
import { selfReceiptDocument } from '../handlers/receipts.js';
import { command, parse, query, type Register } from './kit.js';

const Id = z.object({ id: z.string().min(1) });

/**
 * Pagos reportados desde el portal del socio (decisión del 11-nov-2026).
 * El socio solo reporta y ve lo suyo (el afiliado sale de su usuario, nunca de la URL). El personal ve y decide los pagos de los
 * productos que opera; la autorización se comprueba en el servidor y la base la repite (RLS).
 */
export const paymentReportRoutes: Register = (app, d) => {
  // Portal del socio. El comprobante viene como foto comprimida en la web o PDF; el límite cubre una foto grande en base64.
  app.post('/api/me/payment-reports', { bodyLimit: 4_000_000 }, async (req) => {
    const { idempotency_key, ...payload } = parse(PaymentReportInput, req.body);
    return command(d, req, { name: 'payment_report.create', permission: 'self.read', payload, key: idempotency_key, handler: reportPayment });
  });
  app.get('/api/me/payment-reports', async (req) => query(d, req, 'self.read', myPaymentReports));
  // El recibo de un pago suyo ya aprobado, para verlo e imprimir su copia.
  app.get('/api/me/receipts/:id/document', async (req) => {
    const { id } = parse(Id, req.params);
    return query(d, req, 'self.read', (c) => selfReceiptDocument(c, id));
  });
  app.get('/api/me/payment-reports/:id/proof', async (req) => {
    const { id } = parse(Id, req.params);
    const { data, revision } = await query(d, req, 'self.read', (c) => reportPaymentProof(myPaymentReport(c, id)));
    const data_url = await d.exec.readFile(data.path);
    if (!data_url) throw notFound('Comprobante');
    return { ok: true, data: { ...data, data_url }, revision };
  });

  // Personal: bandejas «Pagos por verificar» de Créditos (group=CREDITO) y de Ahorro (group=AHORRO); sin group, todas.
  app.get('/api/payment-reports', async (req) => {
    const q = parse(z.object({ status: z.enum(['PENDIENTE', 'APROBADO', 'RECHAZADO', 'TODOS']).optional(), member_id: z.string().optional(), group: PaymentReportGroup.optional() }), req.query);
    return query(d, req, ['receipts.write', 'reports.read'], (c) => listPaymentReports(c, q));
  });
  app.get('/api/payment-reports/:id/proof', async (req) => {
    const { id } = parse(Id, req.params);
    const { data, revision } = await query(d, req, ['receipts.write', 'reports.read'], (c) => reportPaymentProof(staffPaymentReport(c, id)));
    const data_url = await d.exec.readFile(data.path);
    if (!data_url) throw notFound('Comprobante');
    return { ok: true, data: { ...data, data_url }, revision };
  });
  // Aprobar o rechazar: primero se lee el comprobante de la carpeta de pendientes; el comando lo mueve a su carpeta definitiva.
  app.post('/api/payment-reports/:id/decide', async (req) => {
    const { id } = parse(Id, req.params);
    const body = parse(PaymentReportDecisionInput, req.body);
    const { data: r } = await query(d, req, 'receipts.write', (c) => staffPaymentReport(c, id));
    if (r.decision) throw conflict('ALREADY_DECIDED', `Este pago ya fue ${r.decision.status === 'APROBADO' ? 'aprobado' : 'rechazado'}`);
    const proof_data_url = await d.exec.readFile(r.proof.path);
    if (!proof_data_url) throw notFound('Comprobante del pago reportado');
    return command(d, req, { name: 'payment_report.decide', permission: 'receipts.write', payload: { id, proof_data_url, ...body }, handler: decidePaymentReport });
  });
};
