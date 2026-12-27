import type { Bucket, FieldOption, ResultColumn, Value } from "@/dto/visualisation/dashboard";

// How the values of an answer are written. Dates are calendar days
// (YYYY-MM-DD, already in the organisation's time zone), so they are read and
// written as UTC days and no browser's zone moves them.

/** "__other__": what people typed under "Other", which the API never sends. */
export const OTHER = "__other__";

/** The words the browser adds, in the page's language. */
export interface Words {
  // no value: an unanswered question, or a response of no unit, branch or person
  noAnswer: string;
  none: string;
  other: string;
  yes: string;
  no: string;
  submitted: string;
  late: string;
  // an id whose name didn't come
  unknown: string;
  week: (day: string) => string;
  quarter: (quarter: number, year: number) => string;
}

export interface Writing {
  // of dates and numbers: formatLocale()
  locale: string;
  words: Words;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The day as a UTC time, or null when it isn't a real day. */
export function dayOf(text: unknown): Date | null {
  const m = typeof text === "string" ? DAY.exec(text) : null;
  if (!m) return null;
  const at = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return at.toISOString().slice(0, 10) === text ? at : null;
}

const write = (at: Date, locale: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(at);

/** A period by its first day. `short` is for an axis, where the year may be left out. */
export function periodText(day: string, bucket: Bucket | null, { locale, words }: Writing, short?: { year: boolean }): string {
  const at = dayOf(day);
  if (!at) return day;
  switch (bucket) {
    case "year":
      return write(at, locale, { year: "numeric" });
    case "quarter":
      return words.quarter(Math.floor(at.getUTCMonth() / 3) + 1, at.getUTCFullYear());
    case "month":
      return write(at, locale, { month: "short", year: "numeric" });
    default: {
      const text = write(at, locale, { day: "numeric", month: "short", ...(!short || short.year ? { year: "numeric" } : {}) });
      return bucket === "week" && !short ? words.week(text) : text;
    }
  }
}

const sameValue = (a: Value, b: Value) => a !== null && b !== null && String(a) === String(b);

export function optionOf(options: FieldOption[] | null, value: Value): FieldOption | undefined {
  return options?.find((o) => sameValue(o.value, value));
}

export function numberText(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
}

/** For an axis and a headline: 12.9K from ten thousand on. */
export function compactNumber(value: number, locale: string): string {
  if (Math.abs(value) < 10_000) return numberText(value, locale);
  return new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

/** A cell as text. `names`: the names of this column's ids. */
export function valueText(
  value: Value | undefined,
  column: Pick<ResultColumn, "key" | "kind" | "type" | "bucket" | "options">,
  names: Record<string, string> | undefined,
  writing: Writing,
  short?: { year: boolean },
): string {
  const { words, locale } = writing;
  if (value === null || value === undefined) {
    if (column.kind === "measure") return "–";
    return column.key.startsWith("answers.") ? words.noAnswer : words.none;
  }
  if (column.kind === "measure") return typeof value === "number" ? numberText(value, locale) : String(value);
  if (value === OTHER) return words.other;
  switch (column.type) {
    case "date":
      return periodText(String(value), column.bucket, writing, short);
    case "unit":
    case "branch":
    case "employee":
      return names?.[String(value)] ?? words.unknown;
    case "status":
      return value === "submitted" ? words.submitted : value === "late" ? words.late : String(value);
    case "boolean":
      return value === true || value === "true" ? words.yes : words.no;
    default: {
      const option = optionOf(column.options, value);
      if (option) return option.label;
      return typeof value === "number" ? numberText(value, locale) : String(value);
    }
  }
}
