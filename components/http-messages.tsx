"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";

import { setHttpMessages } from "@/services/http-messages";

// Gives the API services their own errors in the page's language.
export function HttpMessages() {
  const t = useTranslations("common");
  useEffect(() => {
    setHttpMessages({ network: t("networkError"), server: t("unknownError") });
  }, [t]);
  return null;
}
