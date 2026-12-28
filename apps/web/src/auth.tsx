import { createContext, useCallback, useContext, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import type { CoopSettings, Permission, PublicUser } from '@coopasaportes/contracts';
import { api } from './api/endpoints';
import { ApiException, hasToken, setReauthHandler, setToken, setUnauthorizedHandler } from './api/client';
import { Button, ErrorBox } from './ui/basic';
import { TextField } from './ui/Field';
import { Modal } from './ui/Modal';
import { setWorkingDay } from './lib/format';

/** `banner` vacío: entorno real sin aviso (no se muestra la franja). */
export interface CoopInfo { name: string; banner: string; workingDay: string | null; /** Cuenta de caja de cada producto (Configuración general). */ portalAccounts?: CoopSettings['portal_accounts'] }
const TEST_BANNER = 'ENTORNO DE PRUEBAS — DATOS FICTICIOS';

interface AuthCtx {
  user: PublicUser | null;
  booting: boolean;
  mustChange: boolean;
  login: (u: string, p: string) => Promise<void>;
  logout: () => Promise<void>;
  can: (p: Permission) => boolean;
  clearMustChange: () => void;
  coop: CoopInfo;
}
const Ctx = createContext<AuthCtx | null>(null);
export const useAuth = (): AuthCtx => {
  const c = useContext(Ctx);
  if (!c) throw new Error('AuthProvider ausente');
  return c;
};

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [booting, setBooting] = useState(hasToken());
  const [mustChange, setMustChange] = useState(false);
  const [coop, setCoop] = useState<CoopInfo>({ name: 'coopasaportes', banner: '', workingDay: null });
  const [reauth, setReauth] = useState<((ok: boolean) => void) | null>(null);

  /** Ajustes que cambian lo que se ve en todas las pantallas: aviso permanente y fecha de trabajo de la demostración. */
  const loadCoop = useCallback(async () => {
    try {
      const s = await api.settingsGet();
      setWorkingDay(s.demo_as_of ?? null);
      setCoop({ name: s.name, banner: s.banner ?? (s.test_environment ? TEST_BANNER : ''), workingDay: s.demo_as_of ?? null, portalAccounts: s.portal_accounts });
    } catch { /* sin ajustes: se usan los valores por defecto */ }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => setUser(null));
    setReauthHandler(() => new Promise<boolean>((resolve) => setReauth(() => resolve)));
    if (hasToken()) {
      api.me().then(async (u) => { await loadCoop(); setUser(u); }).catch(() => setToken(null)).finally(() => setBooting(false));
    }
    return () => { setUnauthorizedHandler(null); setReauthHandler(null); };
  }, [loadCoop]);

  const login = useCallback(async (u: string, p: string) => {
    const r = await api.login(u, p);
    setToken(r.token);
    if (!r.must_change_password) await loadCoop();
    setUser(r.user);
    setMustChange(Boolean(r.must_change_password));
  }, [loadCoop]);
  const logout = useCallback(async () => {
    try { await api.logout(); } catch { /* sesión ya inválida */ }
    setToken(null);
    setUser(null);
    setMustChange(false);
    window.location.hash = '/';
  }, []);
  const can = useCallback((p: Permission) => Boolean(user?.permissions.includes(p)), [user]);
  const value = useMemo(() => ({ user, booting, mustChange, login, logout, can, coop, clearMustChange: () => { setMustChange(false); void loadCoop(); } }), [user, booting, mustChange, login, logout, can, coop, loadCoop]);
  return (
    <Ctx.Provider value={value}>
      {children}
      {reauth && <ReauthDialog done={(ok) => { reauth(ok); setReauth(null); }} />}
    </Ctx.Provider>
  );
}

/** Algunas acciones (usuarios, ajustes, anular cobros) exigen haber escrito la contraseña hace poco. */
function ReauthDialog({ done }: { done: (ok: boolean) => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiException | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.reauth(password);
      done(true);
    } catch (err) {
      setError(ApiException.from(err));
      setBusy(false);
    }
  }
  return (
    <Modal title="Confirme su contraseña" onClose={() => done(false)} busy={busy}>
      <form onSubmit={submit} className="stack" noValidate>
        <p>Por seguridad, esta acción pide que escriba de nuevo su contraseña.</p>
        <TextField label="Contraseña" type="password" value={password} onChange={setPassword} required autoComplete="current-password" />
        {error && <ErrorBox error={error} />}
        <div className="form-actions">
          <Button type="submit" variant="primary" busy={busy} disabled={!password}>Continuar</Button>
          <Button onClick={() => done(false)} disabled={busy}>Cancelar</Button>
        </div>
      </form>
    </Modal>
  );
}
