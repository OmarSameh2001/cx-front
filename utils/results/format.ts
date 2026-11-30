// Numbers as the results pages show them: Latin digits, at most one decimal.
export function formatNumber(value: number, decimals = 1): string {
  const factor = 10 ** decimals;
  return String(Math.round(value * factor) / factor);
}

export function percentOf(part: number, whole: number): number {
  return whole > 0 ? Math.round((1000 * part) / whole) / 10 : 0;
}

/** Which message says a duration, and its values (results.duration.<key>). */
export function durationParts(
  seconds: number
): { key: "seconds"; values: { s: number } } | { key: "minutes"; values: { m: number; s: number } } | { key: "hours"; values: { h: number; m: number } } {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return { key: "seconds", values: { s: total } };
  if (total < 3600) return { key: "minutes", values: { m: Math.floor(total / 60), s: total % 60 } };
  return { key: "hours", values: { h: Math.floor(total / 3600), m: Math.floor((total % 3600) / 60) } };
}
