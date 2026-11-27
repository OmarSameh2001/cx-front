"use client";
import { useTranslations } from "next-intl";
import { useMemo } from "react";

import type { BranchLabels } from "./branching";

// The branching helpers' words in the page's language.
export function useBranchLabels(): BranchLabels {
  const t = useTranslations("builder");
  const tc = useTranslations("common");
  return useMemo(
    () => ({
      section: (number: number, title: string) =>
        title ? t("sectionLabelTitled", { number, title }) : t("sectionLabel", { number }),
      end: t("endForm"),
      yes: tc("yes"),
      no: tc("no"),
    }),
    [t, tc]
  );
}
