import { formatLocale } from "@/i18n/dynamic";

// Hijri (Umm al-Qura) dates come from the browser's own calendar data, so no
// library is needed (T2.11.7).
const HIJRI_CALENDAR = "islamic-umalqura";

/** Whether dates in this language carry their Hijri date too. */
export function showsHijri(locale: string): boolean {
  return locale === "ar";
}

/** The Hijri date of an instant, e.g. "13 جمادى الآخرة 1448 هـ". */
export function hijriDate(at: Date, locale: string, timeZone?: string): string {
  const base = formatLocale(locale);
  return new Intl.DateTimeFormat(`${base}${base.includes("-u-") ? "-" : "-u-"}ca-${HIJRI_CALENDAR}`, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone,
  }).format(at);
}

/**
 * A date as the app writes it: the Gregorian one the reader's language
 * gives, and in Arabic the Hijri one next to it in brackets.
 */
export function formatDateTime(
  value: string | number | Date,
  locale: string,
  options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" },
): string {
  const at = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(at.getTime())) return typeof value === "string" ? value : "";
  const gregorian = new Intl.DateTimeFormat(formatLocale(locale), options).format(at);
  return showsHijri(locale) ? `${gregorian} (${hijriDate(at, locale, options.timeZone)})` : gregorian;
}
