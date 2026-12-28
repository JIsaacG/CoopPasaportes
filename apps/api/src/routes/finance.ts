import { NonNegDec, ProofDataUrl, ReceiptInput, IsoDate } from '@coopasaportes/contracts';
import { z } from 'zod';
import { accrueAll, createAccount, mergeAccounts, transferBetweenAccounts } from '../handlers/admin.js';
import { accountMovements, auditList, backupExport, cashReport, contributionsReport, dashboard, journalList, portfolioReport, visibleAccounts } from '../handlers/queries.js';
import { assertCoopWide } from '../auth/scope.js';
import { movementList, reviewMovements } from '../handlers/movements.js';
import { attachReceiptProof, createReceipt, listReceipts, printReceipt, receiptDocument, reverseReceipt, scopedReceipt } from '../handlers/receipts.js';
import { P } from '../core/repo.js';
import { notFound } from '../errors.js';
import { command, parse, query, type Register } from './kit.js';

const Id = z.object({ id: z.string().min(1) });
const Range = z.object({ from: IsoDate.optional(), to: IsoDate.optional() });
const Limit = z.coerce.number().int().min(1).max(5000).optional();

export const financeRoutes: Register = (app, d) => {
  // Cada cobro trae la foto del comprobante (comprimida en la web); el límite cubre una foto grande en base64.
  app.post('/api/receipts', { bodyLimit: 4_000_000 }, async (req) => {
    const { idempotency_key, ...payload } = parse(ReceiptInput, req.body);
    return command(d, req, { name: 'receipt.create', permission: 'receipts.write', payload, key: idempotency_key, handler: createReceipt });
  });
  app.get('/api/receipts', async (req) => {
    const q = parse(z.object({ member_id: z.string().optional(), limit: Limit, proof_pending: z.enum(['1', 'true']).transform(() => true).optional() }), req.query);
    return query(d, req, ['receipts.write', 'reports.read', 'members.read'], (c) => listReceipts(c, q));
  });
  // El recibo para verlo o reimprimirlo, y el registro de cada impresión (queda en la bitácora: original y reimpresiones).
  app.get('/api/receipts/:id/document', async (req) => {
    const { id } = parse(Id, req.params);
    return query(d, req, ['receipts.write', 'reports.read', 'members.read'], (c) => receiptDocument(c, id));
  });
  app.post('/api/receipts/:id/print', async (req) => {
    const { id } = parse(Id, req.params);
    return command(d, req, { name: 'receipt.print', permission: 'receipts.write', payload: { id }, handler: printReceipt });
  });
  app.get('/api/receipts/:id', async (req) => {
    const { id } = parse(Id, req.params);
    return query(d, req, ['receipts.write', 'reports.read', 'members.read'], (c) => scopedReceipt(c, id));
  });
  app.get('/api/receipts/:id/proof', async (req) => {
    const { id } = parse(Id, req.params);
    const { data: meta, revision } = await query(d, req, ['receipts.write', 'reports.read', 'members.read'], (c) => scopedReceipt(c, id).proof);
    const data_url = meta ? await d.exec.readFile(meta.path ?? P.receiptProof(id)) : null;
    if (!meta || !data_url) throw notFound('Comprobante de pago');
    return { ok: true, data: { ...meta, data_url }, revision };
  });
  // Subsanar: adjuntar el comprobante de un cobro que se registró pendiente.
  app.post('/api/receipts/:id/proof', { bodyLimit: 4_000_000 }, async (req) => {
    const { id } = parse(Id, req.params);
    const { proof_data_url } = parse(z.object({ proof_data_url: ProofDataUrl }), req.body);
    return command(d, req, { name: 'receipt.proof.attach', permission: 'receipts.write', payload: { id, proof_data_url }, handler: attachReceiptProof });
  });
  app.post('/api/receipts/:id/reverse', async (req) => {
    const { id } = parse(Id, req.params);
    const { reason } = parse(z.object({ reason: z.string().min(3, 'Indique el motivo') }), req.body);
    return command(d, req, { name: 'receipt.reverse', permission: 'reverse.write', payload: { id, reason }, handler: reverseReceipt });
  });

  app.get('/api/accounts', async (req) => query(d, req, 'treasury.read', visibleAccounts));
  app.get('/api/accounts/:id/movements', async (req) => {
    const { id } = parse(Id, req.params);
    return query(d, req, 'treasury.read', (c) => accountMovements(c, id));
  });
  app.post('/api/accounts', async (req) => {
    const body = parse(z.object({ code: z.string().min(2).max(16).regex(/^[A-Za-z0-9_-]+$/), name: z.string().min(2), kind: z.enum(['CAJA', 'BANCO']), opening_balance: NonNegDec }), req.body);
    return command(d, req, { name: 'account.create', permission: 'treasury.write', payload: body, handler: createAccount });
  });
  app.post('/api/accounts/merge', async (req) => {
    const body = parse(z.object({ source_ids: z.array(z.string().min(1)).min(2, 'Elija al menos dos cuentas'), code: z.string().min(2).max(16).regex(/^[A-Za-z0-9_-]+$/), name: z.string().min(2), kind: z.enum(['CAJA', 'BANCO']) }), req.body);
    return command(d, req, { name: 'account.merge', permission: 'treasury.write', payload: body, handler: mergeAccounts });
  });
  app.post('/api/accounts/transfer', async (req) => {
    const body = parse(z.object({ from_id: z.string().min(1), to_id: z.string().min(1), amount: NonNegDec, reason: z.string().min(3, 'Indique el motivo') }), req.body);
    return command(d, req, { name: 'account.transfer', permission: 'treasury.write', payload: body, handler: transferBetweenAccounts });
  });
  app.get('/api/journal', async (req) => {
    const q = parse(Range.extend({ limit: Limit }), req.query);
    return query(d, req, 'treasury.read', (c) => { assertCoopWide(c.actor, 'el libro diario'); return journalList(c, q); });
  });

  app.get('/api/dashboard', async (req) => query(d, req, 'reports.read', dashboard));
  app.get('/api/reports/portfolio', async (req) => query(d, req, 'reports.read', portfolioReport));
  app.get('/api/reports/cash', async (req) => {
    const q = parse(Range, req.query);
    return query(d, req, ['reports.read', 'treasury.read'], (c) => cashReport(c, q));
  });
  app.get('/api/reports/contributions', async (req) => {
    const q = parse(z.object({ period: z.string().optional() }), req.query);
    return query(d, req, 'reports.read', (c) => contributionsReport(c, q));
  });
  app.get('/api/audit', async (req) => {
    const q = parse(z.object({ limit: Limit, entity: z.string().optional(), entity_id: z.string().optional(), actor: z.string().optional() }), req.query);
    return query(d, req, 'audit.read', (c) => auditList(c, q));
  });

  app.get('/api/movements', async (req) => {
    const q = parse(z.object({ pending: z.enum(['true', 'false']).optional(), area: z.string().max(40).optional(), actor: z.string().max(120).optional(), limit: Limit }), req.query);
    return query(d, req, 'movements.review', (c) => movementList(c, { ...q, pending: q.pending === 'true' }));
  });
  app.post('/api/movements/review', async (req) => {
    const body = parse(z.object({ audit_ids: z.array(z.string().min(1)).min(1, 'Escoja al menos un movimiento').max(200), note: z.string().max(500).optional() }), req.body);
    return command(d, req, { name: 'movements.review', permission: 'movements.review', payload: body, handler: reviewMovements });
  });

  app.get('/api/backup/export', async (req) => command(d, req, { name: 'backup.export', permission: 'backup.read', payload: {}, handler: backupExport }));
  app.post('/api/jobs/accrue', async (req) =>
    command(d, req, { name: 'accrual.run', permission: 'settings.write', payload: parse(z.object({ date: IsoDate.optional() }), req.body), handler: accrueAll }));
};
