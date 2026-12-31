import { useState, type FormEvent } from 'react';
import { api, type SelfProfile } from '../../api/endpoints';
import { ApiException } from '../../api/client';
import { useAsync, type AsyncState } from '../../lib/useAsync';
import { Alert, Async, BackLink, Button, ErrorBox } from '../../ui/basic';
import { TextField, SelectField } from '../../ui/Field';
import { href } from '../../lib/router';

const DEPARTMENTS = [
  'Atlántida', 'Choluteca', 'Colón', 'Comayagua', 'Copán', 'Cortés',
  'El Paraíso', 'Francisco Morazán', 'Gracias a Dios', 'Intibucá',
  'Islas de la Bahía', 'La Paz', 'Lempira', 'Ocotepeque', 'Olancho',
  'Santa Bárbara', 'Valle', 'Yoro',
];

function isPlaceholder(v: string | null | undefined): boolean {
  if (!v) return true;
  const s = v.trim().toLowerCase();
  return s === '' || s === '—' || /^pendiente|^sin\s|^por\s|^n\/?a$/.test(s);
}

function ProfileForm({ initial, onSaved }: { initial: SelfProfile; onSaved: () => void }) {
  const [phone, setPhone] = useState(isPlaceholder(initial.phone) ? '' : initial.phone);
  const [phoneAlt, setPhoneAlt] = useState(isPlaceholder(initial.phone_alt) ? '' : initial.phone_alt);
  const [email, setEmail] = useState(isPlaceholder(initial.email) ? '' : initial.email);
  const [address, setAddress] = useState(isPlaceholder(initial.address) ? '' : initial.address);
  const [department, setDepartment] = useState(initial.department || 'Francisco Morazán');
  const [municipality, setMunicipality] = useState(isPlaceholder(initial.municipality) ? '' : initial.municipality);
  const [birthDate, setBirthDate] = useState(initial.birth_date ?? '');
  const [nationality, setNationality] = useState(initial.nationality || 'Hondureña');
  const [occupation, setOccupation] = useState(isPlaceholder(initial.occupation) ? '' : initial.occupation);
  const [workplace, setWorkplace] = useState(isPlaceholder(initial.workplace) ? '' : initial.workplace);
  const [referenceName, setReferenceName] = useState(isPlaceholder(initial.reference_name) ? '' : initial.reference_name);
  const [referencePhone, setReferencePhone] = useState(isPlaceholder(initial.reference_phone) ? '' : initial.reference_phone);
  const [referenceRelation, setReferenceRelation] = useState(isPlaceholder(initial.reference_relation) ? '' : initial.reference_relation);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiException | null>(null);
  const [saved, setSaved] = useState(false);

  const canSubmit = phone.trim() && email.trim() && address.trim() && birthDate;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !canSubmit) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const data: Record<string, string | null> = {
        phone: phone.trim(), phone_alt: phoneAlt.trim(), email: email.trim(),
        address: address.trim(), department, municipality: municipality.trim(),
        birth_date: birthDate || null, nationality: nationality.trim(),
        occupation: occupation.trim(), workplace: workplace.trim(),
        reference_name: referenceName.trim(), reference_phone: referencePhone.trim(), reference_relation: referenceRelation.trim(),
      };
      const r = await api.updateMyProfile(data);
      setSaved(true);
      if (r.expediente_complete) onSaved();
    } catch (x) {
      setError(ApiException.from(x));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="stack" noValidate>
      <fieldset className="stack tight">
        <legend><strong>Contacto</strong></legend>
        <div className="form-row">
          <TextField label="Teléfono *" value={phone} onChange={setPhone} required placeholder="9999-9999" autoComplete="tel" />
          <TextField label="Teléfono alterno" value={phoneAlt} onChange={setPhoneAlt} placeholder="Opcional" />
        </div>
        <TextField label="Correo electrónico *" value={email} onChange={setEmail} required placeholder="nombre@correo.com" autoComplete="email" />
        <TextField label="Dirección *" value={address} onChange={setAddress} required placeholder="Colonia, calle, casa…" />
        <div className="form-row">
          <SelectField label="Departamento" value={department} onChange={setDepartment}
            options={DEPARTMENTS.map((d) => ({ value: d, label: d }))} />
          <TextField label="Municipio" value={municipality} onChange={setMunicipality} placeholder="Ej: Distrito Central" />
        </div>
      </fieldset>

      <fieldset className="stack tight">
        <legend><strong>Datos personales</strong></legend>
        <div className="form-row">
          <TextField label="Fecha de nacimiento *" type="date" value={birthDate} onChange={setBirthDate} required />
          <TextField label="Nacionalidad" value={nationality} onChange={setNationality} />
        </div>
        <div className="form-row">
          <TextField label="Ocupación" value={occupation} onChange={setOccupation} placeholder="Ej: Empleado público" />
          <TextField label="Lugar de trabajo" value={workplace} onChange={setWorkplace} />
        </div>
      </fieldset>

      <fieldset className="stack tight">
        <legend><strong>Referencia / contacto de emergencia</strong></legend>
        <div className="form-row">
          <TextField label="Nombre" value={referenceName} onChange={setReferenceName} />
          <TextField label="Teléfono" value={referencePhone} onChange={setReferencePhone} />
        </div>
        <TextField label="Parentesco o relación" value={referenceRelation} onChange={setReferenceRelation} placeholder="Ej: Hermano/a, cónyuge" />
      </fieldset>

      {error && <ErrorBox error={error} />}
      {saved && <Alert tone="ok" title="Datos guardados">Sus datos se actualizaron correctamente.</Alert>}
      <Button type="submit" variant="primary" size="lg" busy={busy} disabled={!canSubmit}>
        {busy ? 'Guardando…' : 'Guardar mis datos'}
      </Button>
    </form>
  );
}

export function MyExpediente({ onComplete }: { onComplete: () => void }) {
  const q = useAsync(() => api.myProfile(), []) as AsyncState<SelfProfile>;
  return (
    <>
      <BackLink href={href('/')}>Inicio</BackLink>
      <div className="stack" style={{ maxWidth: 640 }}>
        <h1>Completar mi expediente</h1>
        <Alert tone="info" title="Complete sus datos para ver sus aportaciones">
          Antes de consultar su cuenta de ahorros, necesitamos que actualice los datos de su expediente.
          Los campos con * son obligatorios.
        </Alert>
        <Async state={q}>
          {(profile) => <ProfileForm initial={profile} onSaved={onComplete} />}
        </Async>
      </div>
    </>
  );
}

export function ExpedienteBanner({ pending, onGo }: { pending: string[]; onGo: () => void }) {
  return (
    <Alert tone="warn" title="Complete su expediente">
      <p style={{ margin: '4px 0 8px' }}>
        Para ver sus aportaciones, primero complete los datos que faltan en su expediente: <strong>{pending.join(', ')}</strong>.
      </p>
      <Button variant="primary" size="sm" onClick={onGo}>Completar expediente</Button>
    </Alert>
  );
}
