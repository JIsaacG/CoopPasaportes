import Decimal from 'decimal.js';

export const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type Dec = InstanceType<typeof D>;
export const dec = (v: string | number | Dec): Dec => new D(v);
export const m2 = (v: string | number | Dec): string => dec(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
export const ZERO = '0.00';
export const add = (...v: (string | Dec)[]): string => m2(v.reduce<Dec>((a, b) => a.plus(b), dec(0)));
export const sub = (a: string, b: string): string => m2(dec(a).minus(b));
export const gt = (a: string, b: string): boolean => dec(a).gt(b);
export const gte = (a: string, b: string): boolean => dec(a).gte(b);
export const isZero = (a: string): boolean => dec(a).isZero();
export const max0 = (a: string): string => (dec(a).isNegative() ? ZERO : m2(a));
export const minOf = (a: string, b: string): string => (dec(a).lte(b) ? m2(a) : m2(b));
export const mul = (a: string, b: string): string => m2(dec(a).times(b));
