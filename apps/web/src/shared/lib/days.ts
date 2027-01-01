/** The first day a list can be asked about. */
export const FIRST_DAY = '2000-01-01';
/** Typing a year passes through 0002 on its way, and every search is counted (SEC-C-71). */
export const isDay = (day: string): boolean => day >= FIRST_DAY && day < '2100';

const pad = (n: number): string => String(n).padStart(2, '0');
const dayHere = (d: Date): string =>
  `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** Today by this computer's clock. Only to fill in a form: the server uses the lab's day. */
export const todayHere = (): string => dayHere(new Date());
export function lastMonth(now = new Date()): { from: string; to: string } {
  const at = (month: number, day: number) =>
    dayHere(new Date(now.getFullYear(), now.getMonth() + month, day));
  return { from: at(-1, 1), to: at(0, 0) };
}
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

const shortDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
/** How long ago something happened, in a few words. */
export function timeAgo(at: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${String(minutes)} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${String(hours)} ${hours === 1 ? 'hour' : 'hours'} ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${String(days)} ${days === 1 ? 'day' : 'days'} ago`;
  return shortDay.format(Date.parse(at));
}
