// A chart's answer as a CSV file (T4.9.1): its table, as it is on the page.

/**
 * One cell. A spreadsheet would run a text that starts like a formula, so an
 * apostrophe goes before it, as in a form's own export. Numbers are left alone.
 */
export function csvCell(value: string | number | null): string {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  const safe = /^[\s]*[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** With the mark that tells Excel it is UTF-8, which Arabic needs. */
export function csvOf(rows: (string | number | null)[][]): Blob {
  return new Blob([`\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`], { type: "text/csv;charset=utf-8" });
}

/** A file's name from a chart's: what no system allows in one is left out. */
export function csvName(name: string): string {
  return `${name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "chart"}.csv`;
}
