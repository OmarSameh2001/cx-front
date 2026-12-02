"use client";

import { Calendar } from "lucide-react";
import { useTranslations } from "next-intl";

export default function DateField() {
  const t = useTranslations("builder");
  return (
    <div className="flex items-center gap-2 border-b border-dashed border-border w-fit max-w-full pb-1">
      <Calendar className="h-4 w-4 text-muted-foreground" />
      <span className="text-sm text-muted-foreground italic">
        {t("datePlaceholder")}
      </span>
    </div>
  );
}
