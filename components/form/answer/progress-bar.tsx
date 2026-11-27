"use client";

import { useTranslations } from "next-intl";

// How far through the form the respondent is (T2.2.10). `value` is 0 to 1.
export default function ProgressBar({ value }: { value: number }) {
  const t = useTranslations("publicForm");
  const percent = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <div className="flex items-center gap-3" aria-live="polite">
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-label={t("progress")}
        className="h-2 flex-1 rounded-full bg-muted overflow-hidden"
      >
        <div className="h-full bg-primary transition-[width] duration-300" style={{ width: `${percent}%` }} />
      </div>
      <span className="text-xs text-muted-foreground tabular-nums">{t("progressPercent", { percent })}</span>
    </div>
  );
}
