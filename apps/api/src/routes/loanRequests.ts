import { LoanRequestInput, LoanRequestRejectInput, LoanRequestSimulateInput } from '@coopasaportes/contracts';
import { z } from 'zod';
import { createLoanRequest, getLoanRequest, listLoanRequests, myLoanRequests, rejectLoanRequest, selfLoanProducts, selfSimulate } from '../handlers/loanRequests.js';
import { command, parse, query, type Register } from './kit.js';

const Id = z.object({ id: z.string().min(1) });

/**
 * Peticiones de préstamo: el socio pide desde su portal (/api/me/…) y la administración del producto la registra como
 * solicitud (POST /api/loans con `loan_request_id`) o la rechaza con un motivo.
 */
export const loanRequestRoutes: Register = (app, d) => {
  app.get('/api/me/loan-products', async (req) => query(d, req, 'self.read', selfLoanProducts));
  app.post('/api/me/loan-requests/simulate', async (req) => {
    const body = parse(LoanRequestSimulateInput, req.body);
    return query(d, req, 'self.read', (c) => selfSimulate(c, body));
  });
  app.post('/api/me/loan-requests', async (req) => {
    const { idempotency_key, ...payload } = parse(LoanRequestInput, req.body);
    return command(d, req, { name: 'loan_request.create', permission: 'self.read', payload, key: idempotency_key, handler: createLoanRequest });
  });
  app.get('/api/me/loan-requests', async (req) => query(d, req, 'self.read', myLoanRequests));

  // Personal: quien registra solicitudes o las decide (cada cuenta ve solo las de su producto).
  app.get('/api/loan-requests', async (req) => {
    const q = parse(z.object({ status: z.enum(['PENDIENTE', 'REGISTRADA', 'RECHAZADA', 'TODAS']).optional(), member_id: z.string().optional() }), req.query);
    return query(d, req, ['loans.request', 'loans.approve'], (c) => listLoanRequests(c, q));
  });
  app.get('/api/loan-requests/:id', async (req) => {
    const { id } = parse(Id, req.params);
    return query(d, req, ['loans.request', 'loans.approve'], (c) => getLoanRequest(c, id));
  });
  app.post('/api/loan-requests/:id/reject', async (req) => {
    const { id } = parse(Id, req.params);
    return command(d, req, { name: 'loan_request.reject', permission: 'loans.approve', payload: { id, ...parse(LoanRequestRejectInput, req.body) }, handler: rejectLoanRequest });
  });
};
