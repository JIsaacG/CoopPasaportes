/** Minúsculas y sin tildes: «lopez» encuentra «López», «nino» encuentra «Niño». */
export const fold = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Cada palabra de lo escrito tiene que aparecer en alguno de los campos (en cualquier orden). Vacío = todo coincide. */
export function matchesText(q: string, ...fields: (string | number | null | undefined)[]): boolean {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = fold(fields.filter((f) => f !== null && f !== undefined).join(' '));
  return words.every((w) => hay.includes(w));
}

/** ¿La fecha (YYYY-MM-DD, o con hora) cae entre desde y hasta? Los extremos vacíos no limitan. */
export function inDateRange(date: string, from: string, to: string): boolean {
  const d = date.slice(0, 10);
  return (!from || d >= from) && (!to || d <= to);
}
