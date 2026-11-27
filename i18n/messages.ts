import type { Locale } from "./locales";
import type en from "@/messages/en";

export type Messages = typeof en;

// One loader per language; only the language in use is loaded. A language
// added to LOCALES without a loader here fails the type check.
const LOADERS: Record<Locale, () => Promise<{ default: Messages }>> = {
  en: () => import("@/messages/en"),
  ar: () => import("@/messages/ar"),
};

export async function loadMessages(locale: Locale): Promise<Messages> {
  return (await LOADERS[locale]()).default;
}
