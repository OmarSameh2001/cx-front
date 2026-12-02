"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { NextIntlClientProvider, useLocale, useMessages } from "next-intl";
import { directionOf, isLocale, type Direction, type Locale } from "@/i18n/locales";
import { loadMessages, type Messages } from "@/i18n/messages";
import { HttpMessages } from "@/components/http-messages";

interface FormLanguageValue {
  // the language the form is set to; null: the respondent's own
  fixed: Locale | null;
  // shows the page in the form's language ("auto" changes nothing)
  use: (language: string | null | undefined) => Promise<void>;
  // the respondent's own choice, for this visit; only when the form fixes one
  choose: (locale: Locale) => void;
}

const FormLanguageContext = createContext<FormLanguageValue>({
  fixed: null,
  use: async () => {},
  choose: () => {},
});

export function useFormLanguage(): FormLanguageValue {
  return useContext(FormLanguageContext);
}

/**
 * The direction of what the form's author wrote. A form set to a language
 * has that language's; any other is read from the text itself, so an Arabic
 * question runs right to left on an English page.
 */
export function useContentDirection(): Direction | "auto" {
  const { fixed } = useFormLanguage();
  return fixed ? directionOf(fixed) : "auto";
}

/**
 * A respondent page that a form's language setting can turn (T2.8.1): its
 * words, its direction, and the language the API answers in. Nothing is
 * saved: the rest of the app keeps the language the visitor chose.
 */
export function FormLanguageProvider({ children }: { children: ReactNode }) {
  const appLocale = useLocale();
  const appMessages = useMessages();
  const [fixed, setFixed] = useState<Locale | null>(null);
  const [shown, setShown] = useState<{ locale: Locale; messages: Messages } | null>(null);

  const show = useCallback(async (locale: Locale) => {
    try {
      const messages = await loadMessages(locale);
      // before the render, so whatever runs in it already reads this language
      document.documentElement.lang = locale;
      document.documentElement.dir = directionOf(locale);
      setShown({ locale, messages });
    } catch {
      // the words didn't load: the form still works in the app's language
    }
  }, []);

  const use = useCallback(
    async (language: string | null | undefined) => {
      if (!isLocale(language)) return;
      setFixed(language);
      await show(language);
    },
    [show]
  );
  const choose = useCallback((locale: Locale) => void show(locale), [show]);

  const locale = shown?.locale ?? appLocale;
  // leaving the page gives the app its own language back
  useEffect(() => {
    if (!shown) return;
    return () => {
      document.documentElement.lang = appLocale;
      document.documentElement.dir = directionOf(appLocale);
    };
  }, [shown, appLocale]);
  // a later choice runs the line above first, so this puts it back
  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = directionOf(locale);
  }, [locale, shown]);

  const value = useMemo(() => ({ fixed, use, choose }), [fixed, use, choose]);
  return (
    <FormLanguageContext.Provider value={value}>
      <NextIntlClientProvider locale={locale} messages={shown?.messages ?? appMessages}>
        <HttpMessages />
        <div
          className={`contents ${
            locale === "ar" ? "[font-family:var(--font-plex-arabic),Arial,Helvetica,sans-serif]" : ""
          }`}
        >
          {children}
        </div>
      </NextIntlClientProvider>
    </FormLanguageContext.Provider>
  );
}
