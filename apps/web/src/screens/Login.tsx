import { useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../auth';
import { api } from '../api/endpoints';
import { ApiException, warmup } from '../api/client';
import { useSubmit } from '../lib/useSubmit';
import { Alert, Button, Card, ErrorBox } from '../ui/basic';
import { TextField } from '../ui/Field';
import { useToast } from '../ui/Toast';
import { LogoPrincipal } from '../ui/Logo';
import { Activate } from './Activate';

export function Login() {
  const { login } = useAuth();
  const [username, setU] = useState('');
  const [password, setP] = useState('');
  const [error, setError] = useState<ApiException | null>(null);
  const [busy, setBusy] = useState(false);
  const [showActivate, setShowActivate] = useState(false);

  useEffect(() => { warmup(); }, []);

  if (showActivate) return <Activate onBack={() => setShowActivate(false)} />;

  async function doLogin() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await login(username.trim(), password); } catch (x) { setError(ApiException.from(x)); } finally { setBusy(false); }
  }
  function submit(e: FormEvent) { e.preventDefault(); void doLogin(); }
  return (
    <div className="login-wrap">
      <Card className="login-card">
        <LogoPrincipal className="login-logo" />
        <h1 className="sr-only">coopasaportes — Entrar</h1>
        <p className="muted" style={{ fontSize: '1.1rem', textAlign: 'center' }}>Escriba su usuario y su contraseña para entrar.</p>
        <form onSubmit={submit} className="stack" noValidate>
          <TextField label="Usuario" value={username} onChange={setU} required autoComplete="username" autoFocus
            error={error?.fields?.username} />
          <TextField label="Contraseña" type="password" value={password} onChange={setP} required autoComplete="current-password"
            error={error?.fields?.password} />
          {error && <ErrorBox error={error} onRetry={error.retryable ? doLogin : undefined} />}
          <Button type="submit" variant="primary" size="lg" busy={busy} disabled={!username || !password}>{busy ? 'Entrando…' : 'Entrar'}</Button>
        </form>
        <div style={{ textAlign: 'center', marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
          <p className="muted" style={{ fontSize: '0.9rem', margin: '0 0 8px' }}>¿Primera vez en el portal?</p>
          <Button variant="ghost" onClick={() => setShowActivate(true)}>Activar mi cuenta</Button>
        </div>
      </Card>
    </div>
  );
}

export function ChangePassword({ forced }: { forced?: boolean }) {
  const { clearMustChange, logout } = useAuth();
  const toast = useToast();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const s = useSubmit();
  const mismatch = again !== '' && next !== again ? 'Las dos contraseñas no son iguales. Escríbalas otra vez.' : undefined;
  const short = next !== '' && next.length < 10 ? 'La contraseña debe tener al menos 10 letras, números o símbolos.' : undefined;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mismatch || short) return;
    const r = await s.run((key) => api.changePassword(cur, next, key));
    if (r !== undefined) { toast.push('ok', 'Contraseña actualizada.'); clearMustChange(); }
  }
  return (
    <div className="login-wrap">
      <Card className="login-card">
        <h1>Cambiar la contraseña</h1>
        {forced && <Alert tone="warn">Por seguridad, primero debe escoger una contraseña nueva.</Alert>}
        <form onSubmit={submit} className="stack mt" noValidate>
          <TextField label="Contraseña actual" type="password" value={cur} onChange={setCur} required autoComplete="current-password" error={s.error?.fields?.current_password} />
          <TextField label="Nueva contraseña" type="password" value={next} onChange={setNext} required autoComplete="new-password" error={short ?? s.error?.fields?.new_password} />
          <TextField label="Escriba otra vez la contraseña nueva" type="password" value={again} onChange={setAgain} required autoComplete="new-password" error={mismatch} />
          {s.error && !s.error.fields && <ErrorBox error={s.error} />}
          <div className="form-actions">
            <Button type="submit" variant="primary" size="lg" busy={s.pending} disabled={!cur || !next || !again}>Guardar contraseña nueva</Button>
            {forced && <Button onClick={() => void logout()}>Salir</Button>}
          </div>
        </form>
      </Card>
    </div>
  );
}
