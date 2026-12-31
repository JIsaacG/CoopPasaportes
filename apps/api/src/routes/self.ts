import { IsoDate } from '@coopasaportes/contracts';
import { z } from 'zod';
import { ownLoan, selfAccount, selfLoan, selfMemberId, selfProfile, updateSelfProfile } from '../handlers/self.js';
import { finiquitoDoc, finiquitoSummary, settledLoans } from '../handlers/finiquitos.js';
import { command, parse, query, type Register } from './kit.js';

const Id = z.object({ id: z.string().min(1) });

const SelfProfilePatch = z.object({
  phone: z.string().trim().max(30).optional(),
  phone_alt: z.string().trim().max(30).optional(),
  email: z.string().trim().max(160).optional(),
  address: z.string().trim().max(300).optional(),
  department: z.string().trim().max(80).optional(),
  municipality: z.string().trim().max(80).optional(),
  birth_date: IsoDate.nullable().optional(),
  nationality: z.string().trim().max(80).optional(),
  occupation: z.string().trim().max(120).optional(),
  workplace: z.string().trim().max(120).optional(),
  declared_income: z.string().regex(/^\d+(\.\d{1,2})?$/).nullable().optional(),
  reference_name: z.string().trim().max(120).optional(),
  reference_phone: z.string().trim().max(30).optional(),
  reference_relation: z.string().trim().max(80).optional(),
}).strict();

/** Portal del socio: solo lectura y solo de su propia cuenta (el afiliado sale del usuario, nunca de la URL). */
export const selfRoutes: Register = (app, d) => {
  app.get('/api/me/account', async (req) => query(d, req, 'self.read', selfAccount));
  app.get('/api/me/profile', async (req) => query(d, req, 'self.read', selfProfile));
  app.put('/api/me/profile', async (req) => {
    const patch = parse(SelfProfilePatch, req.body);
    return command(d, req, { name: 'self.profile_update', permission: 'self.read', payload: patch, handler: updateSelfProfile });
  });
  app.get('/api/me/loans/:id', async (req) => {
    const { id } = parse(Id, req.params);
    return query(d, req, 'self.read', (c) => selfLoan(c, id));
  });
  app.get('/api/me/finiquitos', async (req) => query(d, req, 'self.read', (c) => settledLoans(c, selfMemberId(c)).map((l) => finiquitoSummary(c, l))));
  app.get('/api/me/finiquitos/:id', async (req) => {
    const { id } = parse(Id, req.params);
    return query(d, req, 'self.read', (c) => finiquitoDoc(c, d.config.sealSecret, ownLoan(c, id)));
  });
};
