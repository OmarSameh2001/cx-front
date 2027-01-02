"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { ChartColumn, FileDown, FileX2, ListTree, Lock, Pencil, RefreshCw, Table2, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { LoadingLabel } from "@/components/loading/loading-label";
import { button } from "@/components/workflow/canvas/styles";
import {
  isLocked, type AnyWidget, type CalculatedMeasure, type Chart, type FilterRequest, type Mark, type QueryResult, type SourceField, type Widget,
} from "@/dto/visualisation/dashboard";
import { saveBlob } from "@/utils/file/save-blob";
import { csvName, csvOf } from "@/utils/visualisation/csv";
import { valueText } from "@/utils/visualisation/format";
import { plotOf, tableOf } from "@/utils/visualisation/plot";
import { notApplied } from "@/utils/visualisation/url-filters";
import { ChartView, useColumnNames } from "../chart/chart-view";
import { useNames, useWriting } from "../texts";
import { useQueryResult } from "../use-query-result";
import { RecordsDialog } from "./records-dialog";

const small =
  "inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:h-11 pointer-coarse:w-11";
const card = "flex h-full min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3 text-card-foreground";

export interface WidgetProps {
  widget: AnyWidget;
  filters: FilterRequest[];
  // of the dashboard's filters, those with a value: some may not be for this form
  active: string[];
  // the filters are known: nothing is asked before
  ready: boolean;
  // the form's fields couldn't be read: another try
  onRetryFields?: () => void;
  // of the form behind it; null: not known
  fields: SourceField[] | null;
  calculated?: CalculatedMeasure[];
  // moved when one of them changed
  version?: number;
  // the filters' names, for the ones that don't apply
  filterName: (dimension: string) => string;
  // while the dashboard is edited: the handle that moves it, and what is done with it
  editing: boolean;
  handle?: ReactNode;
  onEdit?: () => void;
  onRemove?: () => void;
  onUnitsOnly: () => void;
  // the answer, of a snapshot: nothing is asked. null: there is none
  given?: QueryResult | null;
  // a picture of it: without buttons
  still?: boolean;
}

/** One widget of a dashboard. Each has its own loading, empty and failed state. */
export function WidgetCard(props: WidgetProps) {
  const { widget } = props;
  const t = useTranslations("visualisation.widget");
  if (isLocked(widget)) {
    return (
      <section aria-label={t("locked")} className={`${card} items-center justify-center text-center`}>
        <Lock className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
        <p className="text-sm text-muted-foreground">{t("lockedBody")}</p>
      </section>
    );
  }
  return <ChartWidget {...props} widget={widget} />;
}

function ChartWidget({
  widget, filters, active, ready, onRetryFields, fields, calculated, version, filterName, editing, handle, onEdit, onRemove, onUnitsOnly, given, still,
}: WidgetProps & { widget: Widget }) {
  const t = useTranslations("visualisation.widget");
  const tc = useTranslations("common");
  const { chartName } = useNames();
  const titleId = useId();
  const [asTable, setAsTable] = useState(false);
  const { chart } = widget;
  const name = chartName(chart, fields, calculated);
  const writing = useWriting();
  // what somebody asks to see behind the chart: all of it, or one mark
  const [behind, setBehind] = useState<Mark | null>(null);
  const live = useQueryResult({
    query: ready && given === undefined ? chart.query : null, filters, places: chart.type === "map",
    version: chart.query.measures.some((m) => m.agg === "calculated") ? version : 0,
  });
  const { result, failure, stale, retry } = given === undefined ? live : { result: given, failure: null, stale: false, retry: live.retry };
  const { columnName } = useColumnNames(chart, result, fields);
  // an answer is drawn as the chart it was asked for, until the next one is there
  const [answered, setAnswered] = useState<Chart>(chart);
  if (ready && !stale && answered !== chart) setAnswered(chart);

  const unitsOnly = result?.scope === "units";
  useEffect(() => {
    if (unitsOnly) onUnitsOnly();
  }, [unitsOnly, onUnitsOnly]);

  const save = () => {
    if (!result) return;
    const plot = plotOf(chart, result);
    const rows = plot ? tableOf(chart, result, plot).rows : result.rows;
    saveBlob(
      csvOf([
        result.columns.map(columnName),
        // numbers as they are, to work on with; the rest as the page writes it
        ...rows.map((row) =>
          result.columns.map((c) => {
            const value = row[c.key];
            return c.kind === "measure" ? (typeof value === "number" ? value : null) : valueText(value, c, result.labels[c.key], writing);
          }),
        ),
      ]),
      csvName(name),
    );
  };

  const drawn = chart.type !== "table" && chart.type !== "kpi";
  // rows of tables and datasets aren't records with a page of their own
  const opens = ["form", "workflow", "workflow_tasks"].includes(chart.query.source.type) && !editing && given === undefined;
  const about = (mark: Mark) =>
    mark
      .map(({ field, value }) => {
        const column = result?.columns.find((c) => c.key === field);
        return column ? valueText(value, column, result?.labels[field], writing) : "";
      })
      .filter(Boolean)
      .join(" · ");
  const ignored = result && !stale ? notApplied(active, result.applied_filters) : [];
  const missing = failure?.kind === "missing" && !stale;

  return (
    <section aria-labelledby={titleId} aria-busy={stale || (!ready && !onRetryFields)} className={card}>
      <header className="flex min-h-8 items-start gap-1">
        {handle}
        <h2 id={titleId} className="min-w-0 flex-1 self-center text-sm font-medium text-foreground">
          <bdi className="line-clamp-2 break-words" title={name}>{name}</bdi>
        </h2>
        {!still && !stale && result && result.rows.length > 0 && !editing && (
          <button type="button" className={`${small} print:hidden`} onClick={save} aria-label={t("csv", { name })} title={t("csv", { name })}>
            <FileDown className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
        {!still && drawn && result && result.rows.length > 0 && (
          <button
            type="button"
            className={`${small} print:hidden`}
            onClick={() => setAsTable((on) => !on)}
            aria-label={asTable ? t("asChart", { name }) : t("asTable", { name })}
            title={asTable ? t("asChart", { name }) : t("asTable", { name })}
          >
            {asTable ? <ChartColumn className="h-4 w-4" aria-hidden="true" /> : <Table2 className="h-4 w-4" aria-hidden="true" />}
          </button>
        )}
        {!still && opens && result && result.rows.length > 0 && (
          <button
            type="button"
            className={`${small} print:hidden`}
            onClick={() => setBehind([])}
            aria-label={t("records", { name })}
            title={t("records", { name })}
          >
            <ListTree className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
        {editing && (
          <>
            {!missing && (
              <button type="button" className={small} onClick={onEdit} aria-label={t("edit", { name })} title={t("edit", { name })}>
                <Pencil className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className={`${small} hover:text-destructive`}
              onClick={onRemove}
              aria-label={t("remove", { name })}
              title={t("remove", { name })}
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </button>
          </>
        )}
      </header>
      <div className="min-h-0 flex-1">
        {!ready && onRetryFields ? (
          <div role="alert" className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <p className="text-sm text-destructive">{t("fieldsFailed")}</p>
            <button type="button" className={button} onClick={onRetryFields}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              {tc("retry")}
            </button>
          </div>
        ) : missing ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <FileX2 className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
            <p className="text-sm text-muted-foreground">{t("missing")}</p>
            {editing && <p className="text-sm font-medium text-destructive">{t("missingEditing")}</p>}
          </div>
        ) : failure?.kind === "failed" && !stale ? (
          <div role="alert" className="flex h-full flex-col items-center justify-center gap-2 overflow-y-auto text-center">
            <p className="text-sm text-destructive">{failure.message}</p>
            <button type="button" className={button} onClick={retry}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              {tc("retry")}
            </button>
          </div>
        ) : given === null ? (
          <p className="flex h-full items-center justify-center text-center text-sm text-muted-foreground">{t("notTaken")}</p>
        ) : ready && result ? (
          // what was there stays, dimmed, while the next answer is on its way
          <div className={`h-full transition-opacity ${stale ? "opacity-50" : ""}`}>
            <ChartView chart={stale ? answered : chart} result={result} fields={fields} name={name} asTable={asTable} onMark={opens && !still && !stale ? setBehind : undefined} />
          </div>
        ) : (
          <p className="flex h-full items-center justify-center text-sm text-muted-foreground">
            <LoadingLabel label={tc("loading")} />
          </p>
        )}
      </div>
      {ignored.length > 0 && (
        <p className="shrink-0 text-xs text-muted-foreground">
          {t("ignored", { names: ignored.map(filterName).join(t("comma")), count: ignored.length })}
        </p>
      )}
      {behind && (
        <RecordsDialog name={name} about={about(behind)} query={chart.query} filters={filters} mark={behind} onClose={() => setBehind(null)} />
      )}
    </section>
  );
}
