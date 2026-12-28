import { describe, expect, it } from 'vitest';
import type { FeeRule } from '@coopasaportes/contracts';
import { type BuildParams, buildSchedule, addMonthsKeepAnchor, computeFees, DomainError, ALGORITHM_VERSION, scheduleHash } from './index.js';

const base: BuildParams = {
  principal: '10000.00', annualRate: '0.12', basis: 'PERIODIC_PRORATA', method: 'LEVEL_PAYMENT', frequency: 'MONTHLY',
  installments: 12, disbursementDate: '2026-10-16', firstDueDate: '2026-11-16', fees: []};

const fee = (o: Partial<FeeRule>): FeeRule => ({
  code: 'ADMIN', name: 'Gasto administrativo', kind: 'FIXED', value: '100', base: 'PRINCIPAL', timing: 'DEDUCTED_AT_DISBURSEMENT', enabled: true, ...o});

// [pago, interés, capital, saldo] SDD 8.12 A
const TABLE_A: [string, string, string, string][] = [
  ['888.49', '100.00', '788.49', '9211.51'],
  ['888.49', '92.12', '796.37', '8415.14'],
  ['888.49', '84.15', '804.34', '7610.80'],
  ['888.49', '76.11', '812.38', '6798.42'],
  ['888.49', '67.98', '820.51', '5977.91'],
  ['888.49', '59.78', '828.71', '5149.20'],
  ['888.49', '51.49', '837.00', '4312.20'],
  ['888.49', '43.12', '845.37', '3466.83'],
  ['888.49', '34.67', '853.82', '2613.01'],
  ['888.49', '26.13', '862.36', '1750.65'],
  ['888.49', '17.51', '870.98', '879.67'],
  ['888.47', '8.80', '879.67', '0.00']];

describe('casos de referencia SDD 8.12', () => {
  const a = buildSchedule(base);
  it.each(TABLE_A.map((r, i) => [i + 1, ...r] as const))('A fila %i', (n, pago, interes, capital, saldo) => {
    const r = a.rows[n - 1]!;
    expect({ payment: r.payment, interest: r.interest, capital: r.capital, closing: r.closing_balance }).toEqual({
      payment: pago, interest: interes, capital, closing: saldo});
  });
  it('A totales', () => {
    expect(a.total_interest).toBe('661.86');
    expect(a.total_to_pay).toBe('10661.86');
    expect(a.total_fees).toBe('0.00');
    expect(a.net_disbursed).toBe('10000.00');
    expect(a.rows[0]!.due_date).toBe('2026-11-16');
    expect(a.rows[11]!.due_date).toBe('2027-10-16');
    expect(a.algorithm_version).toBe(ALGORITHM_VERSION);
  });

  it('B tasa cero', () => {
    const b = buildSchedule({ ...base, principal: '1000.00', annualRate: '0', installments: 3 });
    expect(b.rows.map((r) => r.payment)).toEqual(['333.33', '333.33', '333.34']);
    expect(b.total_interest).toBe('0.00');
    expect(b.rows.every((r) => r.interest === '0.00')).toBe(true);
  });

  it('C capital constante', () => {
    const c = buildSchedule({ ...base, principal: '1200.00', method: 'CONSTANT_CAPITAL', installments: 3 });
    expect(c.rows.map((r) => r.payment)).toEqual(['412.00', '408.00', '404.00']);
    expect(c.rows.map((r) => r.capital)).toEqual(['400.00', '400.00', '400.00']);
    expect(c.total_interest).toBe('24.00');
  });

  it('D aportaciones pago único', () => {
    const d = buildSchedule({
      principal: '5000.00', annualRate: '0.12', basis: 'ACT_365_FIXED', method: 'BULLET', frequency: 'SINGLE',
      installments: 1, disbursementDate: '2026-10-16', firstDueDate: '2026-12-15', fees: []});
    expect(d.rows).toHaveLength(1);
    expect(d.rows[0]!.interest).toBe('98.63');
    expect(d.rows[0]!.payment).toBe('5098.63');
    expect(d.total_to_pay).toBe('5098.63');
  });
});

describe('invariantes', () => {
  const cases: BuildParams[] = [
    { ...base },
    { ...base, principal: '1000.01', installments: 7 },
    { ...base, principal: '777.77', annualRate: '0.18', installments: 5, method: 'CONSTANT_CAPITAL' },
    { ...base, annualRate: '0', principal: '100.00', installments: 7 },
    { ...base, frequency: 'BIWEEKLY', firstDueDate: '2026-10-31', installments: 10 },
    { ...base, basis: 'ACT_365_FIXED', installments: 9 }];
  it.each(cases.map((c, i) => [i, c] as const))('suma de capital == principal y saldo final 0.00 (caso %i)', (_, c) => {
    const s = buildSchedule(c);
    const sum = s.rows.reduce((acc, r) => acc + Math.round(Number(r.capital) * 100), 0);
    expect(sum).toBe(Math.round(Number(c.principal) * 100));
    expect(s.rows.at(-1)!.closing_balance).toBe('0.00');
    for (let i = 1; i < s.rows.length; i++) expect(s.rows[i]!.opening_balance).toBe(s.rows[i - 1]!.closing_balance);
  });

  it('rechaza primera fecha no posterior al desembolso y combinaciones inválidas', () => {
    expect(() => buildSchedule({ ...base, firstDueDate: '2026-10-16' })).toThrow(DomainError);
    expect(() => buildSchedule({ ...base, frequency: 'SINGLE', installments: 2, basis: 'ACT_365_FIXED' })).toThrow(DomainError);
    expect(() => buildSchedule({ ...base, frequency: 'SINGLE', installments: 1 })).toThrow(/ACT_365/);
    expect(() => buildSchedule({ ...base, frequency: 'BIWEEKLY', firstDueDate: '2026-11-16' })).toThrow(DomainError);
  });
});

describe('gastos administrativos configurables', () => {
  it('FIXED deducido al desembolso: neto = principal - gasto y la cuota no cambia', () => {
    const s = buildSchedule({ ...base, fees: [fee({ value: '150' })] });
    expect(s.net_disbursed).toBe('9850.00');
    expect(s.fees_at_disbursement).toEqual([{ code: 'ADMIN', name: 'Gasto administrativo', amount: '150.00', timing: 'DEDUCTED_AT_DISBURSEMENT' }]);
    expect(s.rows[0]!.payment).toBe('888.49');
    expect(s.rows[11]!.payment).toBe('888.47');
    expect(s.total_fees).toBe('150.00');
    expect(s.total_to_pay).toBe('10661.86');
  });

  it('PERCENT deducido al desembolso', () => {
    const s = buildSchedule({ ...base, fees: [fee({ kind: 'PERCENT', value: '0.02' })] });
    expect(s.net_disbursed).toBe('9800.00');
    expect(s.rows[0]!.payment).toBe('888.49');
  });

  it('PER_INSTALLMENT suma a cada cuota: payment = capital + interés + gastos', () => {
    const s = buildSchedule({ ...base, fees: [fee({ value: '25', timing: 'PER_INSTALLMENT' })] });
    expect(s.net_disbursed).toBe('10000.00');
    for (const r of s.rows) {
      expect(r.fees).toBe('25.00');
      expect((Number(r.capital) + Number(r.interest) + 25).toFixed(2)).toBe(r.payment);
    }
    expect(s.rows[0]!.payment).toBe('913.49');
    expect(s.rows[11]!.payment).toBe('913.47');
    expect(s.total_fees).toBe('300.00');
    expect(s.total_to_pay).toBe('10961.86');
  });

  it('PER_INSTALLMENT PERCENT sobre saldo (OUTSTANDING)', () => {
    const s = buildSchedule({ ...base, fees: [fee({ kind: 'PERCENT', value: '0.01', base: 'OUTSTANDING', timing: 'PER_INSTALLMENT' })] });
    expect(s.rows[0]!.fees).toBe('100.00');
    expect(s.rows[1]!.fees).toBe('92.12');
  });

  it('AT_MATURITY se cobra solo en la última cuota', () => {
    const s = buildSchedule({ ...base, fees: [fee({ value: '75', timing: 'AT_MATURITY' })] });
    expect(s.rows.slice(0, 11).every((r) => r.fees === '0.00')).toBe(true);
    expect(s.rows[11]!.fees).toBe('75.00');
    expect(s.rows[11]!.payment).toBe('963.47');
    expect(s.total_fees).toBe('75.00');
  });

  it('min/max y enabled=false en computeFees', () => {
    const pct = (o: Partial<FeeRule>) => fee({ kind: 'PERCENT', value: '0.01', ...o });
    expect(computeFees([pct({ min_amount: '50' })], '1000')[0]!.amount).toBe('50.00');
    expect(computeFees([pct({ value: '0.10', max_amount: '5000' })], '100000')[0]!.amount).toBe('5000.00');
    expect(computeFees([pct({})], '1000')[0]!.amount).toBe('10.00');
    expect(computeFees([fee({ enabled: false })], '1000')).toEqual([]);
    expect(computeFees([fee({ kind: 'PERCENT', value: '0.01', base: 'OUTSTANDING' })], '1000', '500')[0]!.amount).toBe('5.00');
  });

  it('enabled=false no afecta el cronograma y varias reglas se acumulan', () => {
    const off = buildSchedule({ ...base, fees: [fee({ enabled: false, value: '999' })] });
    expect(off.net_disbursed).toBe('10000.00');
    const two = buildSchedule({ ...base, fees: [fee({ value: '100' }), fee({ code: 'SEGURO', name: 'Seguro', kind: 'PERCENT', value: '0.005' })] });
    expect(two.net_disbursed).toBe('9850.00');
    expect(two.fees_at_disbursement).toHaveLength(2);
  });

  it('gastos que igualan el principal se rechazan', () => {
    expect(() => buildSchedule({ ...base, fees: [fee({ value: '10000' })] })).toThrow(/superan/);
  });

  it('cambiar la tasa produce otra simulación sin alterar la anterior', () => {
    const a = buildSchedule(base);
    const snapshot = JSON.stringify(a);
    const b = buildSchedule({ ...base, annualRate: '0.18' });
    expect(b.total_interest).not.toBe(a.total_interest);
    expect(b.schedule_hash).not.toBe(a.schedule_hash);
    expect(JSON.stringify(a)).toBe(snapshot);
  });
});

describe('calendario', () => {
  it('addMonthsKeepAnchor: fin de mes y febrero', () => {
    expect(addMonthsKeepAnchor('2026-01-31', 1, 31, true)).toBe('2026-02-28');
    expect(addMonthsKeepAnchor('2026-01-31', 2, 31, true)).toBe('2026-03-31');
    expect(addMonthsKeepAnchor('2026-01-31', 3, 31, true)).toBe('2026-04-30');
    expect(addMonthsKeepAnchor('2028-01-31', 1, 31, true)).toBe('2028-02-29');
    expect(addMonthsKeepAnchor('2026-01-30', 1, 30, false)).toBe('2026-02-28');
    expect(addMonthsKeepAnchor('2026-01-30', 2, 30, false)).toBe('2026-03-30');
    expect(addMonthsKeepAnchor('2026-11-15', 2, 15, false)).toBe('2027-01-15');
    expect(addMonthsKeepAnchor('2026-01-15', -2, 15, false)).toBe('2025-11-15');
  });

  it('mensual con ancla fin de mes no se degrada a 28 después de febrero', () => {
    const s = buildSchedule({ ...base, disbursementDate: '2026-01-10', firstDueDate: '2026-01-31', installments: 4, method: 'CONSTANT_CAPITAL' });
    expect(s.rows.map((r) => r.due_date)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  });

  it('quincenal: 15 y último día, 24 períodos al año', () => {
    const s = buildSchedule({ ...base, frequency: 'BIWEEKLY', disbursementDate: '2026-01-15', firstDueDate: '2026-01-31', installments: 5, method: 'CONSTANT_CAPITAL', annualRate: '0.24', principal: '1000.00' });
    expect(s.rows.map((r) => r.due_date)).toEqual(['2026-01-31', '2026-02-15', '2026-02-28', '2026-03-15', '2026-03-31']);
    // 1ª cuota completa: ventana [15-ene, 31-ene) y desembolso 15-ene → factor 0.01 * 16/16 = 0.01
    expect(s.rows[0]!.interest).toBe('10.00');
    expect(s.rows[1]!.interest).toBe('8.00');
  });

  it('prorrateo del primer período corto y largo (PERIODIC_PRORATA)', () => {
    const short = buildSchedule({ ...base, principal: '1000.00', method: 'CONSTANT_CAPITAL', installments: 2, disbursementDate: '2026-10-26', firstDueDate: '2026-11-16' });
    expect(short.rows[0]!.interest).toBe('6.77'); // 10 * 21/31
    const long = buildSchedule({ ...base, principal: '1000.00', method: 'CONSTANT_CAPITAL', installments: 2, disbursementDate: '2026-10-01', firstDueDate: '2026-11-16' });
    expect(long.rows[0]!.interest).toBe('15.00'); // 10 + 10 * 15/30
    const bi = buildSchedule({ ...base, principal: '1000.00', annualRate: '0.24', frequency: 'BIWEEKLY', method: 'CONSTANT_CAPITAL', installments: 2, disbursementDate: '2026-01-20', firstDueDate: '2026-01-31' });
    expect(bi.rows[0]!.interest).toBe('6.88'); // 10 * 11/16 = 6.875
    expect(bi.rows[1]!.interest).toBe('5.00');
  });

  it('ACT_365 mensual usa días reales por tramo', () => {
    const s = buildSchedule({ ...base, principal: '10000.00', basis: 'ACT_365_FIXED', method: 'CONSTANT_CAPITAL', installments: 2, disbursementDate: '2026-02-01', firstDueDate: '2026-03-01' });
    expect(s.rows[0]!.interest).toBe('92.05'); // 10000*0.12*28/365
  });
});

describe('hash del cronograma', () => {
  it('es determinista y sensible a cambios', () => {
    const a1 = buildSchedule(base);
    const a2 = buildSchedule(base);
    expect(a1.schedule_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a1.schedule_hash).toBe(a2.schedule_hash);
    expect(scheduleHash(a1)).toBe(a1.schedule_hash);
    expect(buildSchedule({ ...base, fees: [fee({})] }).schedule_hash).not.toBe(a1.schedule_hash);
    expect(buildSchedule({ ...base, firstDueDate: '2026-11-17' }).schedule_hash).not.toBe(a1.schedule_hash);
  });
});
