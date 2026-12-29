import type { ApiError } from '@coopasaportes/contracts';

function mergeAbort(user: AbortSignal, internal: AbortController): AbortSignal {
  if (user.aborted) { internal.abort(); return internal.signal; }
  user.addEventListener('abort', () => internal.abort(), { once: true });
  return internal.signal;
}

const SESSION_KEY = 'coopasaportes.session';
/** Token solo en memoria; sessionStorage opcional (se borra al cerrar la pestaña). Nunca datos de negocio. */
let token: string | null = null;
try { token = window.sessionStorage.getItem(SESSION_KEY); } catch { /* sin almacenamiento */ }

let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null): void { onUnauthorized = fn; }
/** Pide de nuevo la contraseña cuando una acción exige autenticación reciente; true = se puede reintentar. */
let onReauth: (() => Promise<boolean>) | null = null;
export function setReauthHandler(fn: (() => Promise<boolean>) | null): void { onReauth = fn; }
export function setToken(t: string | null): void {
  token = t;
  try { if (t) window.sessionStorage.setItem(SESSION_KEY, t); else window.sessionStorage.removeItem(SESSION_KEY); } catch { /* ignorar */ }
}
export const hasToken = (): boolean => token !== null;

const isLocal = typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
const BASE = ((import.meta.env.VITE_API_URL as string | undefined) ?? (isLocal ? 'http://localhost:8787' : '')).replace(/\/+$/, '');
export const API_BASE = BASE;

export class ApiException extends Error {
  code: string;
  status: number;
  fields?: Record<string, string>;
  /** true si no hay certeza de que el servidor procesó la petición (red/5xx): conviene reintentar con la MISMA idempotency_key. */
  retryable: boolean;
  constructor(status: number, e: ApiError, retryable = false) {
    super(e.message);
    this.status = status;
    this.code = e.code;
    this.fields = e.fields;
    this.retryable = retryable;
  }
  static from(e: unknown): ApiException {
    if (e instanceof ApiException) return e;
    return new ApiException(0, { code: 'UNKNOWN', message: e instanceof Error ? e.message : 'Error inesperado' });
  }
}

const FRIENDLY: Record<string, string> = {
  FORBIDDEN: 'No tiene permiso para esta acción.',
  UNAUTHORIZED: 'Su sesión expiró. Inicie sesión de nuevo.',
  CONFLICT: 'Otro usuario modificó estos datos. Recargue e intente de nuevo.',
  IDEMPOTENCY_CONFLICT: 'Esta operación ya se envió con otro contenido. Revise y vuelva a intentar.',
  RATE_LIMITED: 'Demasiados intentos. Espere unos minutos.'};

function unwrap<T>(json: unknown): T {
  if (json && typeof json === 'object' && 'ok' in json && (json as { ok: unknown }).ok === true && 'data' in json) {
    return (json as { data: T }).data;
  }
  return json as T;
}

export interface ReqOpts { query?: Record<string, string | number | undefined | null>; body?: unknown; idempotencyKey?: string; signal?: AbortSignal; reauthed?: boolean }

export async function request<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, opts: ReqOpts = {}): Promise<T> {
  const url = new URL(`${BASE}/api${path}`, window.location.origin);
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let body: string | undefined;
  if (opts.body !== undefined || opts.idempotencyKey) {
    headers['Content-Type'] = 'application/json';
    const payload = { ...(opts.body as object | undefined), ...(opts.idempotencyKey ? { idempotency_key: opts.idempotencyKey } : {}) };
    body = JSON.stringify(payload);
  }
  const MAX_RETRIES = 4;
  const TIMEOUT_MS = 20_000;
  let res!: Response;
  let lastErr = '';
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    let netErr = false;
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ac ? setTimeout(() => ac.abort(), TIMEOUT_MS) : undefined;
    const merged = opts.signal && ac ? mergeAbort(opts.signal, ac) : (opts.signal ?? ac?.signal);
    try {
      res = await fetch(url, { method, headers, body, signal: merged });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError' && opts.signal?.aborted) throw e;
      lastErr = e instanceof Error ? e.message : String(e);
      netErr = true;
    } finally {
      clearTimeout(timer);
    }
    if (!netErr && res.status !== 502 && res.status !== 503) break;
    if (attempt === MAX_RETRIES - 1) {
      if (netErr) {
        const online = typeof navigator !== 'undefined' ? navigator.onLine : '?';
        throw new ApiException(0, { code: 'NETWORK', message: `No se pudo conectar con el servidor (${url.origin}). Online: ${online}. ${lastErr}` }, true);
      }
      break;
    }
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }
  let json: unknown = null;
  const text = await res.text();
  if (text) { try { json = JSON.parse(text); } catch { json = null; } }
  if (!res.ok) {
    const err = (json && typeof json === 'object' && 'code' in (json as object) ? json : (json as { error?: ApiError } | null)?.error) as ApiError | undefined;
    const e: ApiError = err ?? { code: `HTTP_${res.status}`, message: `Error del servidor (${res.status}).` };
    if (res.status === 401 && path !== '/auth/login') {
      setToken(null);
      onUnauthorized?.();
      e.code = 'UNAUTHORIZED';
    }
    // Misma petición (y misma clave de idempotencia) después de confirmar la contraseña.
    if (e.code === 'REAUTH_REQUIRED' && onReauth && !opts.reauthed && (await onReauth())) return request<T>(method, path, { ...opts, reauthed: true });
    if (FRIENDLY[e.code] && (!e.message || res.status === 401 || res.status === 403)) e.message = FRIENDLY[e.code] as string;
    throw new ApiException(res.status, e, res.status >= 500);
  }
  return unwrap<T>(json);
}

export const get = <T>(path: string, query?: ReqOpts['query'], signal?: AbortSignal) => request<T>('GET', path, { query, signal });
export const post = <T>(path: string, body?: unknown, idempotencyKey?: string) => request<T>('POST', path, { body, idempotencyKey });
export const put = <T>(path: string, body?: unknown, idempotencyKey?: string) => request<T>('PUT', path, { body, idempotencyKey });
export const del = <T>(path: string, idempotencyKey?: string) => request<T>('DELETE', path, { idempotencyKey });

/** Dispara un GET /api/health para despertar Vercel + Neon antes de que el usuario haga login. */
export function warmup(): void { fetch(`${BASE}/api/health`, { method: 'GET' }).catch(() => {}); }

/** Normaliza respuestas de lista: array directo o { items | rows | data }. */
export function asList<T = Record<string, unknown>>(v: unknown): T[] {
  if (Array.isArray(v)) return v as T[];
  if (v && typeof v === 'object') {
    for (const k of ['items', 'rows', 'data', 'results']) {
      const x = (v as Record<string, unknown>)[k];
      if (Array.isArray(x)) return x as T[];
    }
  }
  return [];
}
