"use client";

import { Star } from "lucide-react";
import { useTranslations } from "next-intl";

import type { FormField } from "@/dto/form/form-field";
import { RATING_LEVELS, pointRange } from "@/dto/form/question-config";
import { PointsPreview, SelectSetting, SettingsGrid, TextSetting } from "../settings";

interface Props {
  field: FormField;
  onChange: (patch: Partial<FormField>) => void;
}

const LEVELS = Array.from({ length: RATING_LEVELS.max - RATING_LEVELS.min + 1 }, (_, i) => RATING_LEVELS.min + i);

// Star rating: 3–10 stars.
export function RatingField({ field, onChange }: Props) {
  const t = useTranslations("builder");
  const levels = field.config?.levels ?? 5;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-1 flex-wrap" aria-hidden="true">
        {Array.from({ length: levels }, (_, i) => (
          <Star key={i} className="h-6 w-6 text-muted-foreground" />
        ))}
      </div>
      <SettingsGrid>
        <SelectSetting
          label={t("ratingLevels")}
          value={levels}
          options={LEVELS.map((n) => ({ value: n, label: String(n) }))}
          onChange={(v) => onChange({ config: { ...(field.config ?? {}), levels: v } })}
        />
      </SettingsGrid>
    </div>
  );
}

// Net Promoter Score: 0–10, with labels for both ends. 9–10 are promoters,
// 7–8 passives and 0–6 detractors.
export function NpsField({ field, onChange }: Props) {
  const t = useTranslations("builder");
  const [from, to] = pointRange("nps", field.config);
  const setConfig = (patch: Partial<NonNullable<FormField["config"]>>) =>
    onChange({ config: { ...(field.config ?? {}), ...patch } });
  return (
    <div className="flex flex-col gap-4">
      <PointsPreview from={from} to={to} />
      <p className="text-xs text-muted-foreground">{t("npsHint")}</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <TextSetting label={t("npsLowLabel")} value={field.config?.low_label} maxLength={120} placeholder={t("npsLowPlaceholder")} onChange={(v) => setConfig({ low_label: v })} />
        <TextSetting label={t("npsHighLabel")} value={field.config?.high_label} maxLength={120} placeholder={t("npsHighPlaceholder")} onChange={(v) => setConfig({ high_label: v })} />
      </div>
    </div>
  );
}
