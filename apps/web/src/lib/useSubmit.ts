import { useCallback, useRef, useState } from 'react';
import { ApiException } from '../api/client';

/**
 * Envío de formulario con idempotency_key por INTENTO.
 * La clave se conserva si no hay certeza de que el servidor procesó la petición (red / 5xx), de modo que el
 * reintento sea idempotente; se renueva tras éxito o tras un rechazo definitivo (4xx), cuando el usuario puede cambiar el contenido.
 * Si se pasa `signature` (huella del contenido) y cambió desde el intento anterior, también se renueva la clave.
 */
export function useSubmit() {
  const keyRef = useRef<string>(crypto.randomUUID());
  const sigRef = useRef<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiException | null>(null);

  const run = useCallback(async <T,>(fn: (idempotencyKey: string) => Promise<T>, signature?: string): Promise<T | undefined> => {
    if (pending) return undefined;
    if (signature !== undefined) {
      if (sigRef.current !== null && sigRef.current !== signature) keyRef.current = crypto.randomUUID();
      sigRef.current = signature;
    }
    setPending(true);
    setError(null);
    try {
      const out = await fn(keyRef.current);
      keyRef.current = crypto.randomUUID();
      return out;
    } catch (e) {
      const ex = ApiException.from(e);
      if (!ex.retryable) keyRef.current = crypto.randomUUID();
      setError(ex);
      return undefined;
    } finally {
      setPending(false);
    }
  }, [pending]);

  const reset = useCallback(() => { setError(null); keyRef.current = crypto.randomUUID(); sigRef.current = null; }, []);
  return { run, pending, error, clearError: () => setError(null), reset };
}
