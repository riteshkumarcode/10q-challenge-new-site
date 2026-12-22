// India-time calendar days for streaks and weekly goals (pure; no dependencies).
/** Calendar day (YYYY-MM-DD) of a timestamp in India time. */
export const STUDY_TZ = 'Asia/Kolkata';
const dayFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: STUDY_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
export function studyDay(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  const d = v instanceof Date ? v : new Date(v as any);
  return Number.isNaN(d.getTime()) ? null : dayFormatter.format(d);
}
/** YYYY-MM-DD plus n calendar days. */
export function shiftDay(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** Monday of the week containing the given YYYY-MM-DD. */
export function startOfStudyWeek(day: string): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return shiftDay(day, -((dow + 6) % 7));
}
