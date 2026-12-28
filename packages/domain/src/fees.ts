import type { FeeLine, FeeRule } from '@coopasaportes/contracts';
import { D, money, round2, type Dec } from './money.js';

/** Calcula los gastos habilitados. `outstanding` solo aplica a reglas con base OUTSTANDING (por defecto, el principal). */
export function computeFees(fees: FeeRule[], principal: string, outstanding?: string): FeeLine[] {
  return fees
    .filter((f) => f.enabled !== false)
    .map((f) => {
      const base = f.base === 'OUTSTANDING' ? money(outstanding ?? principal) : money(principal);
      let amount: Dec = round2(f.kind === 'FIXED' ? money(f.value) : base.mul(money(f.value)));
      if (f.min_amount !== undefined) amount = D.max(amount, money(f.min_amount));
      if (f.max_amount !== undefined) amount = D.min(amount, money(f.max_amount));
      return { code: f.code, name: f.name, amount: round2(amount).toFixed(2), timing: f.timing };
    });
}
