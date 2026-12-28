import { DomainError } from './errors.js';

export type YMD = { y: number; m: number; d: number };

export const lastDayOfMonth = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();

export function parseDate(s: string): YMD {
  const mt = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!mt) throw new DomainError('INVALID_DATE', `Fecha inválida: ${s}`);
  const [y, m, d] = [Number(mt[1]), Number(mt[2]), Number(mt[3])];
  if (m < 1 || m > 12 || d < 1 || d > lastDayOfMonth(y, m)) throw new DomainError('INVALID_DATE', `Fecha inválida: ${s}`);
  return { y, m, d };
}

export const toIso = (y: number, m: number, d: number): string =>
  `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/** Días entre dos fechas de negocio (b - a). */
export function daysBetween(a: string, b: string): number {
  const pa = parseDate(a);
  const pb = parseDate(b);
  return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86400000);
}

/** Suma meses conservando el día ancla; con `endOfMonth` siempre cae en el último día del mes. */
export function addMonthsKeepAnchor(date: string, months: number, anchorDay: number, endOfMonth: boolean): string {
  const { y, m } = parseDate(date);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (((total % 12) + 12) % 12) + 1;
  const last = lastDayOfMonth(ny, nm);
  return toIso(ny, nm, endOfMonth ? last : Math.min(anchorDay, last));
}
