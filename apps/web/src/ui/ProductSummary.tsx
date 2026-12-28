import type { ProductVersion } from '@coopasaportes/contracts';
import { activeFees, campaignSentence, feeSentence, limitsSentence, rateSentence } from '../lib/productText';

/** Tasa, gastos y límites de un tipo de préstamo, en frases cortas. */
export function ProductSummary({ product: p }: { product: ProductVersion }) {
  const fees = activeFees(p);
  const camp = campaignSentence(p);
  return (
    <div className="rate-card">
      <ul>
        <li><span><strong>Interés:</strong> {rateSentence(p.annual_nominal_rate, p.interest_basis)}</span></li>
        {p.description && p.interest_basis === 'MENSUAL_SALDO' && <li><span className="muted">{p.description}</span></li>}
        {fees.length === 0 && <li><span><strong>Gasto administrativo:</strong> no tiene</span></li>}
        {fees.map((f) => {
          const t = feeSentence(f);
          const i = t.indexOf(': ');
          return <li key={f.code}><span><strong>{t.slice(0, i + 1)}</strong> {t.slice(i + 2)}</span></li>;
        })}
        <li><span>{limitsSentence(p)}</span></li>
        {camp && <li><span>{camp}</span></li>}
      </ul>
    </div>
  );
}
