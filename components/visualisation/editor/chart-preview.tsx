"use client";

import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";

import { LoadingLabel } from "@/components/loading/loading-label";
import { button } from "@/components/workflow/canvas/styles";
import type { CalculatedMeasure, Chart, FilterRequest, SourceField } from "@/dto/visualisation/dashboard";
import { ChartView } from "../chart/chart-view";
import { useNames } from "../texts";
import { useQueryResult } from "../use-query-result";

// the dashboard's filters aren't part of a chart
const NO_FILTERS: FilterRequest[] = [];

/** The chart as it is being made, a moment after the last change. */
export function ChartPreview({
  chart, fields, calculated, version, problem,
}: {
  chart: Chart | null;
  fields: SourceField[] | null;
  calculated?: CalculatedMeasure[];
  // moved when one of them changed
  version: number;
  // why there is nothing to draw
  problem: string | null;
}) {
  const t = useTranslations("visualisation.editor");
  const tc = useTranslations("common");
  const tw = useTranslations("visualisation.widget");
  const { chartName } = useNames();
  // not in the queue of the page's charts: somebody waits for this one
  const { result, failure, stale, retry } = useQueryResult({ query: chart?.query ?? null, filters: NO_FILTERS, delay: 400, queued: false, places: chart?.type === "map", version });
  // an answer is drawn as the chart it was asked for
  const [answered, setAnswered] = useState<Chart | null>(null);
  if (chart && !stale && answered !== chart) setAnswered(chart);
  const drawn = stale || !chart ? answered : chart;
  const name = drawn ? chartName(drawn, fields, calculated) : "";

  return (
    <section aria-label={t("preview")} aria-busy={stale} className="flex min-w-0 flex-col gap-2 lg:sticky lg:top-0 lg:self-start">
      <h3 className="text-sm text-foreground">{t("preview")}</h3>
      <div className="flex h-80 flex-col gap-2 rounded-lg border border-border bg-card p-3">
        {problem ? (
          <p className="m-auto text-center text-sm text-muted-foreground">{problem}</p>
        ) : !chart ? (
          <p className="m-auto text-center text-sm text-muted-foreground">{t("previewEmpty")}</p>
        ) : failure && !stale ? (
          <div role="alert" className="m-auto flex flex-col items-center gap-2 text-center">
            <p className="text-sm text-destructive">{failure.kind === "missing" ? tw("missing") : failure.message}</p>
            <button type="button" className={button} onClick={retry}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              {tc("retry")}
            </button>
          </div>
        ) : result && drawn ? (
          <>
            <p className="shrink-0 text-sm font-medium text-foreground">
              <bdi className="line-clamp-2 break-words">{name}</bdi>
            </p>
            <div className={`min-h-0 flex-1 transition-opacity ${stale ? "opacity-50" : ""}`}>
              <ChartView chart={drawn} result={result} fields={fields} name={name} />
            </div>
          </>
        ) : (
          <p className="m-auto text-sm text-muted-foreground">
            <LoadingLabel label={tc("loading")} />
          </p>
        )}
      </div>
    </section>
  );
}
