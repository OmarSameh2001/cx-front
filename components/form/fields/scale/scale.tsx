"use client";

import type { FormField } from "@/dto/form/form-field";
import { SCALE_MAX } from "@/dto/form/question-config";
import { useTranslations } from "next-intl";
import { CheckSetting, PointsPreview, SelectSetting, SettingsGrid } from "../settings";

interface Props {
  field: FormField;
  onChange: (patch: Partial<FormField>) => void;
}

// A linear scale from 0 or 1 up to 3–10, with labels for both ends (kept in
// `options`, as before) and an optional "not applicable" answer.
export default function ScaleField({ field, onChange }: Props) {
  const t = useTranslations("builder");
  const labels = field.options ?? ["", ""];
  const [low = "", high = ""] = labels;
  const min = field.config?.min ?? 1;
  const max = field.config?.max ?? 5;
  const setConfig = (patch: Partial<NonNullable<FormField["config"]>>) =>
    onChange({ config: { ...(field.config ?? {}), ...patch } });

  const setLow = (value: string) => onChange({ options: [value, high] });
  const setHigh = (value: string) => onChange({ options: [low, value] });

  return (
    <div className="flex flex-col gap-4">
      <PointsPreview from={min} to={max} />
      {field.config?.allow_na && <span className="text-xs text-muted-foreground">{t("notApplicable")}</span>}

      <SettingsGrid>
        <SelectSetting
          label={t("scaleFrom")}
          value={min}
          options={[0, 1].map((n) => ({ value: n, label: String(n) }))}
          onChange={(v) => setConfig({ min: v })}
        />
        <SelectSetting
          label={t("scaleTo")}
          value={max}
          options={Array.from({ length: SCALE_MAX.max - SCALE_MAX.min + 1 }, (_, i) => SCALE_MAX.min + i).map((n) => ({
            value: n,
            label: String(n),
          }))}
          onChange={(v) => setConfig({ max: v })}
        />
        <div className="sm:mt-5">
          <CheckSetting label={t("allowNotApplicable")} checked={!!field.config?.allow_na} onChange={(v) => setConfig({ allow_na: v })} />
        </div>
      </SettingsGrid>

      <div className="flex flex-col gap-2 max-w-sm">
        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground w-5 text-end">{min}</span>
          <input
            type="text"
            value={low}
            onChange={(e) => setLow(e.target.value)}
            placeholder={t("scaleLabel")}
            aria-label={t("scaleLowLabel")}
            maxLength={255}
            className="min-w-0 flex-1 bg-transparent border-b border-border focus:border-primary outline-none py-1 text-sm text-foreground"
          />
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground w-5 text-end">{max}</span>
          <input
            type="text"
            value={high}
            onChange={(e) => setHigh(e.target.value)}
            placeholder={t("scaleLabel")}
            aria-label={t("scaleHighLabel")}
            maxLength={255}
            className="min-w-0 flex-1 bg-transparent border-b border-border focus:border-primary outline-none py-1 text-sm text-foreground"
          />
        </div>
      </div>
    </div>
  );
}
