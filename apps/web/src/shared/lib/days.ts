/** The first day a list can be asked about. */
export const FIRST_DAY = '2000-01-01';
/** Typing a year passes through 0002 on its way, and every search is counted (SEC-C-71). */
export const isDay = (day: string): boolean => day >= FIRST_DAY && day < '2100';
