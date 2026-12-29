import { useState, type FormEvent } from 'react';
import { api } from '../api/endpoints';
import { ApiException } from '../api/client';
import { Alert, Button, Card, ErrorBox } from '../ui/basic';
import { TextField } from '../ui/Field';
import { LogoPrincipal } from '../ui/Logo';

type Step = 'identity' | 'email' | 'otp' | 'password' | 'done';

export function Activate({ onBack }: { onBack: () => void }) {
  const [step, setStep] = useState<Step>('identity');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiException | null>(null);

  const [docNumber, setDocNumber] = useState('');
  const [memberName, setMemberName] = useState('');
  const [email, setEmail] = useState('');
  const [emailMasked, setEmailMasked] = useState('');
  const [otp, setOtp] = useState('');
  const [password, setPassword] = useState('');
  const [passwordAgain, setPasswordAgain] = useState('');
  const [username, setUsername] = useState('');

  async function checkIdentity(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.activateCheck(docNumber.replace(/[^0-9]/g, ''));
      setMemberName(r.name);
      setStep('email');
    } catch (x) {
      setError(ApiException.from(x));
    } finally {
      setBusy(false);
    }
  }

  async function sendOtp(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.activateOtp(docNumber.replace(/[^0-9]/g, ''), email);
      setEmailMasked(r.email_masked);
      setStep('otp');
    } catch (x) {
      setError(ApiException.from(x));
    } finally {
      setBusy(false);
    }
  }

  async function completeActivation(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (password !== passwordAgain) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.activateComplete(docNumber.replace(/[^0-9]/g, ''), otp, password, email);
      setUsername(r.username);
      setStep('done');
    } catch (x) {
      setError(ApiException.from(x));
    } finally {
      setBusy(false);
    }
  }

  const mismatch = passwordAgain && password !== passwordAgain ? 'Las contraseñas no coinciden' : undefined;
  const short = password && password.length < 10 ? 'Al menos 10 caracteres' : undefined;
  const noLettersNumbers = password && password.length >= 10 && (!/[A-Za-z]/.test(password) || !/\d/.test(password))
    ? 'Debe combinar letras y números' : undefined;

  return (
    <div className="login-wrap">
      <Card className="login-card">
        <LogoPrincipal className="login-logo" />
        <h1 style={{ fontSize: '1.3rem', textAlign: 'center', marginBottom: 8 }}>Activar mi cuenta</h1>

        {step === 'identity' && (
          <>
            <p className="muted" style={{ textAlign: 'center', fontSize: '0.95rem' }}>
              Escriba su número de identidad (sin guiones) para activar su cuenta del portal.
            </p>
            <form onSubmit={checkIdentity} className="stack" noValidate>
              <TextField label="Número de identidad" value={docNumber} onChange={setDocNumber} required autoFocus
                placeholder="0801200100123" inputMode="numeric" error={error?.fields?.doc_number} />
              {error && !error.fields && <ErrorBox error={error} />}
              <Button type="submit" variant="primary" size="lg" busy={busy} disabled={!docNumber.replace(/[^0-9]/g, '')}>
                {busy ? 'Verificando…' : 'Continuar'}
              </Button>
            </form>
          </>
        )}

        {step === 'email' && (
          <>
            <Alert tone="ok" title={`Bienvenido/a, ${memberName.split(' ')[0]}`}>
              Su identidad fue verificada. Ahora escriba un correo electrónico para su cuenta.
            </Alert>
            <form onSubmit={sendOtp} className="stack" noValidate>
              <TextField label="Correo electrónico" value={email} onChange={setEmail} required autoFocus
                placeholder="nombre@correo.com" autoComplete="email" error={error?.fields?.email} />
              <p className="muted" style={{ fontSize: '0.85rem' }}>
                Le enviaremos un código de 6 dígitos a este correo para verificarlo.
              </p>
              {error && !error.fields && <ErrorBox error={error} />}
              <Button type="submit" variant="primary" size="lg" busy={busy} disabled={!email}>
                {busy ? 'Enviando código…' : 'Enviar código de verificación'}
              </Button>
            </form>
          </>
        )}

        {step === 'otp' && (
          <>
            <Alert tone="info">
              Enviamos un código de 6 dígitos a <strong>{emailMasked}</strong>. Revise su bandeja (y la carpeta de spam).
            </Alert>
            <form onSubmit={(e) => { e.preventDefault(); setStep('password'); }} className="stack" noValidate>
              <TextField label="Código de verificación" value={otp} onChange={(v) => setOtp(v.replace(/[^0-9]/g, '').slice(0, 6))}
                required autoFocus placeholder="000000" inputMode="numeric" maxLength={6} />
              {error && <ErrorBox error={error} />}
              <Button type="submit" variant="primary" size="lg" disabled={otp.length !== 6}>
                Continuar
              </Button>
            </form>
          </>
        )}

        {step === 'password' && (
          <>
            <Alert tone="info">
              Último paso: escoja una contraseña para su cuenta.
            </Alert>
            <form onSubmit={completeActivation} className="stack" noValidate>
              <TextField label="Contraseña" type="password" value={password} onChange={setPassword}
                required autoComplete="new-password" error={short ?? noLettersNumbers ?? error?.fields?.password} />
              <TextField label="Repita la contraseña" type="password" value={passwordAgain} onChange={setPasswordAgain}
                required autoComplete="new-password" error={mismatch} />
              {error && !error.fields && <ErrorBox error={error} />}
              <Button type="submit" variant="primary" size="lg" busy={busy}
                disabled={!password || !passwordAgain || !!mismatch || !!short || !!noLettersNumbers}>
                {busy ? 'Activando cuenta…' : 'Activar mi cuenta'}
              </Button>
            </form>
          </>
        )}

        {step === 'done' && (
          <>
            <Alert tone="ok" title="Cuenta activada">
              Su cuenta fue activada exitosamente. Ahora puede iniciar sesión con:
            </Alert>
            <div style={{ background: 'var(--bg-raised)', padding: 16, borderRadius: 8, margin: '12px 0' }}>
              <p style={{ margin: 0 }}><strong>Usuario:</strong> {username}</p>
              <p style={{ margin: '4px 0 0' }}><strong>Contraseña:</strong> la que acaba de escoger</p>
            </div>
            <Button variant="primary" size="lg" onClick={onBack} style={{ width: '100%' }}>
              Ir a iniciar sesión
            </Button>
          </>
        )}

        {step !== 'done' && (
          <button type="button" onClick={onBack} className="link-btn" style={{ marginTop: 12, textAlign: 'center', display: 'block', width: '100%' }}>
            ← Volver a iniciar sesión
          </button>
        )}
      </Card>
    </div>
  );
}
