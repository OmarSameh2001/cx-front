"use client";

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";

import { button, field } from "@/components/workflow/canvas/styles";
import type { SourceForm } from "@/dto/visualisation/dashboard";
import { DashboardService } from "@/services/visualisation/dashboards";

const service = new DashboardService();

/** Which form's responses a chart is made of. */
export function FormSelect({
  value, onChange, name,
}: {
  value: number | null;
  onChange: (id: number) => void;
  // of the chosen form, for one that isn't offered any more: archived
  name: string | undefined;
}) {
  const t = useTranslations("visualisation.editor");
  const tc = useTranslations("common");
  const [times, setTimes] = useState(0);
  const [forms, setForms] = useState<SourceForm[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    service
      .sources()
      .then((items) => !cancelled && setForms(items))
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
        onChange={(e) => onChange(Number(e.target.value))}
        disabled={!forms}
        className={`${field} cursor-pointer`}
      >
        {value === null && <option value="">{forms ? t("chooseForm") : tc("loading")}</option>}
        {value !== null && !forms?.some((f) => f.form_id === value) && <option value={value}>{name ?? tc("loading")}</option>}
        {forms?.map((f) => (
          <option key={f.form_id} value={f.form_id}>
            {f.name}
          </option>
        ))}
      </select>
      {forms?.length === 0 && <span className="text-xs text-muted-foreground">{t("noForms")}</span>}
    </label>
  );
}
