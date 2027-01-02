"use client";

import { useTranslations } from "next-intl";

import type { Mark, QueryResult } from "@/dto/visualisation/dashboard";
import { numberText, valueText } from "@/utils/visualisation/format";
import type { FunnelStep, Plot, PlotNote } from "@/utils/visualisation/plot";
import { useWriting } from "../texts";
import { ChartNotes } from "./chart-notes";

/** The steps of a way, one under the other, each with its part of the first (T4.7.2). */
export function FunnelView({
  steps, notes, plot, labels, name, measureName, onMark,
}: {
  steps: FunnelStep[];
  notes: PlotNote[];
  plot: Plot;
  labels: QueryResult["labels"];
  name: string;
  measureName: (key: string) => string;
  onMark?: (mark: Mark) => void;
}) {
  const t = useTranslations("visualisation.chart");
  const writing = useWriting();
  const { category } = plot;
  const most = Math.max(...steps.map((s) => s.amount), 0);
  const first = steps[0]?.amount ?? 0;
  const percent = new Intl.NumberFormat(writing.locale, { style: "percent", maximumFractionDigits: 0 });
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <ol aria-label={name} tabIndex={0} className="flex min-h-0 flex-1 flex-col justify-evenly gap-1.5 overflow-y-auto">
        {steps.map((step, i) => {
          const text = step.value === undefined || !category ? measureName(step.measure.key) : valueText(step.value, category, labels[category.key], writing);
          const body = (
            <>
              <span className="flex min-w-0 justify-between gap-2 text-xs">
                <bdi className="min-w-0 truncate text-foreground" title={text}>{text}</bdi>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  <span className="font-medium text-foreground">{numberText(step.amount, writing.locale)}</span>
                  {first > 0 && ` · ${percent.format(step.amount / first)}`}
                </span>
              </span>
              <span aria-hidden="true" className="mt-0.5 flex h-4 justify-center">
                <span className="h-full rounded-sm" style={{ width: `${most > 0 ? Math.max(0.5, (Math.max(0, step.amount) / most) * 100) : 0}%`, backgroundColor: "hsl(var(--chart-1))" }} />
              </span>
            </>
          );
          const value = step.value;
          return (
            <li key={i}>
              {onMark && category && value !== undefined ? (
                <button
                  type="button"
                  onClick={() => onMark([{ field: category.key, value }])}
                  title={t("records", { name: text })}
                  className="block w-full cursor-pointer rounded-md px-1 py-0.5 text-start hover:bg-accent"
                >
                  {body}
                </button>
              ) : (
                <div className="px-1 py-0.5">{body}</div>
              )}
            </li>
          );
        })}
      </ol>
      <ChartNotes notes={notes} />
    </div>
  );
}
