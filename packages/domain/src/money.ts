import Decimal from 'decimal.js';
import { DomainError } from './errors.js';

/** Constructor aislado: no altera la configuración global de decimal.js. */
export const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type Dec = InstanceType<typeof D>;

export function money(v: string | number | Decimal): Dec {
  try {
    return new D(v as Decimal.Value);
  } catch {
    throw new DomainError('INVALID_DECIMAL', `Valor decimal inválido: ${String(v)}`);
  }
}

export const round2 = (d: Dec): Dec => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

export function fmt(v: string): string {
  return round2(money(v)).toFixed(2);
}

export function percentToFraction(pct: string): string {
  return money(pct).div(100).toFixed();
}

export function fractionToPercent(f: string): string {
  return money(f).mul(100).toFixed();
}
