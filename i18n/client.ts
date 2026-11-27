"use client";
import { DEFAULT_LOCALE, LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE, directionOf, isLocale, type Locale } from "./locales";

// The language in use in this browser: the one the page was rendered in.
export function currentLocale(): Locale {
  if (typeof document === "undefined") return DEFAULT_LOCALE;
  const lang = document.documentElement.lang;
  return isLocale(lang) ? lang : DEFAULT_LOCALE;
}

// Remembers `locale` for the next pages and turns the page around at once;
// router.refresh() then re-renders it in the new language.
export function applyLocale(locale: Locale): void {
  const secure = window.location.protocol === "https:" ? "; secure" : "";
  document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=${LOCALE_COOKIE_MAX_AGE}; samesite=lax${secure}`;
  document.documentElement.lang = locale;
  document.documentElement.dir = directionOf(locale);
}

// After signing in: switch to the language saved on the account, if it
// differs. Returns true when the page must be refreshed to show it.
export function adoptAccountLocale(saved: string | null | undefined): boolean {
  if (!isLocale(saved) || saved === currentLocale()) return false;
  applyLocale(saved);
  return true;
}
