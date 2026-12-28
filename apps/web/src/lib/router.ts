import { useEffect, useState } from 'react';

export interface Route { segments: string[]; query: URLSearchParams; raw: string }
function parse(): Route {
  const h = window.location.hash.replace(/^#/, '') || '/';
  const [p = '/', q = ''] = h.split('?');
  return { segments: p.split('/').filter(Boolean).map(decodeURIComponent), query: new URLSearchParams(q), raw: h };
}
export function useRoute(): Route {
  const [r, setR] = useState<Route>(parse);
  useEffect(() => {
    const on = () => setR(parse());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return r;
}
export function navigate(path: string): void {
  window.location.hash = path;
}
export const href = (path: string): string => `#${path}`;
