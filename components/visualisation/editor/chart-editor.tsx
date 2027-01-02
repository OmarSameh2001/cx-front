"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { LoadingLabel } from "@/components/loading/loading-label";
import { button, iconButton, primaryButton } from "@/components/workflow/canvas/styles";
import { useDialog } from "@/components/workflow/list/use-dialog";
import type { Chart, FormSource } from "@/dto/visualisation/dashboard";
import { chartProblem, newChart } from "@/utils/visualisation/chart-document";
import { isComplete, rowsToRule, ruleToRows, type FilterRow } from "@/utils/visualisation/filter-rows";
import { keyOf } from "@/utils/visualisation/source";
import { useSources } from "../dashboard/use-sources";
import { useQuestion } from "../use-question";
import { ChartControls } from "./chart-controls";
import { ChartPreview } from "./chart-preview";
import { SourceSelect } from "./source-select";
import { SavedQueries } from "./saved-queries";

/** What is being edited, once the fields of its form are known. */
interface Draft {
  // the form and the start it belongs to
  key: string;
  chart: Chart;
  rows: FilterRow[];
  // until a row is touched, the stored rule itself is kept
  rowsChanged: boolean;
}

function draftOf(key: string, chart: Chart, source: FormSource): Draft {
  return { key, chart, rows: ruleToRows(chart.query.filters, source.fields), rowsChanged: false };
}

/** Makes a chart, or changes one, with a live preview (T3.8.8). */
export default function ChartEditor({
  chart: initial, onDone, onClose, onPending, onMeasures,
}: {
  // null: a new one
  chart: Chart | null;
  onDone: (chart: Chart) => void;
  onClose: () => void;
  // whether there is something here to lose
  onPending?: (pending: boolean) => void;
  // the calculated measures of this source changed, for every chart
  onMeasures?: (sourceKey: string) => void;
}) {
  const t = useTranslations("visualisation.editor");
  const tw = useTranslations("visualisation.widget");
  const ask = useQuestion();
  const tc = useTranslations("common");
  const [sourceKey, setSourceKey] = useState<string | null>(initial ? keyOf(initial.query.source) : null);
  // what to go on from when the form's fields arrive: the chart opened, a saved one, or null for a new one
  const [start, setStart] = useState<{ times: number; chart: Chart | null }>({ times: 0, chart: initial });
  const [changed, setChanged] = useState(false);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    onPending?.(changed);
    return () => onPending?.(false);
  }, [changed, onPending]);
  const { sources, failed, retry, again } = useSources(sourceKey === null ? [] : [sourceKey]);
  // undefined: not known, or no form yet; null: there is no such form for this person
  const source = sourceKey === null ? undefined : sources[sourceKey];

  const key = `${sourceKey}|${start.times}`;
  const [kept, setDraft] = useState<Draft | null>(null);
  let draft = kept?.key === key ? kept : null;
  if (!draft && source) {
    draft = draftOf(key, start.chart ?? newChart(source), source);
    setDraft(draft);
  }

  const close = () => {
    if (!changed) return onClose();
    ask({
      title: t("discardTitle"),
      message: t("discardBody"),
      confirmText: t("discard"),
      cancelText: t("keep"),
      onConfirm: onClose,
    });
  };
  const box = useRef<HTMLDivElement>(null);
  useDialog(box, close);

  const begin = (id: string, chart: Chart | null) => {
    setSourceKey(id);
    setStart((s) => ({ times: s.times + 1, chart }));
    setChanged(true);
  };

  const chart = draft?.chart ?? null;
  const problem = source && chart ? chartProblem(chart, source) : null;
  const complete =
    !!source &&
    !!draft &&
    draft.rows.every((row) => isComplete(row, row.kind === "condition" ? source.fields.find((f) => f.field === row.field) : undefined));
  // the chart as it would be saved; null while something is missing
  const whole = useMemo<Chart | null>(() => {
    if (!draft || problem || !complete) return null;
    const { chart: now, rows, rowsChanged } = draft;
    return {
      ...now,
      title: now.title.trim(),
      query: { ...now.query, filters: rowsChanged ? rowsToRule(rows) : (now.query.filters ?? null) },
    };
  }, [draft, problem, complete]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-2 sm:p-4">
      <div
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="chart-editor-title"
        className="flex max-h-full w-full max-w-6xl flex-col rounded-lg border border-border bg-card text-card-foreground shadow-lg"
      >
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-3">
          <h2 id="chart-editor-title" className="text-lg font-semibold text-foreground">
            {initial ? t("titleEdit") : t("titleNew")}
          </h2>
          <button type="button" className={iconButton} onClick={close} aria-label={tc("close")} title={tc("close")}>
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto p-4 lg:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-4">
            <SourceSelect value={sourceKey} onChange={(id) => begin(id, null)} name={source?.name} />
            {failed.length > 0 && (
              <div role="alert" className="flex flex-wrap items-center gap-2">
                <p className="text-sm text-destructive">{t("sourceFailed")}</p>
                <button type="button" className={button} onClick={retry}>
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  {tc("retry")}
                </button>
              </div>
            )}
            {sourceKey !== null && source === undefined && failed.length === 0 && (
              <p className="text-sm text-muted-foreground">
                <LoadingLabel label={tc("loading")} />
              </p>
            )}
            {source === null && (
              <p role="alert" className="text-sm text-destructive">
                {tw("missing")}
              </p>
            )}
            <SavedQueries sourceKey={sourceKey} chart={whole} onUse={(saved) => begin(keyOf(saved.query.source), saved)} />
            {source && draft && (
              <ChartControls
                // what it holds of its own belongs to this draft
                key={key}
                source={source}
                onMeasures={() => {
                  if (sourceKey === null) return;
                  again(sourceKey);
                  setVersion((n) => n + 1);
                  onMeasures?.(sourceKey);
                }}
                chart={draft.chart}
                onChange={(next) => {
                  setDraft({ ...draft, chart: next });
                  setChanged(true);
                }}
                rows={draft.rows}
                onRows={(rows) => {
                  setDraft({ ...draft, rows, rowsChanged: true });
                  setChanged(true);
                }}
              />
            )}
          </div>
          <ChartPreview
            chart={whole}
            fields={source?.fields ?? null}
            calculated={source?.measures}
            version={version}
            problem={!draft ? null : problem ? t(`problems.${problem}`) : complete ? null : t("problems.filters")}
          />
        </div>

        <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border px-4 py-3">
          <button type="button" className={button} onClick={close}>
            {tc("cancel")}
          </button>
          <button type="button" className={primaryButton} disabled={!whole} onClick={() => whole && onDone(whole)}>
            {initial ? t("apply") : t("add")}
          </button>
        </footer>
      </div>
    </div>
  );
}
