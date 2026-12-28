import { z } from 'zod';
import { ownLoan, selfAccount, selfLoan, selfMemberId } from '../handlers/self.js';
import { finiquitoDoc, finiquitoSummary, settledLoans } from '../handlers/finiquitos.js';
import { parse, query, type Register } from './kit.js';

const Id = z.object({ id: z.string().min(1) });

/** Portal del socio: solo lectura y solo de su propia cuenta (el afiliado sale del usuario, nunca de la URL). */
export const selfRoutes: Register = (app, d) => {
  app.get('/api/me/account', async (req) => query(d, req, 'self.read', selfAccount));
  app.get('/api/me/loans/:id', async (req) => {
    const { id } = parse(Id, req.params);
    return query(d, req, 'self.read', (c) => selfLoan(c, id));
  });
  /** Finiquitos: sus préstamos ya cancelados y el certificado de cada uno. */
  app.get('/api/me/finiquitos', async (req) => query(d, req, 'self.read', (c) => settledLoans(c, selfMemberId(c)).map((l) => finiquitoSummary(c, l))));
  app.get('/api/me/finiquitos/:id', async (req) => {
    const { id } = parse(Id, req.params);
    return query(d, req, 'self.read', (c) => finiquitoDoc(c, d.config.sealSecret, ownLoan(c, id)));
  });
};
