const DAY = 86_400_000;
const toMs = (d: string): number => Date.parse(`${d}T00:00:00Z`);
export const isoDate = (d: Date): string => d.toISOString().slice(0, 10);
/** Fecha de negocio en Tegucigalpa (UTC-6). */
export const businessToday = (now: Date): string => isoDate(new Date(now.getTime() - 6 * 3_600_000));
export const daysBetween = (from: string, to: string): number => Math.round((toMs(to) - toMs(from)) / DAY);
export const addDays = (d: string, n: number): string => isoDate(new Date(toMs(d) + n * DAY));
export const monthOf = (d: string): string => d.slice(0, 7);
export const dayInPeriod = (period: string, day: number): string => {
  const [y, m] = period.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${period}-${String(Math.min(day, last)).padStart(2, '0')}`;
};
export const isPeriod = (p: string): boolean => /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
