import { HttpError } from "@/services/http";

// An upload error in the page's language: errors made in the browser carry
// their values (HttpError.params); the API's arrive already translated.
// `t` is useTranslations("files").
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function uploadErrorMessage(e: unknown, t: any, fallback: string): string {
  if (e instanceof HttpError && e.params && e.code) {
    return t.has(`errors.${e.code}`) ? t(`errors.${e.code}`, e.params) : e.message;
  }
  return e instanceof Error ? e.message : fallback;
}
