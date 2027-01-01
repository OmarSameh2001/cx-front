"use client";

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";

import { button, field } from "@/components/workflow/canvas/styles";
import type { OtherSource } from "@/dto/visualisation/dashboard";
import { DashboardService } from "@/services/visualisation/dashboards";
import { keyOf } from "@/utils/visualisation/source";

const service = new DashboardService();

const GROUPS = ["form", "workflow", "workflow_tasks", "table", "dataset"] as const;

/** What a chart is made of: a form's responses, or another source (E4.6). */
export function SourceSelect({
  value, onChange, name,
}: {
  // "form:1" (utils/visualisation/source.ts)
  value: string | null;
  onChange: (key: string) => void;
  // of the chosen source, for one that isn't offered any more: archived
  name: string | undefined;
}) {
  const t = useTranslations("visualisation.editor");
  const tc = useTranslations("common");
  const [times, setTimes] = useState(0);
  const [found, setFound] = useState<OtherSource[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    service
      .allSources()
      .then(({ items, others }) => {
        if (cancelled) return;
        setFound([...items.map((f) => ({ source: { type: "form", form_id: f.form_id } as const, name: f.name })), ...(others ?? [])]);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [times]);

  if (failed) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p role="alert" className="text-sm text-destructive">
          {t("formsFailed")}
        </p>
        <button
          type="button"
          className={button}
          onClick={() => {
            setFailed(false);
            setTimes((n) => n + 1);
          }}
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          {tc("retry")}
        </button>
      </div>
    );
  }
  return (
    <label className="flex flex-col gap-1 text-sm text-foreground">
      {t("form")}
      <select
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value)}
        disabled={!found}
        className={`${field} cursor-pointer`}
      >
        {value === null && <option value="">{found ? t("chooseForm") : tc("loading")}</option>}
        {value !== null && !found?.some((f) => keyOf(f.source) === value) && <option value={value}>{name ?? tc("loading")}</option>}
        {GROUPS.map((type) => {
          const own = found?.filter((f) => f.source.type === type) ?? [];
          return own.length === 0 ? null : (
            <optgroup key={type} label={t(`sources.${type}`)}>
              {own.map((f) => (
                <option key={keyOf(f.source)} value={keyOf(f.source)}>
                  {f.name}
                </option>
              ))}
            </optgroup>
          );
        })}
      </select>
      {found?.length === 0 && <span className="text-xs text-muted-foreground">{t("noForms")}</span>}
    </label>
  );
}
