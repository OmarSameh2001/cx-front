"use client";

import { useTranslations } from "next-intl";

import type { FieldType, TypeDefaults } from "@/dto/form/form-field";

/** What a new question starts with, in the builder's language. */
export function useTypeDefaults(): (type?: FieldType) => TypeDefaults {
  const t = useTranslations("builder");
  return (type) => ({
    option: (n) => t("option", { number: n }),
    likertColumns: [
      t("likert.stronglyDisagree"), t("likert.disagree"), t("likert.neutral"), t("likert.agree"), t("likert.stronglyAgree"),
    ],
    row: (n) => (type === "likert" ? t("statement", { number: n }) : t("row", { number: n })),
    column: (n) => t("column", { number: n }),
  });
}
