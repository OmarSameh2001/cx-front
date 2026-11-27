import { getRequestConfig } from "next-intl/server";
import { cookies, headers } from "next/headers";

import { DEFAULT_LOCALE, LOCALE_COOKIE, isLocale, negotiate } from "./locales";
import { loadMessages } from "./messages";

// The language of each request: the one chosen with the switch (a cookie),
// else the browser's, else English.
export default getRequestConfig(async () => {
  const chosen = (await cookies()).get(LOCALE_COOKIE)?.value;
  const locale = isLocale(chosen)
    ? chosen
    : negotiate((await headers()).get("accept-language")) ?? DEFAULT_LOCALE;
  return { locale, messages: await loadMessages(locale) };
});
