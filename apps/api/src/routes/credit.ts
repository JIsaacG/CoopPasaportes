import { HistoricalLoanInput, LoanApplicationInput, LoanDisburseInput, LoanDrawInput, LoanDrawReasonInput, LoanSurplusInput, LoanVoidInput, ProductDraftInput, SimulateInput, IsoDate } from '@coopasaportes/contracts';
import { z } from 'zod';
import { approveProduct, activateProduct, createProduct, listProducts, newProductVersion, retireProduct, updateProductDraft } from '../handlers/products.js';
import { lendingMoves, lendingView } from '../handlers/funds.js';
import { applyLoan, approveLoan, closeDraws, disburseLoan, drawLoan, getLoan, listLoans, quotePayoff, registerHistoricalLoan, rejectLoan, reverseDraw, scopedLoan, simulateLoan, voidHistoricalLoan, addLoanSurplus } from '../handlers/loans.js';
import { inProductScope } from '../auth/scope.js';
import { finiquitoDoc } from '../handlers/finiquitos.js';
import { sealLoan, verifySeal } from '../core/seal.js';
import { command, parse, query, type Register } from './kit.js';

const Id = z.object({ id: z.string().min(1) });
const Reason = z.object({ reason: z.string().min(3, 'Indique el motivo') });

export const creditRoutes: Register = (app, d) => {
  app.get('/api/products', async (req) => {
    const q = parse(z.object({ code: z.string().optional(), status: z.string().optional() }), req.query);
    return query(d, req, 'products.read', (c) => listProducts(c, q));
  });
  app.post('/api/products', async (req) => command(d, req, { name: 'product.create', permission: 'products.write', payload: parse(ProductDraftInput, req.body), handler: createProduct }));
  app.put('/api/products/:id', async (req) => {
    const { id } = parse(Id, req.params);
    const { revision, ...patch } = parse(ProductDraftInput.partial().extend({ revision: z.number().int().optional() }), req.body);
    return command(d, req, { name: 'product.update', permission: 'products.write', payload: { id, patch, revision }, handler: updateProductDraft });
  });
  app.post('/api/products/:id/new-version', async (req) => command(d, req, { name: 'product.new_version', permission: 'products.write', payload: parse(Id, req.params), handler: newProductVersion }));
  app.post('/api/products/:id/approve', async (req) => {
    const { id } = parse(Id, req.params);
    const body = parse(z.object({ approval_reference: z.string().optional() }), req.body);
    return command(d, req, { name: 'product.approve', permission: 'products.approve', payload: { id, ...body }, handler: approveProduct });
  });
  app.post('/api/products/:id/activate', async (req) => {
    const { id } = parse(Id, req.params);
    const body = parse(z.object({ effective_from: IsoDate.optional() }), req.body);
    return command(d, req, { name: 'product.activate', permission: 'products.approve', payload: { id, ...body }, handler: activateProduct });
  });
  app.post('/api/products/:id/retire', async (req) => command(d, req, { name: 'product.retire', permission: 'products.approve', payload: parse(Id, req.params), handler: retireProduct }));

  /* Dinero para prestar: el de las cuentas de caja y bancos, donde entran los aportes y los pagos. */
  app.get('/api/funds', async (req) => query(d, req, ['loans.read', 'products.read', 'treasury.read'], lendingView));
  app.get('/api/funds/moves', async (req) => {
    const q = parse(z.object({ account_id: z.string().min(1).optional(), limit: z.coerce.number().int().min(1).max(1000).optional() }), req.query);
    return query(d, req, ['loans.read', 'products.read', 'treasury.read'], (c) => lendingMoves(c, q));
  });

  app.post('/api/loans/simulate', async (req) => {
    const body = parse(SimulateInput, req.body);
    return query(d, req, 'loans.request', (c) => simulateLoan(c, body));
  });
  app.get('/api/loans', async (req) => {
    const q = parse(z.object({ status: z.string().optional(), member_id: z.string().optional() }), req.query);
    return query(d, req, 'loans.read', (c) => listLoans(c, q));
  });
  app.post('/api/loans', async (req) => {
    const { idempotency_key, ...payload } = parse(LoanApplicationInput, req.body);
    return command(d, req, { name: 'loan.request', permission: 'loans.request', payload, key: idempotency_key, handler: applyLoan });
  });
  /** Carga histórica (solo gerencia): préstamo ya entregado, desembolsado en su fecha real. */
  app.post('/api/loans/historical', async (req) => {
    const { idempotency_key, ...payload } = parse(HistoricalLoanInput, req.body);
    return command(d, req, { name: 'loan.historical', permission: 'loans.disburse', payload, key: idempotency_key, handler: registerHistoricalLoan });
  });
  app.get('/api/loans/:id', async (req) => {
    const { id } = parse(Id, req.params);
    return query(d, req, 'loans.read', (c) => getLoan(c, id));
  });
  /** Sello de seguridad del documento imprimible del préstamo (etapa actual). */
  app.get('/api/loans/:id/seal', async (req) => {
    const { id } = parse(Id, req.params);
    return query(d, req, 'loans.read', (c) => sealLoan(d.config.sealSecret, scopedLoan(c, id)));
  });
  /** Certificado de finiquito de un préstamo cancelado (el mismo que descarga el socio o cliente en su portal). */
  app.get('/api/loans/:id/finiquito', async (req) => {
    const { id } = parse(Id, req.params);
    return query(d, req, 'loans.read', (c) => finiquitoDoc(c, d.config.sealSecret, scopedLoan(c, id)));
  });
  /** Comprueba el código impreso en un documento de préstamo. */
  app.get('/api/documents/verify', async (req) => {
    const { code } = parse(z.object({ code: z.string().min(1, 'Escriba el código') }), req.query);
    return query(d, req, 'loans.read', (c) => {
      // Una cuenta por producto verifica solo documentos de su producto.
      const hit = verifySeal(d.config.sealSecret, c.repo.loans().filter((l) => inProductScope(c.actor, l.product_code)), code);
      if (!hit) return { valid: false as const };
      const { loan, stage } = hit;
      const m = c.repo.member(loan.member_id);
      return {
        valid: true as const, stage, loan_id: loan.id, number: loan.number, status: loan.status, principal: loan.principal,
        installments: loan.installments, member_name: `${m.first_names} ${m.last_names}`, member_code: m.code,
        requested_at: loan.requested_at, approved_at: loan.approved_at, disbursed_at: loan.disbursed_at,
        closed_at: loan.closed_at, closed_reason: loan.closed_reason ?? null};
    });
  });
  app.post('/api/loans/:id/approve', async (req) => command(d, req, { name: 'loan.approve', permission: 'loans.approve', payload: parse(Id, req.params), handler: approveLoan }));
  app.post('/api/loans/:id/reject', async (req) => {
    const { id } = parse(Id, req.params);
    return command(d, req, { name: 'loan.reject', permission: 'loans.approve', payload: { id, ...parse(Reason, req.body) }, handler: rejectLoan });
  });
  // Excedente de un préstamo anterior al sistema (solo gerencia; el handler lo verifica).
  app.post('/api/loans/:id/surplus', async (req) => {
    const { id } = parse(Id, req.params);
    return command(d, req, { name: 'loan.surplus', permission: 'loans.disburse', payload: { id, ...parse(LoanSurplusInput, req.body) }, handler: addLoanSurplus });
  });
  // Anular un préstamo de carga histórica cargado por error (solo gerencia; el handler lo verifica).
  app.post('/api/loans/:id/void', async (req) => {
    const { id } = parse(Id, req.params);
    return command(d, req, { name: 'loan.void', permission: 'loans.disburse', payload: { id, ...parse(LoanVoidInput, req.body) }, handler: voidHistoricalLoan });
  });
  app.post('/api/loans/:id/disburse', async (req) => {
    const { id } = parse(Id, req.params);
    const body = parse(LoanDisburseInput, req.body);
    return command(d, req, { name: 'loan.disburse', permission: 'loans.disburse', payload: { id, ...body }, handler: disburseLoan });
  });
  /* Préstamo entregado por partes (decisión del 4-dic-2026): otra entrega, anular la última (solo gerencia, lo verifica el
     handler) y dejar de entregar lo que falta (quien aprueba créditos). */
  app.post('/api/loans/:id/draws', async (req) => {
    const { id } = parse(Id, req.params);
    return command(d, req, { name: 'loan.draw', permission: 'loans.disburse', payload: { id, ...parse(LoanDrawInput, req.body) }, handler: drawLoan });
  });
  app.post('/api/loans/:id/draws/reverse', async (req) => {
    const { id } = parse(Id, req.params);
    return command(d, req, { name: 'loan.draw_reverse', permission: 'loans.disburse', payload: { id, ...parse(LoanDrawReasonInput, req.body) }, handler: reverseDraw });
  });
  app.post('/api/loans/:id/draws/close', async (req) => {
    const { id } = parse(Id, req.params);
    return command(d, req, { name: 'loan.draws_close', permission: 'loans.approve', payload: { id, ...parse(LoanDrawReasonInput, req.body) }, handler: closeDraws });
  });
  app.get('/api/loans/:id/payoff', async (req) => {
    const { id } = parse(Id, req.params);
    const { date } = parse(z.object({ date: IsoDate.optional() }), req.query);
    return query(d, req, 'loans.read', (c) => quotePayoff(c, id, date));
  });
};
