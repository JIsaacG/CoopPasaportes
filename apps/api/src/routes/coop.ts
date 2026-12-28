import { ClosingInput, IsoDate, MemberLiquidationInput, SavingsWithdrawInput } from '@coopasaportes/contracts';
import { z } from 'zod';
import { confirmClosing, getClosing, listClosings, previewClosing, suggestClosing } from '../handlers/closings.js';
import { annualReport, contributionIncome, evolution, loanInterest, loansPlaced } from '../handlers/reports.js';
import { getSavings, liquidateMember, withdrawSavings } from '../handlers/savings.js';
import { command, parse, query, type Register } from './kit.js';
import { assertCoopWide } from '../auth/scope.js';
import type { ReadCtx } from '../core/executor.js';

/** Cierres, dividendos, informe anual y evolución son de toda la cooperativa: no los consulta una cuenta por producto. */
const coopWide = <T>(what: string, fn: (c: ReadCtx) => T) => (c: ReadCtx): T => { assertCoopWide(c.actor, what); return fn(c); };

const Id = z.object({ id: z.string().min(1) });
const Month = z.coerce.number().int().min(1).max(12);
const ContributionIncomeQuery = z.object({ fund: z.enum(['GENERAL']), year: z.coerce.number().int().min(2013).max(2100), from: Month.optional(), to: Month.optional() });
const LoansPlacedQuery = z.object({ area: z.enum(['general']), year: z.coerce.number().int().min(2013).max(2100), from: Month.optional(), to: Month.optional() });
const LoanInterestQuery = z.object({ area: z.enum(['general']), year: z.coerce.number().int().min(2013).max(2100) });
const YearQuery = z.object({ year: z.coerce.number().int().min(2013).max(2100) });
const PeriodQuery = z.object({ closing_id: z.string().optional(), start: IsoDate.optional(), end: IsoDate.optional(), year: z.coerce.number().int().min(2013).max(2100).optional(), basis: z.enum(['COBRADO', 'CAUSADO']).optional() });

/** Reglas propias de coopasaportes: cuenta de ahorro del socio, cierres con dividendos e informe anual. */
export const coopRoutes: Register = (app, d) => {
  app.get('/api/members/:id/savings', async (req) => {
    const { id } = parse(Id, req.params);
    return query(d, req, 'members.read', (c) => getSavings(c, id));
  });
  app.post('/api/members/:id/savings/withdraw', async (req) => {
    const { id } = parse(Id, req.params);
    return command(d, req, { name: 'savings.withdraw', permission: 'treasury.write', payload: { member_id: id, ...parse(SavingsWithdrawInput, req.body) }, handler: withdrawSavings });
  });
  app.post('/api/members/:id/liquidate', async (req) => {
    const { id } = parse(Id, req.params);
    return command(d, req, { name: 'member.liquidate', permission: 'treasury.write', payload: { member_id: id, ...parse(MemberLiquidationInput, req.body) }, handler: liquidateMember });
  });

  app.get('/api/closings', async (req) => query(d, req, 'reports.read', coopWide('los cierres', listClosings)));
  app.get('/api/closings/suggest', async (req) => query(d, req, 'reports.read', coopWide('los cierres', suggestClosing)));
  app.post('/api/closings/preview', async (req) => {
    const body = parse(ClosingInput, req.body);
    return query(d, req, 'reports.read', coopWide('los cierres', (c) => previewClosing(c, body)));
  });
  app.post('/api/closings', async (req) => command(d, req, { name: 'closing.confirm', permission: 'settings.write', payload: parse(ClosingInput, req.body), handler: confirmClosing }));
  app.get('/api/closings/:id', async (req) => {
    const { id } = parse(Id, req.params);
    return query(d, req, 'reports.read', coopWide('los cierres', (c) => getClosing(c, id)));
  });

  app.get('/api/reports/annual', async (req) => {
    const q = parse(PeriodQuery, req.query);
    return query(d, req, 'reports.read', coopWide('el informe anual', (c) => annualReport(c, q)));
  });
  // Reporte de ingresos por aportaciones (detalle y total por mes) de un año: aportaciones o aportación general.
  app.get('/api/reports/contribution-income', async (req) => {
    const q = parse(ContributionIncomeQuery, req.query);
    return query(d, req, 'reports.read', (c) => contributionIncome(c, q));
  });
  // Reporte de préstamos colocados (detalle y total por mes) de un año: General, aportaciones o General.
  app.get('/api/reports/loans-placed', async (req) => {
    const q = parse(LoansPlacedQuery, req.query);
    return query(d, req, 'reports.read', (c) => loansPlaced(c, q));
  });
  // Intereses generados por los préstamos de un área (General, aportaciones o General) otorgados en un año, por persona.
  app.get('/api/reports/loan-interest', async (req) => {
    const q = parse(LoanInterestQuery, req.query);
    return query(d, req, 'reports.read', (c) => loanInterest(c, q));
  });
  app.get('/api/reports/evolution', async (req) => query(d, req, 'reports.read', coopWide('la evolución de la cooperativa', evolution)));
};
