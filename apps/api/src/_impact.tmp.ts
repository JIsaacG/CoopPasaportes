import { readdirSync, readFileSync } from 'node:fs';
import { cmStatus, cmPlan, cmEnsureThrough, money } from '@coopasaportes/domain';
import { cmOf, coopSchedule } from './core/coop.js';
import type { LoanRec } from './core/types.js';
const dir = process.argv[2]!; const asOf = '2026-10-28'; const g = 10;
function oldStatus(l: LoanRec) {
  const ready = cmEnsureThrough(cmOf(l), asOf); const schedule = coopSchedule(l);
  const paidUpTo = ready.lines.flatMap((x) => x.payments.filter((p) => p.date <= asOf)).reduce((s, p) => s.plus(p.amount), money(0));
  let rem = paidUpTo, cnt = 0; for (const r of schedule) { const late = (Date.parse(asOf) - Date.parse(r.due_date)) / 864e5 > g; if (rem.gte(money(r.payment).minus(1))) { rem = rem.minus(r.payment); continue; } rem = money(0); if (late) cnt++; }
  return cnt;
}
let changed = 0, n = 0;
for (const f of readdirSync(dir)) {
  const l = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')) as LoanRec;
  if (l.status !== 'DESEMBOLSADO') continue; n++;
  const s = cmStatus(cmOf(l), coopSchedule(l), asOf, g); const o = oldStatus(l);
  const plan = cmPlan(cmOf(l), coopSchedule(l), asOf);
  const show = process.argv[3] ? l.number === process.argv[3] : o !== s.overdue_installments;
  if (o !== s.overdue_installments) changed++;
  if (show) console.log(l.number, 'antes', o, 'cuotas vencidas → ahora', s.overdue_installments, 'atraso', s.arrears, 'cuota orig', l.schedule[0]?.payment, '→ próxima', s.next_due?.payment, s.next_due?.due_date);
  if (process.argv[3] && l.number === process.argv[3]) { for (const r of plan.rows) console.log(r.n, r.due_date, r.payment, r.credited, r.closed, r.adjust); for (const e of plan.events) console.log(e); }
}
console.log('vigentes', n, 'con cambio en cuotas vencidas', changed);
