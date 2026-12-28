import { useEffect, useMemo, useRef, useState } from 'react';
import { MOVEMENT_PRODUCT, SURPLUS_LIMIT, type ContributionObligation, type Member, type ProductCode, type Receipt } from '@coopasaportes/contracts';
import { api, profileObligations, type LoanView, type MemberProfile } from '../api/endpoints';
import { useAsync } from '../lib/useAsync';
import { useSubmit } from '../lib/useSubmit';
import { useProductScope } from '../lib/scope';
import { fieldError } from '../lib/friendly';
import { cleanName } from '../lib/productText';
import { formatDate, formatMoney, fromCents, fullName, label, parseDecimalInput, periodLabel, sumMoney, todayIso, toCents } from '../lib/format';
import { navigate } from '../lib/router';
import { focusFirstError } from '../lib/useFocus';
import { Alert, Async, Button, ErrorBox, Loading } from '../ui/basic';
import { ChoiceGroup } from '../ui/ChoiceGroup';
import { ConfirmSentence } from '../ui/ConfirmSentence';
import { Disclosure } from '../ui/Disclosure';
import { TextField } from '../ui/Field';
import { Icon } from '../ui/icons';
import { PersonPicker } from '../ui/PersonPicker';
import { ProofPicker, type Proof } from '../ui/ReceiptProof';
import { ReceiptSheet, useReceiptPrint } from '../ui/ReceiptSheet';
import { SuccessPanel } from '../ui/SuccessPanel';
import { Wizard } from '../ui/Wizard';

type Method = 'EFECTIVO' | 'DEPOSITO' | 'TRANSFERENCIA';
/** PAGO = solo préstamos (módulo de Créditos) · APORTACION = solo lo que entra a su cuenta (aportes y aportaciones). No se mezclan. */
export type CollectMode = 'PAGO' | 'APORTACION';

const TEXT = {
  PAGO: {
    name: 'Registrar un pago', steps: ['Persona', 'Qué paga', 'Confirmar'], who: '¿Quién va a pagar?', what: (n: string) => `¿Qué va a pagar ${n}?`,
    help: 'Pago de', submit: 'Registrar el pago', done: 'El pago quedó registrado', sheet: 'Recibo de pago', again: 'Registrar otro pago'},
  APORTACION: {
    name: 'Registrar una aportación', steps: ['Persona', 'Cuánto aporta', 'Confirmar'], who: '¿Quién va a aportar?', what: (n: string) => `¿Cuánto va a aportar ${n}?`,
    help: 'Aportación de', submit: 'Registrar la aportación', done: 'La aportación quedó registrada', sheet: 'Recibo de aportación', again: 'Registrar otra aportación'}};

interface Line {
  key: string; type: 'CONTRIBUTION' | 'LOAN' | ; ref: string; title: string; sub: string;
  amount: string; checked: boolean; max: string;
}

/** Renglones que debe esa persona: aportaciones (modo APORTACION) o cuota de cada préstamo vigente (modo PAGO). */
function buildLines(p: MemberProfile, mode: CollectMode): Line[] {
  const today = todayIso();
  const out: Line[] = [];
  if (mode === 'APORTACION') return savingsLines(p, today);
  for (const l of (p.loans ?? []).filter((x: LoanView) => x.status === 'DESEMBOLSADO')) {
    const s = l.summary;
    if (s?.coop) {
      const late = s.overdue_days > 0;
      // Atrasado: se propone lo que se debe al mes en curso (con el interés de los meses sin pago); el cajero puede cambiar el monto.
      const oldest = late ? s.coop.oldest_due ?? null : null;
      const lateText = `Atrasado ${s.overdue_days} días${oldest ? ` (la cuota más vieja sin pagar venció el ${formatDate(oldest.due_date)})` : ''}: lo que debe al mes en curso ${formatMoney(s.coop.arrears)}`;
      out.push({
        key: l.id, type: 'LOAN', ref: l.id, title: `Préstamo ${l.number}`,
        sub: `${late ? lateText : s.next_due ? `Cuota de ${formatMoney(s.next_due.payment)} (vence el ${formatDate(s.next_due.due_date)})` : 'Sin cuotas pendientes'} · para cancelarlo hoy ${formatMoney(s.coop.payoff)}`,
        amount: late ? s.coop.arrears : s.next_due?.payment ?? s.coop.payoff, checked: false, max: s.coop.payoff});
      continue;
    }
    const due = Boolean(s && toCents(s.total_due) > 0n);
    const max = s ? sumMoney([s.outstanding, s.interest, s.fees, s.late]) : '0.00';
    out.push({
      key: l.id, type: 'LOAN', ref: l.id, title: `Cuota del préstamo ${l.number}`,
      sub: s && due
        ? `Lo que debe hoy: ${formatMoney(s.total_due)}${s.overdue_days > 0 ? ` · lleva ${s.overdue_days} ${s.overdue_days === 1 ? 'día' : 'días'} de atraso` : ''}`
        : s?.next_due ? `Todavía no vence. Próxima cuota: ${formatMoney(s.next_due.payment)} el ${formatDate(s.next_due.due_date)}` : 'Sin pagos pendientes',
      amount: s && due ? s.total_due : s?.next_due?.payment ?? '', checked: false, max});
  }
  // Todo empieza desmarcado: el cajero elige qué préstamo paga (uno a la vez).
  return out;
}

/** ¿Ya registró la aportación general de ese mes? (obligación pagada o aporte sin obligación en un recibo vigente). */
function generalDone(p: MemberProfile, period: string): boolean {
  if (profileObligations(p).some((o) => o.period === period && o.status === 'PAGADA')) return true;
  return (p.receipts ?? []).some((r) => !r.reversed_by && r.business_date.startsWith(period) && r.allocations.some((a) => a.component === 'CONTRIBUTION' && !a.obligation_id));
}

/** Solo dos cuentas: la general (una aportación por mes, sin aportes adicionales) y el aportaciones (solo socios). */
function savingsLines(p: MemberProfile, today: string): Line[] {
  const out: Line[] = [];
  const obligations = profileObligations(p);
  for (const o of obligations.filter((x: ContributionObligation) => x.status !== 'PAGADA').sort((a, b) => a.period.localeCompare(b.period))) {
    const pending = fromCents(toCents(o.expected) - toCents(o.paid));
    out.push({
      key: o.id, type: 'CONTRIBUTION', ref: o.id, title: `Aportación general de ${periodLabel(o.period)}`,
      sub: `${o.due_date < today ? 'Ya venció el' : 'Vence el'} ${formatDate(o.due_date)}${toCents(o.paid) > 0n ? ` · ya pagó ${formatMoney(o.paid)}` : ''}`,
      amount: pending, checked: false, max: pending});
  }
  if ((p.member.kind ?? 'SOCIO') === 'SOCIO') {
    // Si aún no hay obligación del mes, se ofrece la aportación general del mes (una sola vez).
    const period = today.slice(0, 7);
    if (!obligations.some((o) => o.period === period) && !generalDone(p, period)) {
      out.push({ key: 'general', type: 'CONTRIBUTION', ref: '', title: `Aportación general de ${periodLabel(period)}`, sub: 'La aportación sugerida es de L 500 al mes.', amount: '500.00', checked: false, max: '0' });
    }
    out.push({ key: type: ref: '', title: 'aportaciones', sub: 'Se guarda aparte de la cuenta general.', amount: '', checked: false, max: '0' });
  }
  return out;
}

/** Producto de cada renglón: la aportación es de la cuenta general; el aportaciones, del suyo; la cuota, del préstamo. */
function lineProduct(l: Line, p: MemberProfile | null | undefined): ProductCode {
  if (l.type === 'CONTRIBUTION') return MOVEMENT_PRODUCT.CONTRIBUTION;
  if (l.type === ) return MOVEMENT_PRODUCT.aportaciones;
  return (p?.loans ?? []).find((x: LoanView) => x.id === l.ref)?.product_code ?? 'NORMAL';
}

/** Lo que pasa de cancelar un préstamo y queda a favor de la cooperativa (menos de L 1.00), en centavos; null si no aplica. */
function surplusOf(l: Line): bigint | null {
  if (!l.checked || l.type !== 'LOAN' || toCents(l.max) <= 0n) return null;
  const a = parseDecimalInput(l.amount);
  const over = a ? toCents(a) - toCents(l.max) : 0n;
  return over > 0n && over < toCents(SURPLUS_LIMIT) ? over : null;
}

function lineError(l: Line): string | undefined {
  if (!l.checked) return undefined;
  const a = parseDecimalInput(l.amount);
  if (!a || toCents(a) <= 0n) return 'Escriba un monto mayor que cero, por ejemplo 500.00';
  if (toCents(l.max) > 0n && toCents(a) > toCents(l.max) && surplusOf(l) === null) {
    return l.type === 'LOAN'
      ? `Es más de lo que debe. Escriba ${formatMoney(l.max)} o menos (solo se aceptan centavos de más, que quedan a favor de la cooperativa).`
      : `Es más de lo que debe. Escriba ${formatMoney(l.max)} o menos.`;
  }
  return undefined;
}

export function Collections({ initialMember, mode = 'PAGO' }: { initialMember?: string; mode?: CollectMode }) {
  const t = TEXT[mode];
  const accounts = useAsync(() => api.accounts(), []);
  const [step, setStep] = useState(initialMember ? 1 : 0);
  const [member, setMember] = useState<Member | null>(null);
  const memberQ = useAsync(async () => (initialMember ? api.memberGet(initialMember) : null), [initialMember]);
  const person = member ?? memberQ.data;
  const profile = useAsync(async () => (person ? api.memberProfile(person.id) : null), [person?.id]);
  const [lines, setLines] = useState<Line[]>([]);
  const [method, setMethod] = useState<Method>('EFECTIVO');
  const [accountId, setAccountId] = useState('');
  const [date, setDate] = useState(todayIso());
  const [ref, setRef] = useState('');
  const [proof, setProof] = useState<Proof | null>(null);
  const [tried, setTried] = useState(false);
  const [done, setDone] = useState<{ receipt: Receipt; person: Member } | null>(null);
  const s = useSubmit();
  const lastSig = useRef('');

  const { productAdmin, inScope, accountsFor } = useProductScope();
  // Una cuenta por producto solo ve lo de su producto (el administrador de aportaciones no cobra la aportación general).
  // Si al administrador de un producto le queda un solo renglón (el aportaciones, la aportación del mes o su único préstamo), ya viene marcado.
  useEffect(() => {
    if (!profile.data) return;
    const own = buildLines(profile.data, mode).filter((l) => inScope(lineProduct(l, profile.data)));
    setLines(productAdmin && own.length === 1 ? own.map((l) => ({ ...l, checked: true })) : own);
  }, [profile.data, mode]);
  // Y el dinero entra solo en la cuenta de su producto (la que gerencia asignó en Configuración general).
  const scopeProducts = [...new Set((lines.some((l) => l.checked) ? lines.filter((l) => l.checked) : lines).map((l) => lineProduct(l, profile.data)))];
  const scopeKey = scopeProducts.sort().join(',');
  const accs = useMemo(() => accountsFor((accounts.data ?? []).filter((a) => a.active), scopeProducts), [accounts.data, scopeKey]);
  // El aportaciones entra siempre a su propia cuenta, y la aportación general nunca entra ahí.
  const navAcc = useMemo(() => (mode === 'APORTACION' ? accs.find((a) => /NAVIDE/i.test(`${a.code} ${a.name}`)) : undefined), [accs, mode]);
  // Solo aportaciones (administrador de aportaciones): su cuenta es la única posible, marque o no el renglón.
  const navOnly = lines.length > 0 && lines.every((l) => l.type === );
  const navPicked = navOnly || lines.some((l) => l.checked && l.type === );
  const accChoices = useMemo(() => (!navAcc ? accs : navPicked ? [navAcc] : accs.filter((a) => a.id !== navAcc.id)), [accs, navAcc, navPicked]);
  useEffect(() => {
    if (accChoices.length && !accChoices.some((a) => a.id === accountId)) setAccountId((accChoices.find((a) => a.kind === 'CAJA') ?? accChoices[0])?.id ?? '');
  }, [accChoices, accountId]);

  const picked = lines.filter((l) => l.checked);
  const total = sumMoney(picked.map((l) => parseDecimalInput(l.amount) ?? '0'));
  const lineErrors = picked.map(lineError).filter(Boolean);
  // En efectivo el comprobante es el recibo del sistema; depósito y transferencia llevan la foto de la boleta.
  const needsProof = method !== 'EFECTIVO';
  const canContinue = picked.length > 0 && lineErrors.length === 0 && Boolean(accountId) && toCents(total) > 0n && (!needsProof || Boolean(proof));
  const account = accs.find((a) => a.id === accountId);
  const accountName = account ? cleanName(account.name) : '';
  const firstName = person ? (person.first_names.split(' ')[0] ?? '') : '';
  const customDate = date !== todayIso();
  const setLine = (key: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const pickLoan = (key: string) => setLines((ls) => ls.map((l) => ({ ...l, checked: l.key === key })));
  // Un recibo entra a una sola cuenta: con cuenta navideña aparte, el aportaciones y la aportación general van en recibos distintos.
  const toggleSaving = (line: Line, checked: boolean) => setLines((ls) => ls.map((l) => (l.key === line.key ? { ...l, checked }
    : checked && navAcc && (l.type === ) !== (line.type === ) ? { ...l, checked: false } : l)));

  function pick(m: Member) { setMember(m); setLines([]); setProof(null); setStep(1); }
  function restart() {
    setDone(null); setMember(null); setLines([]); setProof(null); setRef(''); setDate(todayIso()); setTried(false); setStep(0); s.reset();
  }

  async function submit() {
    if (!person) return;
    const body = {
      member_id: person.id, business_date: date, account_id: accountId, method, external_ref: ref.trim(), ...(needsProof && proof ? { proof_data_url: proof.dataUrl } : {}),
      lines: picked.map((l) => (l.type === 'CONTRIBUTION'
        ? { type: 'CONTRIBUTION' as const, ...(l.ref ? { obligation_id: l.ref } : {}), amount: parseDecimalInput(l.amount) as string }
        : l.type === ? { type: as const, amount: parseDecimalInput(l.amount) as string }
        : { type: 'LOAN' as const, loan_id: l.ref, amount: parseDecimalInput(l.amount) as string }))};
    // La clave de idempotencia se conserva solo si el contenido es el mismo (reintento tras un corte de red).
    const sig = JSON.stringify({ ...body, proof_data_url: body.proof_data_url ? `${body.proof_data_url.length}:${body.proof_data_url.slice(-40)}` : '' });
    if (sig !== lastSig.current) { s.reset(); lastSig.current = sig; }
    const receipt = await s.run((key) => api.receiptCreate(body, key));
    if (receipt) setDone({ receipt, person });
  }

  if (done) return <PaymentDone {...done} mode={mode} onRestart={restart} />;

  if (initialMember && !member && (memberQ.loading || memberQ.error || !memberQ.data)) {
    return memberQ.error ? <ErrorBox error={memberQ.error} onRetry={memberQ.reload} /> : <Loading />;
  }

  const rec = s.error;
  const proofErr = fieldError(rec, 'proof_data_url');

  if (step === 0 || !person) {
    return (
      <Wizard name={t.name} steps={t.steps} step={0} title={t.who} help="Busque a la persona y toque su nombre." onBack={() => navigate('/')}>
        <PersonPicker onPick={pick} onlySocios={mode === 'APORTACION'} />
      </Wizard>
    );
  }

  if (step === 1) {
    return (
      <Wizard name={t.name} steps={t.steps} step={1} title={t.what(firstName)}
        help={<>{t.help} <strong>{fullName(person)}</strong>. {mode === 'PAGO' ? 'Elija el préstamo que va a pagar (uno a la vez).' : 'Marque lo que va a pagar.'} Si paga menos, cambie el monto.</>}
        onBack={() => setStep(0)}
        primary={<Button variant="primary" size="lg" icon="forward" disabled={!canContinue} onClick={() => { setTried(true); if (canContinue) setStep(2); else focusFirstError(); }}>Continuar</Button>}>
        <div className="stack">
          <Async state={profile}>
            {() => lines.length === 0 ? (mode === 'APORTACION'
              ? (person.kind ?? 'SOCIO') === 'SOCIO'
                ? <Alert tone="info" title={`${fullName(person)} no tiene aportaciones pendientes`}>Ya registró la aportación general de {periodLabel(todayIso().slice(0, 7))} y no debe meses anteriores.</Alert>
                : <Alert tone="info" title={`${fullName(person)} es cliente, no socio`}>Los clientes no hacen aportaciones. Si va a pagar un préstamo, use «Registrar un pago».</Alert>
              : productAdmin
                ? <Alert tone="info" title={`${fullName(person)} no tiene préstamos de su producto por pagar`}>Aquí solo aparecen los préstamos del producto que usted administra.</Alert>
                : <Alert tone="info" title={`${fullName(person)} no tiene préstamos por pagar`}>Aquí solo se cobran préstamos. Si va a aportar a su cuenta, use «Registrar una aportación».</Alert>
            ) : (
              <div className="stack tight" role="group" aria-label="Lo que debe">
                {mode === 'APORTACION' && profile.data && generalDone(profile.data, todayIso().slice(0, 7)) && (
                  <Alert tone="info" title={`Ya registró la aportación general de ${periodLabel(todayIso().slice(0, 7))}`}>No se puede registrar dos veces en el mes. Puede abonar al aportaciones.</Alert>
                )}
                {lines.map((l) => {
                  const err = tried || l.amount !== '' ? lineError(l) : undefined;
                  const extra = err ? null : surplusOf(l);
                  return (
                    <div key={l.key} className={`pay-line ${l.checked ? 'on' : ''}`}>
                      <label className="pl-check">
                        {mode === 'PAGO'
                          ? <input type="radio" name="pay-loan" checked={l.checked} onChange={() => pickLoan(l.key)} aria-label={`Pagar: ${l.title}`} />
                          : <input type="checkbox" checked={l.checked} onChange={(e) => toggleSaving(l, e.target.checked)} aria-label={`Pagar: ${l.title}`} />}
                      </label>
                      <div className="pl-text"><span className="pl-title">{l.title}</span><span className="pl-sub">{l.sub}</span></div>
                      <TextField label="Monto a pagar" prefix="L" inputMode="decimal" value={l.amount} disabled={!l.checked} onChange={(v) => setLine(l.key, { amount: v })} error={err}
                        hint={extra !== null ? `Cancela el préstamo y sobran ${formatMoney(fromCents(extra))}, que quedan a favor de la cooperativa.` : undefined} />
                    </div>
                  );
                })}
                <div className="total-box" aria-live="polite">
                  <span className="tb-label">Total a recibir</span>
                  <span className="tb-value">{formatMoney(total)}</span>
                </div>
              </div>
            )}
          </Async>

          {lines.length > 0 && (
            <>
              <ChoiceGroup label="¿Cómo paga?" value={method} onChange={(v) => setMethod(v as Method)}
                options={[{ value: 'EFECTIVO', label: 'Efectivo' }, { value: 'DEPOSITO', label: 'Depósito' }, { value: 'TRANSFERENCIA', label: 'Transferencia' }]} />
              <Async state={accounts}>
                {() => accChoices.length === 0 ? <Alert tone="warn" title="No hay cuentas">Cree una cuenta de caja o banco en «Más opciones».</Alert>
                  : navPicked && navAcc ? (
                    <Alert tone="info" title={`El dinero entra a la cuenta ${cleanName(navAcc.name)}`}>
                      El aportaciones siempre se guarda en su propia cuenta.{navOnly ? '' : ' Si también paga la aportación general, regístrela en otra aportación.'}
                    </Alert>
                  ) : (
                    <ChoiceGroup label="¿En qué cuenta entra el dinero?" value={accountId} onChange={setAccountId}
                      options={accChoices.map((a) => ({ value: a.id, label: cleanName(a.name), sub: label(a.kind) }))} />
                  )}
              </Async>
              {method !== 'EFECTIVO' && (
                <TextField label={method === 'DEPOSITO' ? 'Número de boleta del depósito (si lo tiene)' : 'Número de la transferencia (si lo tiene)'} value={ref} onChange={setRef} />
              )}
              {needsProof ? <ProofPicker value={proof} onChange={setProof} error={proofErr} />
                : <Alert tone="info" title="En efectivo no hace falta foto">El recibo del sistema es el comprobante: al terminar, imprímalo para que lo firmen.</Alert>}
              <Disclosure title="Opciones avanzadas">
                <TextField label="Fecha del pago" type="date" value={date} max={todayIso()} onChange={setDate} hint={`Por defecto es hoy, ${formatDate(todayIso())}.`} />
                {customDate && (
                  <Alert tone="info" title="Fecha personalizada">
                    El recibo dirá que la fecha fue personalizada y mostrará también el día y la hora en que se registró en el sistema.
                  </Alert>
                )}
              </Disclosure>
              {!canContinue && (
                <Alert tone="warn">
                  {picked.length === 0 ? (mode === 'PAGO' ? 'Elija el préstamo que va a pagar para poder continuar.' : 'Marque lo que va a pagar para poder continuar.')
                    : lineErrors.length > 0 ? 'Revise los montos marcados en rojo.'
                    : needsProof && !proof ? 'Adjunte el comprobante del pago (foto o PDF) para poder continuar.' : 'Elija la cuenta donde entra el dinero.'}
                </Alert>
              )}
            </>
          )}
        </div>
      </Wizard>
    );
  }

  // Paso 3: confirmar
  return (
    <Wizard name={t.name} steps={t.steps} step={2} title="Revise y confirme" help="Si todo está bien, pulse el botón verde."
      onBack={() => { s.clearError(); setStep(1); }}
      primary={<Button variant="success" size="lg" icon="check" busy={s.pending} disabled={(needsProof && !proof) || s.pending} onClick={() => void submit()}>{t.submit}</Button>}>
      <div className="stack">
        <ConfirmSentence extra={
          <ul style={{ margin: 0, paddingLeft: '1.2rem' }}>
            {picked.map((l) => <li key={l.key}>{l.title}: <strong>{formatMoney(parseDecimalInput(l.amount) ?? '0')}</strong></li>)}
          </ul>
        }>
          Va a recibir {formatMoney(total)} de {fullName(person)} en {accountName}.
        </ConfirmSentence>
        <div className="card">
          <div className="summary-line"><span>Forma de pago</span><strong>{label(method)}</strong></div>
          {ref.trim() && <div className="summary-line"><span>Número de boleta o transferencia</span><strong>{ref.trim()}</strong></div>}
          <div className="summary-line"><span>Fecha del pago</span><strong>{formatDate(date)}{customDate ? ' (personalizada)' : ''}</strong></div>
          {customDate && <div className="summary-line"><span>Se registra en el sistema</span><strong>Hoy, {formatDate(todayIso())}</strong></div>}
          {needsProof && proof && <div className="summary-line"><span>Comprobante adjunto</span><strong>{proof.name}</strong></div>}
          {!needsProof && <div className="summary-line"><span>Comprobante</span><strong>El recibo del sistema (efectivo)</strong></div>}
        </div>
        {needsProof && (!proof || proofErr) && <ProofPicker value={proof} onChange={setProof} error={proofErr} />}
        {rec && !proofErr && <ErrorBox error={rec} />}
      </div>
    </Wizard>
  );
}

/** Pantalla de éxito con el recibo; imprimir deja constancia en la bitácora (original y reimpresiones). */
function PaymentDone({ receipt: r, person, mode, onRestart }: { receipt: Receipt; person: Member; mode: CollectMode; onRestart: () => void }) {
  const t = TEXT[mode];
  const doc = useAsync(() => api.receiptDocument(r.id), [r.id]);
  const pr = useReceiptPrint(doc.data);
  return (
    <SuccessPanel title={t.done} number={r.folio} numberLabel="Número de recibo"
      actions={<>
        <Button variant="primary" size="lg" icon="print" busy={pr.busy} disabled={!doc.data} onClick={() => void pr.print()}>{pr.printedNow ? 'Reimprimir recibo' : 'Imprimir recibo'}</Button>
        <Button size="lg" icon="plus" onClick={onRestart}>{t.again}</Button>
        <Button size="lg" icon="home" onClick={() => { onRestart(); navigate('/'); }}>Volver al inicio</Button>
      </>}>
      <p style={{ fontSize: '1.2rem' }}>Recibió <strong>{formatMoney(r.total)}</strong> de <strong>{fullName(person)}</strong>.</p>
      {pr.error ? <ErrorBox error={pr.error} /> : null}
      <div className="print-area">
        {doc.data ? <ReceiptSheet doc={doc.data} copy={pr.copy} /> : doc.error ? <ErrorBox error={doc.error} onRetry={doc.reload} /> : <Loading />}
      </div>
      <p className="muted no-print" style={{ marginTop: '1rem' }}><Icon name="info" /> {r.proof
        ? 'El comprobante que adjuntó quedó guardado con este recibo.'
        : 'Pago en efectivo: este recibo es el comprobante. Imprímalo para que lo firmen. Cada impresión queda registrada y se puede reimprimir desde la tabla del préstamo.'}</p>
    </SuccessPanel>
  );
}
