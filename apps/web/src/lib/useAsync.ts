import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiException } from '../api/client';

export interface AsyncState<T> { data: T | null; error: ApiException | null; loading: boolean; reload: () => void }
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): AsyncState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiException | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  useEffect(() => {
    const my = ++seq.current;
    setLoading(true);
    setError(null);
    fn()
      .then((d) => { if (my === seq.current) { setData(d); setLoading(false); } })
      .catch((e) => { if (my === seq.current) { setError(ApiException.from(e)); setLoading(false); } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, reload };
}

export function useDebounced<T>(v: T, ms = 250): T {
  const [d, setD] = useState(v);
  // Clave estructural: evita reiniciar el temporizador (y re-renderizar en bucle) cuando v es un objeto nuevo con el mismo contenido.
  const key = typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v);
  const latest = useRef(v);
  latest.current = v;
  useEffect(() => {
    const t = setTimeout(() => setD(latest.current), ms);
    return () => clearTimeout(t);
  }, [key, ms]);
  return d;
}
