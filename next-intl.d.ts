// Typed translation keys: t("forms.missingKey") fails the type check.
import type { Locale } from "./i18n/locales";
import type { Messages } from "./i18n/messages";

declare module "next-intl" {
  interface AppConfig {
    Locale: Locale;
    Messages: Messages;
  }
}
