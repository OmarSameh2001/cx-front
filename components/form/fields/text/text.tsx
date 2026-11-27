"use client";
import { useTranslations } from "next-intl";

export default function TextField() {
  const t = useTranslations("builder");
  return (
    <div className="border-b border-dashed border-border w-full max-w-md">
      <span className="text-sm text-muted-foreground italic">
        {t("shortAnswerText")}
      </span>
    </div>
  );
}
