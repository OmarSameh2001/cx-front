"use client";

import { useState } from "react";
import { ChevronDown, Palette, RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";

import PictureInput from "@/components/form/media/picture-input";
import { HEX_COLOR, type FormTheme } from "@/dto/form/question-config";

interface Props {
  theme: FormTheme | null;
  onChange: (theme: FormTheme | null) => void;
}

export function ColorSetting({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string | null | undefined;
  onChange: (value: string | null) => void;
}) {
  const t = useTranslations("builder");
  const valid = !!value && HEX_COLOR.test(value);
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex items-center gap-2">
        <input
          type="color"
          value={valid ? value! : "#000000"}
          onChange={(e) => onChange(e.target.value)}
          aria-label={label}
          className="h-9 w-12 rounded-md border border-border bg-background cursor-pointer"
        />
        <span className="text-sm text-foreground font-mono" dir="ltr">
          {valid ? value : t("themeDefault")}
        </span>
        {valid && (
          <button
            type="button"
            onClick={() => onChange(null)}
            aria-label={t("themeReset", { label })}
            title={t("themeReset", { label })}
            className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/60"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

// How the form looks to respondents (T2.1.15): a cover picture, a background
// and the form's colours. Closed until opened, unless the form has a look.
export default function ThemeEditor({ theme, onChange }: Props) {
  const t = useTranslations("builder");
  const hasTheme = !!theme && Object.values(theme).some((v) => v != null);
  const [open, setOpen] = useState(hasTheme);

  const set = (patch: Partial<FormTheme>) => {
    const next = { ...(theme ?? {}), ...patch };
    onChange(Object.values(next).some((v) => v != null) ? next : null);
  };

  return (
    <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center gap-2 px-6 py-4 text-start rounded-lg hover:bg-muted/40"
      >
        <Palette className="h-4 w-4 text-muted-foreground" />
        <span className="flex-1 text-sm font-medium text-foreground">{t("appearance")}</span>
        <ChevronDown className={["h-4 w-4 text-muted-foreground transition-transform", open ? "rotate-180" : ""].join(" ")} />
      </button>
      {open && (
        <div className="px-6 pb-6 flex flex-col gap-5">
          <p className="text-xs text-muted-foreground">{t("appearanceHint")}</p>
          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{t("coverPicture")}</span>
            <PictureInput value={theme?.cover ?? null} onChange={(cover) => set({ cover })} label={t("coverPicture")} />
          </div>
          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{t("backgroundPicture")}</span>
            <PictureInput
              value={theme?.background_image ?? null}
              onChange={(background_image) => set({ background_image })}
              label={t("backgroundPicture")}
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <ColorSetting label={t("primaryColor")} value={theme?.primary_color} onChange={(primary_color) => set({ primary_color })} />
            <ColorSetting
              label={t("backgroundColor")}
              value={theme?.background_color}
              onChange={(background_color) => set({ background_color })}
            />
          </div>
        </div>
      )}
    </section>
  );
}
