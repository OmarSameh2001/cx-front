"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { ChartColumn, Plus, RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";

import { button, primaryButton } from "@/components/workflow/canvas/styles";
import { isLocked, type AnyWidget, type Chart, type DashboardDefinition, type QueryResult, type Widget } from "@/dto/visualisation/dashboard";
import { newId, sizeFor } from "@/utils/visualisation/chart-document";
import { placeFor } from "@/utils/visualisation/layout";
import { keyOf } from "@/utils/visualisation/source";
import {
  activeOf, sourcesOf, mergeFields, needsFields, rangeProblem, readFilters, toRequest, writeFilters, type FilterState,
} from "@/utils/visualisation/url-filters";
import { useNames } from "../texts";
import { DashboardFilters } from "./dashboard-filters";
import { DashboardGrid } from "./dashboard-grid";
import { usePlaces, useSources } from "./use-sources";
import { WidgetCard } from "./widget-card";

const ChartEditor = dynamic(() => import("../editor/chart-editor"), { ssr: false });

/**
 * A dashboard's filters and charts: a saved one, or a ready-made one. `edit`
 * is given while it may be changed.
 */
export function DashboardBody({
  definition, edit, onPending, empty, given, period, still,
}: {
  definition: DashboardDefinition;
  edit?: (change: (d: DashboardDefinition) => DashboardDefinition) => void;
  // whether the chart editor holds changes that aren't in the dashboard yet
  onPending?: (pending: boolean) => void;
  // shown when there are no charts and none can be added here
  empty?: React.ReactNode;
  // of a snapshot: the answers by widget, and whether they cover some days only
  given?: Record<string, QueryResult | null>;
  period?: boolean;
  // a picture of it: without buttons
  still?: boolean;
}) {
  const t = useTranslations("visualisation.dashboard");
  const tw = useTranslations("visualisation.widget");
  const tc = useTranslations("common");
  const { chartName, fieldName } = useNames();
  const params = useSearchParams();
  const { widgets, filters } = definition;

  const sourceKeys = useMemo(() => sourcesOf(widgets), [widgets]);
  const { sources, failed, retry, again } = useSources(sourceKeys);
  const fields = useMemo(() => mergeFields(sourceKeys.map((id) => sources[id]).filter((s) => !!s)), [sourceKeys, sources]);
  const allFields = useMemo(() => Object.values(fields), [fields]);
  const complete = sourceKeys.every((id) => sources[id]);

  // ── the filters' values: in the address, so a link shows the same ─────────
  const dimensions = useMemo(() => [...new Set(filters.map((f) => f.dimension))], [filters]);
  const { places, failed: placesFailed, retry: retryPlaces } = usePlaces(sourceKeys, dimensions);
  const [state, setState] = useState<FilterState>(() => readFilters(params, dimensions));
  const [applied, setApplied] = useState(state);
  const change = (next: FilterState) => {
    setState(next);
    // in place: Back leaves the page instead of going through every choice
    window.history.replaceState(null, "", `${window.location.pathname}${writeFilters(window.location.search, dimensions, next)}`);
  };
  useEffect(() => {
    // the charts follow once the choosing pauses, and never a range that ends before it starts
    if (rangeProblem(state)) return;
    const timer = setTimeout(() => setApplied(state), 350);
    return () => clearTimeout(timer);
  }, [state]);
  const active = given ? (period ? ["submitted_at"] : []) : activeOf(applied, dimensions);
  // an address's "3" may be the option 3 or the text "3": a chart waits for its own form to tell
  const byQuestion = active.some(needsFields);

  const [unitsOnly, setUnitsOnly] = useState(false);
  const onUnitsOnly = useCallback(() => setUnitsOnly(true), []);

  // ── editing ───────────────────────────────────────────────────────────────
  // the widget being edited; "new" for one that isn't there yet
  const [open, setOpen] = useState<string | null>(null);
  const edited = widgets.find((w): w is Widget => w.id === open && !isLocked(w));
  const setWidgets = (next: (now: AnyWidget[]) => AnyWidget[]) => edit?.((d) => ({ ...d, widgets: next(d.widgets) }));
  const done = (chart: Chart) => {
    setWidgets((now) =>
      open === "new"
        ? [...now, { id: newId("w"), chart, ...placeFor(now, sizeFor(chart.type)) }]
        : now.map((w) => (w.id === open && !isLocked(w) ? { ...w, chart } : w)),
    );
    setOpen(null);
  };
  // by source: how often its calculated measures changed while the page is open
  const [versions, setVersions] = useState<Record<string, number>>({});
  const onMeasures = useCallback((key: string) => {
    again(key);
    setVersions((v) => ({ ...v, [key]: (v[key] ?? 0) + 1 }));
  }, [again]);
  const nameOf = (w: AnyWidget) => (isLocked(w) ? tw("locked") : chartName(w.chart, sources[keyOf(w.chart.query.source)]?.fields, sources[keyOf(w.chart.query.source)]?.measures));
  const filterName = (dimension: string) => filters.find((f) => f.dimension === dimension)?.label || fieldName(dimension, allFields, complete);

  return (
    <div className="flex flex-col gap-4">
      {unitsOnly && <p className="text-xs text-muted-foreground">{t("unitsOnly")}</p>}
      {!given && <DashboardFilters
        filters={filters}
        state={state}
        onState={change}
        fields={fields}
        complete={complete}
        places={places}
        editing={!!edit}
        onFilters={(next) => edit?.((d) => ({ ...d, filters: next }))}
      />}
      {(failed.length > 0 || placesFailed) && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card p-3 text-sm">
          <p className="min-w-0 flex-1 text-destructive">{t("fieldsFailed")}</p>
          <button
            type="button"
            className={button}
            onClick={() => {
              retry();
              retryPlaces();
            }}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            {tc("retry")}
          </button>
        </div>
      )}
      {edit && widgets.length < 50 && (
        <button type="button" className={`${primaryButton} self-start`} onClick={() => setOpen("new")}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t("addChart")}
        </button>
      )}
      {widgets.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border bg-card p-10 text-center text-sm text-muted-foreground">
          <ChartColumn className="h-8 w-8" aria-hidden="true" />
          {edit ? <p>{t("emptyEditing")}</p> : empty}
        </div>
      ) : (
        <DashboardGrid widgets={widgets} editing={!!edit} onChange={(next) => setWidgets(() => next)} nameOf={nameOf}>
          {(widget, handle) => {
            const sourceKey = isLocked(widget) ? null : keyOf(widget.chart.query.source);
            const source = sourceKey === null ? null : sources[sourceKey];
            return (
              <WidgetCard
                widget={widget}
                filters={toRequest(applied, dimensions, source?.fields ?? [])}
                active={active}
                ready={source !== undefined || !byQuestion || !!given}
                onRetryFields={sourceKey !== null && failed.includes(sourceKey) ? retry : undefined}
                fields={source?.fields ?? null}
                calculated={source?.measures}
                version={sourceKey === null ? 0 : versions[sourceKey]}
                filterName={filterName}
                editing={!!edit}
                handle={handle}
                onEdit={() => setOpen(widget.id)}
                onRemove={() => setWidgets((now) => now.filter((w) => w.id !== widget.id))}
                onUnitsOnly={onUnitsOnly}
                given={given && (given[widget.id] ?? null)}
                still={still}
              />
            );
          }}
        </DashboardGrid>
      )}
      {edit && open !== null && (open === "new" || edited) && (
        <ChartEditor chart={edited?.chart ?? null} onDone={done} onClose={() => setOpen(null)} onPending={onPending} onMeasures={onMeasures} />
      )}
    </div>
  );
}
