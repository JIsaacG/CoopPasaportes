import { useEffect, useMemo, useState } from 'react';
import { PRODUCT_AREAS, ROLE_LABELS, Role, profileLabel, type AuditEntry, type CoopSettings, type ProductCode, type Role as RoleT } from '@coopasaportes/contracts';
import { api, type MovementRow, type UserRow, type UserSaved } from '../../api/endpoints';
import { ApiException } from '../../api/client';
import { useAsync } from '../../lib/useAsync';
import { useSubmit } from '../../lib/useSubmit';
import { actionLabel, downloadFile, formatDateTime, fullName, label, parseDecimalInput } from '../../lib/format';
import { href } from '../../lib/router';
import { Alert, Async, BackLink, Badge, Button, Card, ErrorBox, Money, PageHead } from '../../ui/basic';
import { Disclosure } from '../../ui/Disclosure';
import { Table } from '../../ui/Table';
import { Modal } from '../../ui/Modal';
import { Check, SelectField, TextField } from '../../ui/Field';
import { useToast } from '../../ui/Toast';
import { PersonPicker } from '../../ui/PersonPicker';
import { ChoiceGroup } from '../../ui/ChoiceGroup';
import type { Member } from '@coopasaportes/contracts';
import { ChipFilter, DateRange, FilterSummary, ListTools, SearchBox } from '../../ui/ListFilters';
import { inDateRange, matchesText } from '../../lib/search';

const USER_STATES = [['todos', 'Todos'], ['activos', 'Activos'], ['inactivos', 'Inactivos']] as const;
type UserState = (typeof USER_STATES)[number][0];
const isUserState = (s: UserState, u: UserRow) => (s === 'activos' ? u.active : s === 'inactivos' ? !u.active : true);
const AUDIT_SHOWN = 100;

/* ───── Ajustes generales ───── */
export function GeneralSettings() {
  const q = useAsync(() => api.settingsGet(), []);
  return (
    <>
      <BackLink href={href('/more')}>Más opciones</BackLink>
      <PageHead title="Aportación mensual y ajustes" subtitle="Cuánto aporta cada afiliado cada mes y los datos de la cooperativa." />
      <Async state={q}>{(s) => <div className="stack"><SettingsForm initial={s} onSaved={q.reload} /><PortalAccountsForm initial={s} onSaved={q.reload} /></div>}</Async>
    </>
  );
}

/** Cuenta fija de cada producto donde entran los pagos que los socios reportan desde su portal (al aprobarlos). */
function PortalAccountsForm({ initial, onSaved }: { initial: CoopSettings; onSaved: () => void }) {
  const accounts = useAsync(() => api.accounts(), []);
  const [f, setF] = useState<Record<string, string>>(() => Object.fromEntries(PRODUCT_AREAS.map((a) => [a.id, initial.portal_accounts?.[a.id] ?? ''])));
  const s = useSubmit();
  const toast = useToast();
  return (
    <Card title="Cuentas para los pagos del portal">
      <form className="stack" noValidate onSubmit={async (e) => {
        e.preventDefault();
        const portal_accounts = Object.fromEntries(Object.entries(f).filter(([, v]) => v));
        const r = await s.run((k) => api.settingsPut({ portal_accounts }, k));
        if (r) { toast.push('ok', 'Cuentas del portal guardadas.'); onSaved(); }
      }}>
        <p className="muted" style={{ margin: 0 }}>Cuando se aprueba un pago que un socio reportó desde su portal, el dinero entra a la cuenta de su producto.</p>
        <Async state={accounts}>{(list) => (
          <div className="form-grid">
            {PRODUCT_AREAS.map((a) => (
              <SelectField key={a.id} label={a.label} value={f[a.id] ?? ''} onChange={(v) => setF((p) => ({ ...p, [a.id]: v }))} placeholder="Sin cuenta (no se pueden aprobar)"
                options={list.filter((x) => x.active || x.id === f[a.id]).map((x) => ({ value: x.id, label: `${x.name} (${x.code})` }))} />
            ))}
          </div>
        )}</Async>
        {s.error && <ErrorBox error={s.error} />}
        <div className="form-actions"><Button type="submit" variant="primary" size="lg" busy={s.pending}>Guardar cuentas</Button></div>
      </form>
    </Card>
  );
}
function SettingsForm({ initial, onSaved }: { initial: CoopSettings; onSaved: () => void }) {
  const [f, setF] = useState({
    name: initial.name, legal_id: initial.legal_id ?? '', max_active_members: initial.max_active_members?.toString() ?? '',
    contribution_amount: initial.contribution_amount ?? '', contribution_day: String(initial.contribution_day), require_dual_approval_above: initial.require_dual_approval_above ?? ''});
  const s = useSubmit();
  const toast = useToast();
  const set = (k: keyof typeof f) => (v: string) => setF((p) => ({ ...p, [k]: v }));
  const errs: Record<string, string | undefined> = {
    contribution_amount: f.contribution_amount && !parseDecimalInput(f.contribution_amount) ? 'Escriba solo números, por ejemplo 500.00' : s.error?.fields?.contribution_amount,
    contribution_day: Number(f.contribution_day) >= 1 && Number(f.contribution_day) <= 31 ? s.error?.fields?.contribution_day : 'Escriba un día entre 1 y 31',
    max_active_members: f.max_active_members && !/^\d+$/.test(f.max_active_members) ? 'Escriba un número entero, por ejemplo 200' : s.error?.fields?.max_active_members,
    require_dual_approval_above: f.require_dual_approval_above && !parseDecimalInput(f.require_dual_approval_above) ? 'Escriba solo números, por ejemplo 50000' : undefined};
  const invalid = Object.values(errs).some(Boolean) && (errs.contribution_amount || errs.contribution_day || errs.max_active_members || errs.require_dual_approval_above);
  return (
    <Card>
      <form className="stack" noValidate onSubmit={async (e) => {
        e.preventDefault();
        if (invalid) return;
        const r = await s.run((k) => api.settingsPut({
          name: f.name.trim(), legal_id: f.legal_id.trim() || null, max_active_members: f.max_active_members ? Number(f.max_active_members) : null,
          contribution_amount: f.contribution_amount ? parseDecimalInput(f.contribution_amount) : null, contribution_day: Number(f.contribution_day),
          require_dual_approval_above: f.require_dual_approval_above ? parseDecimalInput(f.require_dual_approval_above) : null}, k));
        if (r) { toast.push('ok', 'Ajustes guardados.'); onSaved(); }
      }}>
        <div className="form-grid">
          <TextField label="Nombre de la cooperativa" required value={f.name} onChange={set('name')} />
          <TextField label="Identificación legal / RTN" value={f.legal_id} onChange={set('legal_id')} />
          <TextField label="Máximo de afiliados activos" inputMode="numeric" value={f.max_active_members} onChange={set('max_active_members')} error={errs.max_active_members} hint="Déjelo vacío si no hay límite." />
          <TextField label="Aportación mensual de cada afiliado" prefix="L" inputMode="decimal" value={f.contribution_amount} onChange={set('contribution_amount')} error={errs.contribution_amount} />
          <TextField label="Día del mes en que vence la aportación" inputMode="numeric" value={f.contribution_day} onChange={set('contribution_day')} error={errs.contribution_day} />
          <TextField label="Pedir una segunda aprobación desde" prefix="L" inputMode="decimal" value={f.require_dual_approval_above} onChange={set('require_dual_approval_above')} error={errs.require_dual_approval_above} hint="Déjelo vacío si no se necesita." />
        </div>
        <Alert tone="info">Moneda: lempira. {initial.test_environment ? 'Este es un entorno de pruebas con datos ficticios.' : ''}</Alert>
        {s.error && !s.error.fields && <ErrorBox error={s.error} />}
        <div className="form-actions"><Button type="submit" variant="primary" size="lg" busy={s.pending}>Guardar</Button></div>
      </form>
    </Card>
  );
}

/* ───── Usuarios ───── */
const looksLikeEmail = (s: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
/** Nombre del perfil: un OPERADOR con productos es «Administrador de aportaciones», «Administrador Cuenta General»… */
const userProfile = (u: Pick<UserRow, 'role' | 'product_scope'>): string =>
  (Role.safeParse(u.role).success ? profileLabel(u.role as RoleT, (u.product_scope ?? []) as ProductCode[]) : label(u.role));

/** Tipos de cuenta que ofrece el formulario. Los administradores de producto son el rol OPERADOR con alcance. */
type Kind = 'PRODUCTOS' | 'CONSULTA' | 'GERENTE' | 'ADMIN_TECNICO' | 'SOCIO';
const KINDS: { value: Kind; label: string; sub: string }[] = [
  { value: 'PRODUCTOS', label: 'Administrador de productos', sub: 'Cuenta General, aportaciones o General' },
  { value: 'CONSULTA', label: 'Consulta', sub: 'Ve todo y revisa la bitácora; no registra' },
  { value: 'GERENTE', label: 'Gerente', sub: 'Aprueba préstamos y configura' },
  { value: 'ADMIN_TECNICO', label: 'Administrador técnico', sub: 'Usuarios y respaldos' },
  { value: 'SOCIO', label: 'Socio', sub: 'Solo consulta su cuenta' }];
/** Filtro de la lista: los administradores de producto se buscan por área. */
const PROFILE_FILTERS = [
  ...PRODUCT_AREAS.map((a) => ({ value: `AREA:${a.id}`, label: a.profile })),
  ...(['CONSULTA', 'GERENTE', 'ADMIN_TECNICO', 'SOCIO'] as const).map((r) => ({ value: r, label: ROLE_LABELS[r] }))];
const matchesProfile = (f: string, u: UserRow): boolean => {
  if (!f) return true;
  if (!f.startsWith('AREA:')) return u.role === f;
  const area = PRODUCT_AREAS.find((a) => `AREA:${a.id}` === f);
  return u.role === 'OPERADOR' && Boolean(area?.products.some((p) => !u.product_scope?.length || u.product_scope.includes(p)));
};

/** Aviso que queda en la pantalla después de guardar (el correo pudo no salir). */
type Notice = { tone: 'ok' | 'warn'; title: string; text: string };
function mailNotice(r: UserSaved, what: string): Notice | null {
  if (!r.welcome) return null;
  if (r.welcome.sent) return { tone: 'ok', title: `${what}. Correo enviado.`, text: `La contraseña temporal se envió a ${r.welcome.to}. Al entrar por primera vez, el sistema le pedirá cambiarla.` };
  return { tone: 'warn', title: `${what}, pero el correo no salió.`, text: `El servidor de correo respondió: ${r.welcome.error}. Use «Contraseña nueva» en la lista para enviarla otra vez.` };
}

export function UsersScreen() {
  const q = useAsync(() => api.users(), []);
  const [creating, setCreating] = useState(false);
  const [resetting, setResetting] = useState<UserRow | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [text, setText] = useState('');
  const [profile, setProfile] = useState('');
  const [state, setState] = useState<UserState>('todos');
  const toggle = useSubmit();
  const toast = useToast();
  return (
    <>
      <BackLink href={href('/more')}>Más opciones</BackLink>
      <PageHead title="Usuarios" subtitle="Quién puede entrar al sistema y qué puede hacer." actions={<Button variant="primary" size="lg" icon="plus" onClick={() => { setNotice(null); setCreating(true); }}>Agregar un usuario</Button>} />
      {toggle.error && <ErrorBox error={toggle.error} />}
      {notice && <Alert tone={notice.tone} title={notice.title}>{notice.text}</Alert>}
      <Async state={q}>{(all) => {
        const found = all.filter((u) => matchesText(text, u.username, u.display_name) && matchesProfile(profile, u));
        const rows = found.filter((u) => isUserState(state, u));
        return (
        <div className="stack">
        <ListTools>
          <SearchBox label="Buscar un usuario" value={text} onChange={setText} placeholder="Nombre o nombre de usuario" />
          <SelectField label="Perfil" value={profile} onChange={setProfile} placeholder="Todos los perfiles" options={PROFILE_FILTERS} />
          <ChipFilter label="Estado" value={state} onChange={setState} options={USER_STATES} count={(id) => found.filter((u) => isUserState(id, u)).length} />
        </ListTools>
        <FilterSummary shown={rows.length} total={all.length} active={Boolean(text.trim() || profile || state !== 'todos')} onClear={() => { setText(''); setProfile(''); setState('todos'); }} />
        <Table<UserRow> caption="Usuarios" rows={rows} rowKey={(u) => u.id} emptyTitle={all.length ? 'Ningún usuario coincide' : 'No hay usuarios'} columns={[
          { key: 'u', header: 'Nombre de usuario', render: (u) => <span className="mono">{u.username}</span> }, { key: 'n', header: 'Nombre', render: (u) => u.display_name },
          { key: 'r', header: 'Perfil', render: (u) => userProfile(u) },
          { key: 'a', header: 'Estado', render: (u) => <span className="row" style={{ gap: ".5rem" }}><Badge tone={u.active ? 'ok' : 'neutral'}>{u.active ? 'Activo' : 'Inactivo'}</Badge>{u.active && u.must_change_password && <Badge tone="warn">Contraseña temporal</Badge>}</span> },
          { key: 'x', header: 'Acciones', render: (u) => (
            <span className="row" style={{ gap: ".5rem" }}>
              <Button size="sm" disabled={toggle.pending} onClick={async () => { const r = await toggle.run((k) => api.userUpdate(u.id, { active: !u.active }, k)); if (r) { toast.push('ok', u.active ? 'Usuario desactivado.' : 'Usuario activado.'); q.reload(); } }}>
                {u.active ? 'Desactivar' : 'Activar'}
              </Button>
              {u.active && <Button size="sm" onClick={() => { setNotice(null); setResetting(u); }}>Contraseña nueva</Button>}
            </span>
          ) }]} />
        </div>
        );
      }}</Async>
      {creating && <UserModal onClose={() => setCreating(false)} onDone={(r) => {
        setCreating(false); q.reload();
        const n = mailNotice(r, r.portal ? 'Se crearon la cuenta de trabajo y la del portal' : 'Usuario creado');
        if (n) setNotice(n); else toast.push('ok', 'Usuario creado.');
      }} />}
      {resetting && <ResetPasswordModal user={resetting} onClose={() => setResetting(null)} onDone={(r) => {
        setResetting(null); q.reload();
        setNotice(mailNotice(r, `Contraseña temporal nueva para ${r.username}`));
      }} />}
    </>
  );
}

function UserModal({ onClose, onDone }: { onClose: () => void; onDone: (r: UserSaved) => void }) {
  const [kind, setKind] = useState<Kind>('PRODUCTOS');
  const [areas, setAreas] = useState<string[]>([]);
  const [consultaArea, setConsultaArea] = useState('');
  const [f, setF] = useState({ username: '', display_name: '', password: '', email: '', portal_username: '' });
  const [member, setMember] = useState<Member | null>(null);
  const [alsoMember, setAlsoMember] = useState(false);
  const [byMail, setByMail] = useState(true);
  const s = useSubmit();
  const set = (k: keyof typeof f) => (v: string) => setF((p) => ({ ...p, [k]: v }));
  const socio = kind === 'SOCIO';
  const portal = !socio && alsoMember;
  // La cuenta del portal lleva su propia contraseña temporal: solo se entrega por correo.
  const mail = byMail || portal;
  const weak = !mail && f.password !== '' && f.password.length < 10 ? 'Use al menos 10 caracteres' : undefined;
  const badEmail = mail && f.email.trim() !== '' && !looksLikeEmail(f.email) ? 'Escriba un correo válido, por ejemplo nombre@correo.com' : undefined;
  const pick = (m: Member) => {
    setMember(m);
    const email = m.email.trim();
    setF((p) => ({
      ...p,
      display_name: p.display_name.trim() ? p.display_name : fullName(m),
      email: p.email.trim() ? p.email : email,
      ...(socio ? { username: p.username.trim() ? p.username : email } : { portal_username: p.portal_username.trim() ? p.portal_username : email || (p.username.trim() ? `${p.username.trim()}.socio` : '') })}));
  };
  const role: RoleT = kind === 'PRODUCTOS' ? 'OPERADOR' : kind;
  const scope: ProductCode[] = kind === 'PRODUCTOS'
    ? PRODUCT_AREAS.filter((a) => areas.includes(a.id)).flatMap((a) => [...a.products])
    : kind === 'CONSULTA' ? [...(PRODUCT_AREAS.find((a) => a.id === consultaArea)?.products ?? [])] : [];
  const ready = f.username.trim().length >= 3 && f.display_name.trim().length >= 2
    && (kind !== 'PRODUCTOS' || areas.length > 0)
    && (!socio || member !== null)
    && (!portal || (member !== null && f.portal_username.trim().length >= 3))
    && (mail ? looksLikeEmail(f.email) : f.password.length >= 10);
  async function save() {
    const r = await s.run((k) => api.userCreate({
      username: f.username.trim(), display_name: f.display_name.trim(), role,
      ...(scope.length ? { product_scope: scope } : {}),
      ...(socio && member ? { member_id: member.id } : {}),
      ...(portal && member ? { portal_member_id: member.id, portal_username: f.portal_username.trim() } : {}),
      ...(mail ? { welcome_email: f.email.trim() } : { password: f.password })}, k));
    if (r) onDone(r);
  }
  return (
    <Modal title="Agregar un usuario" wide onClose={onClose} busy={s.pending}
      footer={<><Button onClick={onClose} disabled={s.pending}>Atrás</Button>
        <Button variant="primary" busy={s.pending} disabled={!ready} onClick={save}>{mail ? 'Crear y enviar el correo' : 'Guardar usuario'}</Button></>}>
      <div className="stack">
        <ChoiceGroup label="¿Qué tipo de cuenta?" value={kind} onChange={(v) => { setKind(v as Kind); setMember(null); }} options={KINDS} />

        {kind === 'PRODUCTOS' && (
          <fieldset className="stack tight" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend style={{ fontWeight: 700, marginBottom: '.3rem' }}>¿Qué administra? Puede marcar varios.</legend>
            {PRODUCT_AREAS.map((a) => (
              <Check key={a.id} checked={areas.includes(a.id)} onChange={(on) => setAreas((p) => (on ? [...p, a.id] : p.filter((x) => x !== a.id)))}>
                {a.profile} <span className="muted" style={{ fontWeight: 400 }}>· {a.covers}</span>
              </Check>
            ))}
            {s.error?.fields?.product_scope && <span className="err" role="alert">{s.error.fields.product_scope}</span>}
            <p className="muted" style={{ margin: 0 }}>Registra socios, solicitudes, aportaciones y cobros, y aprueba y entrega los préstamos, solo de lo marcado. Un préstamo que él mismo solicitó lo aprueba otra persona, y todo queda en la bitácora de movimientos, que revisa la cuenta de Consulta.</p>
          </fieldset>
        )}
        {kind === 'CONSULTA' && (
          <SelectField label="¿Qué productos consulta?" value={consultaArea} onChange={setConsultaArea}
            options={[{ value: '', label: 'Todos los productos' }, ...PRODUCT_AREAS.map((a) => ({ value: a.id, label: a.label }))]} />
        )}

        {socio && (member ? (
          <Alert tone="info" title={`Cuenta de ${fullName(member)} (${member.code})`}>
            Solo podrá ver sus ahorros, sus aportaciones, sus préstamos y su calendario de pagos. No puede cambiar nada. <Button size="sm" onClick={() => setMember(null)}>Escoger a otro socio</Button>
          </Alert>
        ) : (
          <div className="stack tight">
            <strong>¿De qué socio es esta cuenta?</strong>
            <PersonPicker onPick={pick} autoFocus={false} limit={5} />
            {s.error?.fields?.member_id && <span className="err" role="alert">{s.error.fields.member_id}</span>}
          </div>
        ))}

        <TextField label="Nombre de la persona" required value={f.display_name} onChange={set('display_name')} error={s.error?.fields?.display_name} />
        <TextField label={socio ? 'Nombre de usuario (puede ser su correo)' : 'Nombre de usuario de la cuenta de trabajo'} required value={f.username} onChange={set('username')} autoComplete="off" error={s.error?.fields?.username} />

        {!socio && (
          <div className="stack tight">
            <Check checked={alsoMember} onChange={(v) => { setAlsoMember(v); if (!v) setMember(null); }}>Esta persona también es socia o cliente de la cooperativa (tiene o puede tener ahorros o préstamos)</Check>
            {alsoMember && (member ? (
              <div className="stack tight">
                <Alert tone="info" title={`También se abre su cuenta del portal: ${fullName(member)} (${member.code})`}>
                  Es una cuenta aparte, con su propio usuario y su propia contraseña, para ver sus ahorros, aportaciones y préstamos como cualquier socio o cliente. Con la cuenta de trabajo no puede ver su portal, y con la del portal no puede registrar nada. <Button size="sm" onClick={() => setMember(null)}>Escoger a otro socio</Button>
                </Alert>
                <TextField label="Nombre de usuario de su cuenta del portal" required value={f.portal_username} onChange={set('portal_username')} autoComplete="off" error={s.error?.fields?.portal_username} hint="Puede ser su correo. Debe ser distinto del de la cuenta de trabajo." />
                {s.error?.fields?.portal_member_id && <span className="err" role="alert">{s.error.fields.portal_member_id}</span>}
              </div>
            ) : (
              <div className="stack tight">
                <strong>¿Quién es en el registro de socios y clientes?</strong>
                <PersonPicker onPick={pick} autoFocus={false} limit={5} />
              </div>
            ))}
          </div>
        )}

        <ChoiceGroup label="Contraseña para empezar" value={mail ? 'correo' : 'manual'} onChange={(v) => setByMail(v === 'correo')} options={[
          { value: 'correo', label: 'Enviarla por correo', sub: 'El sistema crea una temporal y la envía con la bienvenida' },
          ...(portal ? [] : [{ value: 'manual', label: 'Escribirla yo', sub: 'Usted se la entrega en persona' }])]} />
        {mail ? (
          <TextField label="Correo de la persona" type="email" required value={f.email} onChange={set('email')} autoComplete="off" error={badEmail ?? s.error?.fields?.welcome_email}
            hint={portal ? 'Recibirá un solo correo con las dos cuentas: usuario y contraseña temporal de cada una.' : 'Recibirá su usuario, una contraseña temporal y el enlace para entrar.'} />
        ) : (
          <TextField label="Contraseña para empezar" type="password" required value={f.password} onChange={set('password')} autoComplete="new-password" error={weak ?? s.error?.fields?.password} hint="Al menos 10 caracteres, con letras y números." />
        )}
        <p className="muted" style={{ margin: 0 }}>Al entrar por primera vez, el sistema le pedirá cambiar la contraseña.</p>
        {s.error && !s.error.fields && <ErrorBox error={s.error} />}
      </div>
    </Modal>
  );
}

/** Contraseña temporal nueva por correo (olvido o correo de bienvenida que no llegó). La anterior deja de servir. */
function ResetPasswordModal({ user, onClose, onDone }: { user: UserRow; onClose: () => void; onDone: (r: UserSaved) => void }) {
  const [email, setEmail] = useState(looksLikeEmail(user.username) ? user.username : '');
  const s = useSubmit();
  const bad = email.trim() !== '' && !looksLikeEmail(email) ? 'Escriba un correo válido, por ejemplo nombre@correo.com' : undefined;
  return (
    <Modal title={`Contraseña nueva para ${user.display_name}`} onClose={onClose} busy={s.pending}
      footer={<><Button onClick={onClose} disabled={s.pending}>Atrás</Button>
        <Button variant="primary" busy={s.pending} disabled={!looksLikeEmail(email)} onClick={async () => { const r = await s.run((k) => api.userUpdate(user.id, { send_temporary_to: email.trim() }, k)); if (r) onDone(r); }}>Enviar contraseña nueva</Button></>}>
      <div className="stack">
        <p style={{ margin: 0 }}>El sistema crea una contraseña temporal para <span className="mono">{user.username}</span> ({userProfile(user)}) y la envía a este correo. La contraseña anterior deja de servir y, al entrar, se le pedirá cambiarla.</p>
        <TextField label="Correo de la persona" type="email" required value={email} onChange={setEmail} autoComplete="off" error={bad ?? s.error?.fields?.send_temporary_to} />
        {s.error && !s.error.fields && <ErrorBox error={s.error} />}
      </div>
    </Modal>
  );
}

/* ───── Bitácora ───── */
export function AuditScreen() {
  const q = useAsync(() => api.audit(), []);
  const [filter, setFilter] = useState('');
  const [actor, setActor] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const actors = useMemo(() => [...new Set((q.data ?? []).map((r) => r.actor))].sort(), [q.data]);
  const rows = useMemo(() => [...(q.data ?? [])]
    .filter((r) => (!actor || r.actor === actor) && inDateRange(r.at, from, to) && matchesText(filter, r.actor, actionLabel(r.action), r.action, r.entity))
    .sort((a, b) => b.at.localeCompare(a.at)), [q.data, filter, actor, from, to]);
  const total = q.data?.length ?? 0;
  return (
    <>
      <BackLink href={href('/more')}>Más opciones</BackLink>
      <PageHead title="Historial de cambios" subtitle="Aquí queda anotado quién hizo cada cosa y cuándo. Nada se borra." />
      <div className="card stack tight" style={{ marginBottom: '1rem' }}>
        <ListTools>
          <SearchBox label="Buscar en el historial" value={filter} onChange={setFilter} placeholder="Por ejemplo: pago, aprobó, nombre de usuario" />
          <SelectField label="Quién" value={actor} onChange={setActor} placeholder="Todas las personas" options={actors.map((a) => ({ value: a, label: a }))} />
          <DateRange from={from} to={to} onFrom={setFrom} onTo={setTo} />
        </ListTools>
        <FilterSummary shown={rows.length} total={total} active={Boolean(filter.trim() || actor || from || to)} onClear={() => { setFilter(''); setActor(''); setFrom(''); setTo(''); }} />
      </div>
      <Async state={q}>{() => (
        <div className="stack tight">
        {rows.length > AUDIT_SHOWN && <p className="muted" style={{ margin: 0 }}>Se muestran los {AUDIT_SHOWN} más recientes de {rows.length}. Use la búsqueda o las fechas para encontrar otros.</p>}
        <Table<AuditEntry> caption="Historial de cambios" rows={rows.slice(0, AUDIT_SHOWN)} rowKey={(r) => r.id} emptyTitle={total ? 'Nada coincide con lo que eligió' : 'Todavía no hay nada anotado'} columns={[
          { key: 'a', header: 'Fecha', render: (r) => formatDateTime(r.at) }, { key: 'u', header: 'Quién', render: (r) => r.actor },
          { key: 'x', header: 'Qué hizo', render: (r) => <strong>{actionLabel(r.action)}</strong> },
          { key: 'e', header: 'Detalle', render: (r) => <details className="tech"><summary>Ver</summary><pre>{`${r.action}
${r.entity} ${r.entity_id}`}</pre></details> }]} />
        </div>
      )}</Async>
    </>
  );
}

/* ───── Respaldo ───── */
/* ───── Bitácora de movimientos: revisión de lo que registró cada cuenta ───── */
const REVIEW_STATES = [['pendientes', 'Por revisar'], ['todos', 'Todos']] as const;
export function MovementsScreen() {
  const [state, setState] = useState<(typeof REVIEW_STATES)[number][0]>('pendientes');
  const [areaId, setAreaId] = useState('');
  const q = useAsync(() => api.movements({ pending: state === 'pendientes', area: areaId }), [state, areaId]);
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const s = useSubmit();
  const toast = useToast();
  const reviewable = (r: MovementRow) => !r.own && !r.reviewed;
  return (
    <>
      <BackLink href={href('/more')}>Más opciones</BackLink>
      <PageHead title="Bitácora de movimientos" subtitle="Solicitudes, cobros, desembolsos y retiros que registró cada cuenta. Revíselos y márquelos como revisados." />
      <Alert tone="info">Nadie revisa lo que hizo él mismo: sus propios movimientos los revisa otra persona con permiso de revisión (por ejemplo, la Junta de Vigilancia con un usuario de Consulta).</Alert>
      <Async state={q}>{({ rows, pending }) => {
        const selectable = rows.filter(reviewable);
        const chosen = picked.filter((id) => selectable.some((r) => r.audit_id === id));
        return (
        <div className="stack">
          <ListTools>
            <ChipFilter label="Revisión" value={state} onChange={(v) => { setState(v); setPicked([]); }} options={REVIEW_STATES} />
            <SelectField label="Producto" value={areaId} onChange={(v) => { setAreaId(v); setPicked([]); }} placeholder="Todos los productos" options={PRODUCT_AREAS.map((a) => ({ value: a.id, label: a.label }))} />
          </ListTools>
          <p className="muted" style={{ margin: 0 }}>{pending === 0 ? 'Todo está revisado.' : `${pending} movimiento(s) por revisar en total.`}</p>
          <Table<MovementRow> caption="Bitácora de movimientos" rows={rows} rowKey={(r) => r.audit_id} emptyTitle={state === 'pendientes' ? 'No hay movimientos por revisar' : 'Todavía no hay movimientos'} columns={[
            { key: 'c', header: 'Revisar', render: (r) => (reviewable(r)
              ? <Check checked={chosen.includes(r.audit_id)} onChange={(v) => setPicked((p) => (v ? [...p, r.audit_id] : p.filter((x) => x !== r.audit_id)))}><span className="sr-only">Escoger</span></Check>
              : null) },
            { key: 'd', header: 'Fecha', render: (r) => formatDateTime(r.at) }, { key: 'u', header: 'Quién', render: (r) => <span className="mono">{r.actor}</span> },
            { key: 'x', header: 'Qué hizo', render: (r) => <strong>{r.label}</strong> },
            { key: 'p', header: 'Producto', render: (r) => r.areas.join(', ') || '—' },
            { key: 'm', header: 'Afiliado', render: (r) => r.member_code ?? '—' }, { key: 'f', header: 'Referencia', render: (r) => r.reference ?? '—' },
            { key: 'a', header: 'Importe', numeric: true, render: (r) => (r.amount ? <Money value={r.amount} /> : '—') },
            { key: 'r', header: 'Revisión', render: (r) => (r.reviewed
              ? <span title={r.reviewed.note}>Revisado por {r.reviewed.by}, {formatDateTime(r.reviewed.at)}</span>
              : r.own ? <Badge tone="neutral">Lo revisa otra persona</Badge> : <Badge tone="warn">Por revisar</Badge>) }]} />
          {selectable.length > 0 && (
            <div className="card stack tight">
              <TextField label="Nota de la revisión (opcional)" value={note} onChange={setNote} hint="Por ejemplo: cotejado con los comprobantes." />
              {s.error && <ErrorBox error={s.error} />}
              <div className="form-actions">
                <Button onClick={() => setPicked(selectable.map((r) => r.audit_id))} disabled={s.pending}>Escoger todos ({selectable.length})</Button>
                <Button variant="primary" busy={s.pending} disabled={!chosen.length} onClick={async () => {
                  const r = await s.run((k) => api.movementsReview({ audit_ids: chosen, ...(note.trim() ? { note: note.trim() } : {}) }, k));
                  if (r) { toast.push('ok', `${r.reviewed} movimiento(s) revisado(s).`); setPicked([]); setNote(''); q.reload(); }
                }}>Marcar {chosen.length || ''} como revisados</Button>
              </div>
            </div>
          )}
        </div>
        );
      }}</Async>
    </>
  );
}

export function BackupScreen() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ApiException | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const sync = useAsync(() => api.syncStatus().catch(() => null), []);
  useEffect(() => { setInfo(null); }, []);
  async function download() {
    setBusy(true); setErr(null);
    try {
      const data = await api.backupExport();
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      downloadFile(`coopasaportes-respaldo-${stamp}.json`, JSON.stringify(data, null, 2), 'application/json');
      setInfo('Listo, la copia se descargó. Guárdela en un lugar seguro: contiene todos los datos.');
    } catch (e) { setErr(ApiException.from(e)); } finally { setBusy(false); }
  }
  return (
    <>
      <BackLink href={href('/more')}>Más opciones</BackLink>
      <PageHead title="Copia de seguridad" subtitle="Un archivo con toda la información de la cooperativa." />
      <div className="stack">
        <Card>
          <p>La copia incluye afiliados, préstamos, recibos, ajustes y el historial. No incluye contraseñas. Guárdela en un lugar seguro.</p>
          <Button variant="primary" size="lg" icon="download" busy={busy} onClick={() => void download()}>Descargar la copia de seguridad</Button>
          {info && <div className="mt"><Alert tone="ok">{info}</Alert></div>}
          {err && <div className="mt"><ErrorBox error={err} /></div>}
        </Card>
        {sync.data && <Disclosure title="Detalle técnico (para quien administra el sistema)"><pre className="mono" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{JSON.stringify(sync.data, null, 2)}</pre></Disclosure>}
        <p className="muted small">Las copias externas y las pruebas de restauración se hacen fuera de esta pantalla.</p>
      </div>
    </>
  );
}
