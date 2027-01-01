// A table as a CSV file (RFC 4180, UTF-8). Every export of rows goes through here (security/70).

/** A spreadsheet would run a cell that starts with one of these. */
const RUNS = /^[=+\-@\t\r\n]/;

/** As text, whatever it starts with. */
export const cell = (value: string | number | null): string => {
  const text = value === null ? '' : String(value);
  return `"${(RUNS.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
};

/** With the mark that tells Excel it is UTF-8. */
export const csvOf = (
  heading: readonly string[],
  rows: readonly (readonly (string | number | null)[])[],
): string => `\uFEFF${[heading, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
