import { useState } from 'react';
import type { Member, MemberInput } from '@coopasaportes/contracts';
import { api } from '../api/endpoints';
import { useAsync } from '../lib/useAsync';
import { focusFirstError } from '../lib/useFocus';
import { useSubmit } from '../lib/useSubmit';
import { friendlyError } from '../lib/friendly';
import { fullName, parseDecimalInput } from '../lib/format';
import { navigate } from '../lib/router';
import { Async, Button, ErrorBox } from '../ui/basic';
import { ConfirmSentence } from '../ui/ConfirmSentence';
import { Disclosure } from '../ui/Disclosure';
import { SelectField, TextAreaField, TextField } from '../ui/Field';
import { SuccessPanel } from '../ui/SuccessPanel';
import { Wizard } from '../ui/Wizard';

const STEPS = ['Datos básicos', 'Contacto'];

/** Alta (o corrección) de un afiliado en 2 pasos. Lo opcional va plegado. */
export function MemberWizard({ memberId }: { memberId?: string }) {
  const q = useAsync(async () => (memberId ? api.memberGet(memberId) : null), [memberId]);
  if (memberId) return <Async state={q}>{(m) => <MemberSteps member={m} />}</Async>;
  return <MemberSteps />;
}

function MemberSteps({ member }: { member?: Member }) {
  const s = useSubmit();
  const [step, setStep] = useState(0);
  const [saved, setSaved] = useState<Member | null>(null);
  const [f, setF] = useState({
    first_names: member?.first_names ?? '', last_names: member?.last_names ?? '', doc_type: member?.doc_type ?? 'DNI', doc_number: member?.doc_number ?? '',
    rtn: member?.rtn ?? '', birth_date: member?.birth_date ?? '', occupation: member?.occupation ?? '', workplace: member?.workplace ?? '',
    declared_income: member?.declared_income ?? '', phone: member?.phone ?? '', email: member?.email ?? '', address: member?.address ?? '',
    department: member?.department ?? '', municipality: member?.municipality ?? '', reference_name: member?.reference_name ?? '',
    reference_phone: member?.reference_phone ?? '', notes: member?.notes ?? ''});
  const [errs, setErrs] = useState<Record<string, string>>({});
  const set = (k: keyof typeof f) => (v: string) => { setF((p) => ({ ...p, [k]: v })); if (errs[k]) setErrs((e) => { const n = { ...e }; delete n[k]; return n; }); };
  const name = fullName({ first_names: f.first_names, last_names: f.last_names });

  function checkStep1(): boolean {
    const e: Record<string, string> = {};
    if (!f.first_names.trim()) e.first_names = 'Escriba los nombres de la persona.';
    if (!f.last_names.trim()) e.last_names = 'Escriba los apellidos de la persona.';
    if (f.doc_number.trim().length < 3) e.doc_number = 'Escriba el número de identidad, por ejemplo 0801-1990-12345.';
    if (f.declared_income && !parseDecimalInput(f.declared_income)) e.declared_income = 'Escriba solo números, por ejemplo 12000.';
    setErrs(e);
    if (Object.keys(e).length) focusFirstError();
    return Object.keys(e).length === 0;
  }
  function checkStep2(): boolean {
    const e: Record<string, string> = {};
    if (f.email.trim() && !/^\S+@\S+\.\S+$/.test(f.email.trim())) e.email = 'Escriba el correo así: nombre@correo.com';
    setErrs(e);
    return Object.keys(e).length === 0;
  }

  async function save() {
    if (!checkStep1() || !checkStep2()) return;
    const body: Partial<MemberInput> = {
      ...f, doc_type: f.doc_type as MemberInput['doc_type'], rtn: f.rtn.trim() || null, birth_date: f.birth_date || null,
      declared_income: f.declared_income ? parseDecimalInput(f.declared_income) : null, synthetic: true};
    const r = await s.run((key) => (member ? api.memberUpdate(member.id, body, key) : api.memberCreate(body, key)));
    if (r) setSaved(r);
  }
  // Un número de identidad repetido se corrige en el paso 1.
  const dup = s.error && (s.error.code === 'DUPLICATE_MEMBER' || s.error.code === 'DUPLICATE_RTN') ? s.error : null;

  if (saved) {
    return (
      <SuccessPanel title={member ? 'Los datos quedaron guardados' : 'La persona quedó guardada'} number={member ? undefined : saved.code} numberLabel={member ? undefined : 'Código de afiliado'}
        actions={<>
          <Button variant="primary" size="lg" icon="user" onClick={() => navigate(`/members/${saved.id}`)}>Ver la ficha</Button>
          <Button size="lg" icon="home" onClick={() => navigate('/')}>Volver al inicio</Button>
        </>}>
        <p style={{ fontSize: '1.2rem' }}><strong>{fullName(saved)}</strong>{member ? '.' : ' quedó guardada, pero todavía no está activa.'}</p>
        {!member && <p className="muted">Para poder registrarle pagos, abra su ficha y pulse «Activar afiliado». Necesita teléfono, correo, dirección y RTN.</p>}
      </SuccessPanel>
    );
  }

  if (step === 0) {
    return (
      <Wizard name={member ? 'Corregir datos' : 'Agregar afiliado'} steps={STEPS} step={0} title={member ? 'Datos básicos' : '¿Quién es la persona?'} help="Escriba los datos tal como aparecen en su tarjeta de identidad."
        onBack={() => navigate(member ? `/members/${member.id}` : '/members')}
        primary={<Button variant="primary" size="lg" icon="forward" onClick={() => { if (checkStep1()) setStep(1); }}>Continuar</Button>}>
        <form className="stack" noValidate onSubmit={(e) => { e.preventDefault(); if (checkStep1()) setStep(1); }}>
          <TextField label="Nombres" required value={f.first_names} onChange={set('first_names')} error={errs.first_names} autoComplete="given-name" autoFocus />
          <TextField label="Apellidos" required value={f.last_names} onChange={set('last_names')} error={errs.last_names} autoComplete="family-name" />
          <TextField label="Número de identidad" required value={f.doc_number} onChange={set('doc_number')}
            error={errs.doc_number ?? (dup?.code === 'DUPLICATE_MEMBER' ? friendlyError(dup).message : undefined)} hint="Escríbalo con o sin guiones." />
          <TextField label="RTN (si lo tiene)" value={f.rtn} onChange={set('rtn')} error={dup?.code === 'DUPLICATE_RTN' ? friendlyError(dup).message : undefined} hint="Se necesita después para activar a la persona." />
          <Disclosure title="Más datos de la persona (opcional)">
            <div className="form-grid one">
              <SelectField label="Tipo de documento" value={f.doc_type} onChange={set('doc_type')} options={[{ value: 'DNI', label: 'Tarjeta de identidad' }, { value: 'PASAPORTE', label: 'Pasaporte' }, { value: 'CARNET_RESIDENTE', label: 'Carnet de residente' }, { value: 'OTRO', label: 'Otro' }]} />
              <TextField label="Fecha de nacimiento" type="date" value={f.birth_date} onChange={set('birth_date')} />
              <TextField label="Ocupación" value={f.occupation} onChange={set('occupation')} />
              <TextField label="Lugar de trabajo" value={f.workplace} onChange={set('workplace')} />
              <TextField label="Ingreso al mes" prefix="L" inputMode="decimal" value={f.declared_income} onChange={set('declared_income')} error={errs.declared_income} />
            </div>
          </Disclosure>
        </form>
      </Wizard>
    );
  }

  return (
    <Wizard name={member ? 'Corregir datos' : 'Agregar afiliado'} steps={STEPS} step={1} title="¿Cómo contactarla?" help="Puede dejar estos datos en blanco ahora y completarlos después."
      onBack={() => setStep(0)}
      primary={<Button variant="success" size="lg" icon="check" busy={s.pending} onClick={() => void save()}>Guardar afiliado</Button>}>
      <form className="stack" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {dup && <DuplicateFix error={dup} onFix={() => setStep(0)} />}
        <TextField label="Teléfono" type="tel" inputMode="tel" value={f.phone} onChange={set('phone')} autoComplete="tel" autoFocus />
        <TextField label="Correo electrónico" type="email" value={f.email} onChange={set('email')} error={errs.email} autoComplete="email" />
        <TextAreaField label="Dirección" value={f.address} onChange={set('address')} />
        <Disclosure title="Más datos de contacto (opcional)">
          <div className="form-grid one">
            <TextField label="Departamento" value={f.department} onChange={set('department')} />
            <TextField label="Municipio" value={f.municipality} onChange={set('municipality')} />
            <TextField label="Persona de referencia" value={f.reference_name} onChange={set('reference_name')} />
            <TextField label="Teléfono de la referencia" type="tel" value={f.reference_phone} onChange={set('reference_phone')} />
            <TextAreaField label="Notas" value={f.notes} onChange={set('notes')} />
          </div>
        </Disclosure>
        <ConfirmSentence>
          {member ? `Va a guardar los cambios de ${name}.` : `Va a guardar a ${name} (identidad ${f.doc_number.trim()}). Quedará pendiente de activar.`}
        </ConfirmSentence>
        {s.error && !dup && <ErrorBox error={s.error} />}
      </form>
    </Wizard>
  );
}

function DuplicateFix({ error, onFix }: { error: unknown; onFix: () => void }) {
  return (
    <div className="stack tight">
      <ErrorBox error={error} />
      <div><Button onClick={onFix}>Volver a corregirlo</Button></div>
    </div>
  );
}
