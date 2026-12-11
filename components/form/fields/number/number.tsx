"use client";

import { useTranslations } from "next-intl";

import type { FormField } from "@/dto/form/form-field";
import { CURRENCIES, MAX_LONG_TEXT_LENGTH, type Currency } from "@/dto/form/question-config";
import { CheckSetting, NumberSetting, SelectSetting, SettingsGrid, TextSetting } from "../settings";

interface Props {
  field: FormField;
  onChange: (patch: Partial<FormField>) => void;
}

type Config = NonNullable<FormField["config"]>;

function useConfig(field: FormField, onChange: Props["onChange"]) {
  return (patch: Partial<Config>) => onChange({ config: { ...(field.config ?? {}), ...patch } });
}

function AnswerLine({ text }: { text: string }) {
  return (
    <div className="border-b border-dashed border-border w-full max-w-xs">
      <span className="text-sm text-muted-foreground italic">{text}</span>
    </div>
  );
}

// A number, optionally between limits, whole only, with a unit (km, items…).
export function NumberField({ field, onChange }: Props) {
  const t = useTranslations("builder");
  const set = useConfig(field, onChange);
  const c = field.config ?? {};
  return (
    <div className="flex flex-col gap-4">
      <AnswerLine text={c.unit ? `${t("numberAnswerText")} (${c.unit})` : t("numberAnswerText")} />
      <SettingsGrid>
        <NumberSetting label={t("minimum")} value={c.min} placeholder={t("noLimit")} onChange={(v) => set({ min: v })} />
        <NumberSetting label={t("maximum")} value={c.max} placeholder={t("noLimit")} onChange={(v) => set({ max: v })} />
        <TextSetting label={t("unit")} value={c.unit} maxLength={16} placeholder={t("unitPlaceholder")} onChange={(v) => set({ unit: v })} />
      </SettingsGrid>
      <CheckSetting label={t("wholeNumbersOnly")} checked={!!c.integer_only} onChange={(v) => set({ integer_only: v })} />
    </div>
  );
}

// An amount in one currency, never negative, to two decimal places.
export function CurrencyField({ field, onChange }: Props) {
  const t = useTranslations("builder");
  const set = useConfig(field, onChange);
  const c = field.config ?? {};
  const currency: Currency = c.currency ?? "USD";
  return (
    <div className="flex flex-col gap-4">
      <AnswerLine text={`${t("amountAnswerText")} (${t(`currency.${currency}`)})`} />
      <SettingsGrid>
        <SelectSetting
          label={t("currencyLabel")}
          value={currency}
          options={CURRENCIES.map((code) => ({ value: code, label: t(`currency.${code}`) }))}
          onChange={(v) => set({ currency: v })}
        />
        <SelectSetting
          label={t("decimalsLabel")}
          value={c.decimals == null ? "auto" : String(c.decimals)}
          options={[
            { value: "auto", label: t("decimalsDefault") },
            ...[0, 1, 2, 3].map((n) => ({ value: String(n), label: String(n) })),
          ]}
          onChange={(v) => set({ decimals: v === "auto" ? null : Number(v) })}
        />
        <NumberSetting label={t("minimum")} value={c.min} min={0} placeholder="0" onChange={(v) => set({ min: v })} />
        <NumberSetting label={t("maximum")} value={c.max} min={0} placeholder={t("noLimit")} onChange={(v) => set({ max: v })} />
      </SettingsGrid>
    </div>
  );
}

// A slider from min to max in steps, with labels for both ends.
export function SliderField({ field, onChange }: Props) {
  const t = useTranslations("builder");
  const set = useConfig(field, onChange);
  const c = field.config ?? {};
  const min = c.min ?? 0;
  const max = c.max ?? 100;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1 max-w-md">
        <input type="range" min={min} max={max} step={c.step ?? 1} disabled aria-hidden="true" className="w-full accent-primary" />
        <div className="flex justify-between text-xs text-muted-foreground">
          <span>{c.low_label || min}</span>
          <span>{c.high_label || max}</span>
        </div>
      </div>
      <SettingsGrid>
        <NumberSetting label={t("minimum")} value={c.min ?? 0} onChange={(v) => set({ min: v ?? 0 })} />
        <NumberSetting label={t("maximum")} value={c.max ?? 100} onChange={(v) => set({ max: v ?? 100 })} />
        <NumberSetting label={t("step")} value={c.step ?? 1} min={0} onChange={(v) => set({ step: v && v > 0 ? v : 1 })} />
      </SettingsGrid>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <TextSetting label={t("lowLabel")} value={c.low_label} maxLength={120} onChange={(v) => set({ low_label: v })} />
        <TextSetting label={t("highLabel")} value={c.high_label} maxLength={120} onChange={(v) => set({ high_label: v })} />
      </div>
    </div>
  );
}

// A paragraph answer, with an optional length limit.
export function LongTextField({ field, onChange }: Props) {
  const t = useTranslations("builder");
  const set = useConfig(field, onChange);
  return (
    <div className="flex flex-col gap-4">
      <div className="border border-dashed border-border rounded-md w-full max-w-md h-20 p-2">
        <span className="text-sm text-muted-foreground italic">{t("longAnswerText")}</span>
      </div>
      <SettingsGrid>
        <NumberSetting
          label={t("maxLength")}
          value={field.config?.max_length}
          min={1}
          max={MAX_LONG_TEXT_LENGTH}
          step={1}
          placeholder={String(MAX_LONG_TEXT_LENGTH)}
          onChange={(v) => set({ max_length: v == null ? null : Math.round(v) })}
        />
      </SettingsGrid>
    </div>
  );
}

// Time of day, 24-hour.
export function TimeField() {
  const t = useTranslations("builder");
  return <AnswerLine text={t("timeAnswerText")} />;
}
