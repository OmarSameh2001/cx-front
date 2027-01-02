"use client";

import { useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { LoadingLabel } from "@/components/loading/loading-label";
import { CalculatedMeasures } from "@/components/visualisation/editor/calculated-measures";
import { useQueryResult } from "@/components/visualisation/use-query-result";
import type { CalculatedMeasure, FormSource } from "@/dto/visualisation/dashboard";
import { formatLocale } from "@/i18n/dynamic";
import { DashboardService } from "@/services/visualisation/dashboards";
import type { FilterState } from "@/utils/results/filters";
import { toMetricFilters } from "@/utils/results/metric-filters";
import { numberText } from "@/utils/visualisation/format";

const service = new DashboardService();

/**
 * The form's own metrics (T4.8.3): its calculated measures, worked out over the
 * responses the page's filters leave. Any chart of the form can use them too.
 */
export function MetricsPanel({ formId, filters }: { formId: number; filters: FilterState }) {
  const t = useTranslations("results.metrics");
  const tc = useTranslations("common");
  const { isAdmin, permissions } = useAuth();
  const [source, setSource] = useState<FormSource | null>(null);
  const [failed, setFailed] = useState(false);
  // moved when a metric changed
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    service
      .source({ type: "form", form_id: formId })
      .then((read) => !cancelled && setSource(read))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [formId, version]);

  const measures = source?.measures ?? [];
  const canEdit = isAdmin || !!permissions["dashboards:update"];
  if (source && measures.length === 0 && !canEdit) return null;
  return (
    <section aria-label={t("title")} className="flex flex-col gap-3">
      <div>
        <h2 className="text-lg font-semibold text-foreground">{t("title")}</h2>
        <p className="text-xs text-muted-foreground">{t("hint")}</p>
      </div>
      {failed ? (
        <p role="alert" className="text-sm text-destructive">{t("failed")}</p>
      ) : !source ? (
        <p className="text-sm text-muted-foreground"><LoadingLabel label={tc("loading")} /></p>
      ) : (
        <>
          {measures.length > 0 && (
            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {measures.map((m) => <Metric key={m.id} measure={m} formId={formId} filters={filters} version={version} />)}
            </ul>
          )}
          {toMetricFilters(filters).left && <p className="text-xs text-muted-foreground">{t("statusLeft")}</p>}
          {canEdit && <CalculatedMeasures source={source} onChanged={() => setVersion((v) => v + 1)} />}
        </>
      )}
    </section>
  );
}

function Metric({ measure, formId, filters, version }: { measure: CalculatedMeasure; formId: number; filters: FilterState; version: number }) {
  const t = useTranslations("results.metrics");
  const tc = useTranslations("common");
  const locale = formatLocale(useLocale());
  const asked = useMemo(() => toMetricFilters(filters), [filters]);
  const { result, failure, stale } = useQueryResult({
    query: {
      schema: "query/1.0", source: { type: "form", form_id: formId }, dimensions: [], sort: [], limit: 1,
      measures: [{ name: "value", agg: "calculated", measure_id: measure.id }], filters: asked.rule,
    },
    filters: asked.filters, version,
  });
  const value = result?.rows[0]?.value;
  return (
    <li aria-busy={stale} className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-card p-4 text-card-foreground shadow-sm">
      <span className="truncate text-xs text-muted-foreground" title={measure.name}><bdi>{measure.name}</bdi></span>
      {stale ? (
        <span className="text-sm text-muted-foreground"><LoadingLabel label={tc("loading")} /></span>
      ) : failure ? (
        <span role="alert" className="text-sm text-destructive">{failure.kind === "failed" ? failure.message : t("failed")}</span>
      ) : (
        <bdi className="text-xl font-semibold text-foreground">{typeof value === "number" ? numberText(value, locale) : "—"}</bdi>
      )}
    </li>
  );
}
