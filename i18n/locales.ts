// The languages the app speaks.
//
// To add one: add it to LOCALES, create messages/<code>/ with the same files
// and keys as messages/en/ plus its index.ts, and add it to LOADERS in
// i18n/messages.ts. The type check and `npm run i18n:check` fail until
// every key is translated.
export const LOCALES = [
  { code: "en", name: "English", dir: "ltr" },
  { code: "ar", name: "العربية", dir: "rtl" },
] as const;

export type Locale = (typeof LOCALES)[number]["code"];
export type Direction = "ltr" | "rtl";

export const DEFAULT_LOCALE: Locale = "en";

// Where the chosen language is kept (no /ar or /en in URLs). Readable by the
// browser on purpose: the switch sets it, and requests send it to the API.
export const LOCALE_COOKIE = "NEXT_LOCALE";
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && LOCALES.some((l) => l.code === value);
}

export function directionOf(locale: string): Direction {
  return LOCALES.find((l) => l.code === locale)?.dir ?? "ltr";
}

// "ar-EG,ar;q=0.9,en;q=0.8" -> "ar": the first language we speak, by quality.
export function negotiate(header: string | null | undefined): Locale | undefined {
  if (!header) return undefined;
  const ranked = header
    .split(",")
    .slice(0, 20)
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params.find((p) => p.trim().startsWith("q="));
      const quality = q ? Number(q.trim().slice(2)) : 1;
      return { code: tag.trim().split("-")[0].toLowerCase(), quality: Number.isFinite(quality) ? quality : 0, index };
    })
    .filter((r) => r.quality > 0 && isLocale(r.code))
    .sort((a, b) => b.quality - a.quality || a.index - b.index);
  return ranked[0]?.code as Locale | undefined;
}
