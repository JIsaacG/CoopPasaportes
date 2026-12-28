import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ProductVersion } from '@coopasaportes/contracts';
import {
  accrueInterest, allocatePayment, DomainError, fmt, fractionToPercent, lateInterest, money, payoffQuote,
  percentToFraction, sha256Hex, simulate, validateProductForActivation} from './index.js';

const product = (o: Partial<ProductVersion> = {}): ProductVersion => ({
  id: 'prod-0001', product_code: 'NORMAL', version: 1, name: 'Normal', description: '', status: 'DRAFT', effective_from: null, currency: 'HNL',
  annual_nominal_rate: '0.12', minimum_principal: '1000', maximum_principal: '50000', minimum_installments: 3, maximum_installments: 24,
  repayment_frequency: 'MONTHLY', amortization_method: 'LEVEL_PAYMENT', interest_basis: 'PERIODIC_PRORATA',
  late_interest: { enabled: true, annual_nominal_rate: '0.18', grace_days: 5, allow_concurrent_ordinary_interest: false },
  fees: [], max_active_loans_per_member: 1, guarantee_pct_of_contributions: null, required_documents: [], campaign: null,
  approval_reference: null, created_by: 'u', created_at: '2026-01-01T00:00:00Z', approved_by: null, revision: 1, ...o});

describe('utilidades de dinero', () => {
  it('money/fmt/porcentajes', () => {
    expect(fmt('10000')).toBe('10000.00');
    expect(fmt('0.125')).toBe('0.13');
    expect(fmt('2.675')).toBe('2.68');
    expect(money('0.1').plus('0.2').toFixed()).toBe('0.3');
    expect(percentToFraction('12')).toBe('0.12');
    expect(percentToFraction('0.00001')).toBe('0.0000001');
    expect(fractionToPercent('0.12')).toBe('12');
    expect(() => money('abc')).toThrow(DomainError);
  });
});

describe('validateProductForActivation', () => {
  it('producto completo no tiene faltantes', () => {
    expect(validateProductForActivation(product())).toEqual([]);
  });
  it('tasa null no activa; tasa "0" sí', () => {
    expect(validateProductForActivation(product({ annual_nominal_rate: null }))).toContain('Tasa de interés pendiente de configurar');
    expect(validateProductForActivation(product({ annual_nominal_rate: '0' }))).toEqual([]);
  });
  it('sin límites de monto/plazo no activa', () => {
    const r = validateProductForActivation(product({ minimum_principal: null, maximum_principal: null, minimum_installments: null, maximum_installments: null }));
    expect(r).toHaveLength(4);
  });
  it('mora habilitada sin tasa/gracia, rangos invertidos y gastos inválidos', () => {
    const r = validateProductForActivation(product({
      minimum_principal: '9', maximum_principal: '5', minimum_installments: 10, maximum_installments: 2,
      late_interest: { enabled: true, annual_nominal_rate: null, grace_days: null, allow_concurrent_ordinary_interest: false },
      fees: [
        { code: 'ADMIN', name: 'Admin', kind: 'PERCENT', value: '2', base: 'PRINCIPAL', timing: 'DEDUCTED_AT_DISBURSEMENT', enabled: true, min_amount: '10', max_amount: '5' },
        { code: 'ADMIN', name: 'Admin 2', kind: 'FIXED', value: '1', base: 'OUTSTANDING', timing: 'AT_MATURITY', enabled: true }]}));
    expect(r.length).toBeGreaterThanOrEqual(8);
  });
  it('aportaciones exige campaña y pago único exige ACT/365', () => {
    expect(validateProductForActivation(product({ product_code: }))).toContain('Campaña navideña pendiente de configurar');
    expect(validateProductForActivation(product({ repayment_frequency: 'SINGLE' }))).toContain('Pago único requiere base ACT_365_FIXED');
  });
});

describe('simulate', () => {
  it('usa las condiciones del producto', () => {
    const s = simulate(product(), { principal: '10000.00', installments: 12, disbursementDate: '2026-10-16' });
    expect(s.rows[0]!.due_date).toBe('2026-11-16');
    expect(s.rows[0]!.payment).toBe('888.49');
    expect(s.total_interest).toBe('661.86');
  });
  it('plazo por defecto = mínimo; rateOverride cambia solo la nueva simulación', () => {
    const p = product();
    const a = simulate(p, { principal: '10000.00', disbursementDate: '2026-10-16' });
    expect(a.installments).toBe(3);
    const b = simulate(p, { principal: '10000.00', disbursementDate: '2026-10-16', rateOverride: '0.24' });
    expect(b.annual_nominal_rate).toBe('0.24');
    expect(p.annual_nominal_rate).toBe('0.12');
    expect(a.annual_nominal_rate).toBe('0.12');
  });
  it('tasa cero válida; null lanza código', () => {
    expect(simulate(product({ annual_nominal_rate: '0' }), { principal: '3000.00', installments: 3, disbursementDate: '2026-10-16' }).total_interest).toBe('0.00');
    expect(() => simulate(product({ annual_nominal_rate: null }), { principal: '3000', disbursementDate: '2026-10-16' })).toThrowError(expect.objectContaining({ code: 'PRODUCT_RATE_MISSING' }));
  });
  it('valida límites de monto y plazo con código y campo', () => {
    const p = product();
    for (const [input, code, field] of [
      [{ principal: '999.99', installments: 6 }, 'PRINCIPAL_OUT_OF_RANGE', 'principal'],
      [{ principal: '50000.01', installments: 6 }, 'PRINCIPAL_OUT_OF_RANGE', 'principal'],
      [{ principal: '2000', installments: 2 }, 'INSTALLMENTS_OUT_OF_RANGE', 'installments'],
      [{ principal: '2000', installments: 25 }, 'INSTALLMENTS_OUT_OF_RANGE', 'installments']] as const) {
      try {
        simulate(p, { ...input, disbursementDate: '2026-10-16' });
        throw new Error('debía fallar');
      } catch (e) {
        expect(e).toBeInstanceOf(DomainError);
        expect((e as DomainError).code).toBe(code);
        expect((e as DomainError).fields).toHaveProperty(field);
      }
    }
    expect(() => simulate(product({ minimum_installments: null }), { principal: '2000', disbursementDate: '2026-10-16' })).toThrowError(expect.objectContaining({ code: 'PRODUCT_LIMITS_MISSING' }));
  });
  it('aportaciones de pago único usa la fecha final de la campaña', () => {
    const nav = product({
      product_code: repayment_frequency: 'SINGLE', amortization_method: 'BULLET', interest_basis: 'ACT_365_FIXED',
      minimum_installments: 1, maximum_installments: 1, minimum_principal: '500', maximum_principal: '20000',
      campaign: { year: 2026, applications_open: '2026-10-01', applications_close: '2026-11-30', final_due_date: '2026-12-15' }});
    const s = simulate(nav, { principal: '5000.00', disbursementDate: '2026-10-16' });
    expect(s.rows[0]!.interest).toBe('98.63');
    expect(s.rows[0]!.payment).toBe('5098.63');
  });
  it('quincenal sin primera fecha elige la siguiente quincena', () => {
    const s = simulate(product({ repayment_frequency: 'BIWEEKLY' }), { principal: '2000', installments: 4, disbursementDate: '2026-10-16' });
    expect(s.rows.map((r) => r.due_date)).toEqual(['2026-10-31', '2026-11-15', '2026-11-30', '2026-12-15']);
  });
  it('gastos del producto se reflejan en el neto', () => {
    const p = product({ fees: [{ code: 'ADMIN', name: 'Gasto admin', kind: 'PERCENT', value: '0.02', base: 'PRINCIPAL', timing: 'DEDUCTED_AT_DISBURSEMENT', enabled: true }] });
    expect(simulate(p, { principal: '10000', installments: 12, disbursementDate: '2026-10-16' }).net_disbursed).toBe('9800.00');
  });
});

describe('intereses', () => {
  it('accrueInterest [from,to) ACT/365 y prorrata', () => {
    expect(accrueInterest({ outstandingPrincipal: '5000', from: '2026-10-16', to: '2026-12-15', annualRate: '0.12', basis: 'ACT_365_FIXED' })).toBe('98.63');
    expect(accrueInterest({ outstandingPrincipal: '5000', from: '2026-10-16', to: '2026-10-16', annualRate: '0.12', basis: 'ACT_365_FIXED' })).toBe('0.00');
    expect(accrueInterest({ outstandingPrincipal: '1000', from: '2026-10-01', to: '2026-10-31', annualRate: '0.12', basis: 'PERIODIC_PRORATA', periodDays: 30 })).toBe('10.00');
    expect(() => accrueInterest({ outstandingPrincipal: '1', from: '2026-10-02', to: '2026-10-01', annualRate: '0.1', basis: 'ACT_365_FIXED' })).toThrow(DomainError);
  });
  it('lateInterest simple con gracia', () => {
    const a = { overduePrincipal: '1000.00', dueDate: '2026-10-01', graceDays: 5, annualRate: '0.18' };
    expect(lateInterest({ ...a, asOf: '2026-10-31' })).toBe('12.33'); // 25 días
    expect(lateInterest({ ...a, asOf: '2026-10-01' })).toBe('0.00');
    expect(lateInterest({ ...a, asOf: '2026-10-06' })).toBe('0.00');
    expect(lateInterest({ ...a, asOf: '2026-10-07' })).toBe('0.49'); // 1 día
    expect(lateInterest({ ...a, asOf: '2026-09-01' })).toBe('0.00');
    expect(lateInterest({ ...a, overduePrincipal: '0', asOf: '2026-12-01' })).toBe('0.00');
  });
});

describe('allocatePayment y payoffQuote', () => {
  const due = { fees: '50.00', late: '30.00', interest: '100.00', capital: '400.00' };
  it('orden gastos → mora → interés → capital', () => {
    expect(allocatePayment({ amount: '60', due })).toEqual({ fees: '50.00', late: '10.00', interest: '0.00', capital: '0.00', excess: '0.00' });
    expect(allocatePayment({ amount: '200', due })).toEqual({ fees: '50.00', late: '30.00', interest: '100.00', capital: '20.00', excess: '0.00' });
    expect(allocatePayment({ amount: '580', due }).excess).toBe('0.00');
  });
  it('excedente y casos límite', () => {
    expect(allocatePayment({ amount: '1000', due })).toEqual({ fees: '50.00', late: '30.00', interest: '100.00', capital: '400.00', excess: '420.00' });
    expect(allocatePayment({ amount: '0', due }).excess).toBe('0.00');
    expect(() => allocatePayment({ amount: '-1', due })).toThrow(DomainError);
  });
  it('payoffQuote no incluye intereses futuros', () => {
    const q = payoffQuote({ principalOutstanding: '5000.00', accruedInterest: '12.34', dueFees: '10', lateDue: '0' });
    expect(q.total).toBe('5022.34');
    expect(q.parts).toEqual({ principal: '5000.00', interest: '12.34', fees: '10.00', late: '0.00' });
    const full = simulate(product(), { principal: '10000', installments: 12, disbursementDate: '2026-10-16' });
    const early = payoffQuote({ principalOutstanding: '10000', accruedInterest: '0', dueFees: '0', lateDue: '0' });
    expect(Number(early.total)).toBeLessThan(Number(full.total_to_pay));
  });
});

describe('sha256Hex', () => {
  it('vectores conocidos', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
  it('coincide con node:crypto, incluidos Unicode y bloques múltiples', () => {
    for (const s of ['a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'a'.repeat(1000), 'cuota ñ € 日本 😀', 'x'.repeat(119)]) {
      expect(sha256Hex(s)).toBe(createHash('sha256').update(s, 'utf8').digest('hex'));
    }
  });
});
