"use client";

import { useState } from "react";
import { Plus, RefreshCw, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { button, field, iconButton } from "@/components/workflow/canvas/styles";
import type { Aggregate, Bucket, Chart, ChartType, FormSource, Measure } from "@/dto/visualisation/dashboard";
import {
  AGGREGATES, CHART_TYPES, LIMIT_MAX, TITLE_MAX, dimensionChoices, dimensionRange, measureChoices, measureRange, needsAmounts, newDimension, newMeasure,
  withAggregate, withQuery, withType,
} from "@/utils/visualisation/chart-document";
import { keyOf, sourceOf } from "@/utils/visualisation/source";
import type { FilterRow } from "@/utils/visualisation/filter-rows";
import { usePlaces } from "../dashboard/use-sources";
import { useNames } from "../texts";
import { CalculatedMeasures } from "./calculated-measures";
import { FilterRowsEditor } from "./filter-rows-editor";

const BUCKETS: Bucket[] = ["day", "week", "month", "quarter", "year"];
const select = `${field} cursor-pointer`;

/** The settings of a chart, whose form's fields are known. */
export function ChartControls({
  source, onMeasures, chart, onChange, rows, onRows,
}: {
  source: FormSource;
  // its calculated measures changed
  onMeasures: () => void;
  chart: Chart;
  onChange: (next: Chart) => void;
  rows: FilterRow[];
  onRows: (next: FilterRow[]) => void;
}) {
  const t = useTranslations("visualisation.editor");
  const tt = useTranslations("visualisation.chart.types");
  const tc = useTranslations("common");
  const { fieldName, measureName } = useNames();
  const { places, failed: placesFailed, retry: retryPlaces } = usePlaces([keyOf(sourceOf(source))], rows.flatMap((r) => (r.kind === "condition" ? [r.field] : [])));
  const { fields } = source;
  const { dimensions, measures, sort, limit } = chart.query;
  const [least, most] = dimensionRange(chart.type);
  const [fewest, highest] = measureRange(chart.type, dimensions.length);
  const amounts = needsAmounts(chart.type, dimensions.length);
  const [limitText, setLimitText] = useState(String(limit));
  // another type may have put it right
  const shownLimit = Number(limitText) === limit ? limitText : String(limit);

  const setDimension = (i: number, name: string) => {
    const next = name === "" ? dimensions.filter((_, j) => j !== i) : [...dimensions];
    if (name !== "") next[i] = newDimension(source, name);
    // split by a second dimension, a chart has room for one measure
    let kept = chart.type !== "table" && next.length > 1 ? measures.slice(0, 1) : measures;
    if (chart.type === "funnel") {
      // from a step per number to a step per value, and back
      const [few, many] = measureRange("funnel", next.length);
      kept = kept.slice(0, many).map((m) => (next.length > 0 && m.agg !== "count" && m.agg !== "sum" ? newMeasure([]) : m));
      while (kept.length < few) kept = [...kept, newMeasure(kept)];
    }
    onChange(withQuery(chart, { dimensions: next, measures: kept }));
  };
  const setBucket = (i: number, bucket: Bucket) =>
    onChange(withQuery(chart, { dimensions: dimensions.map((d, j) => (j === i ? { ...d, bucket } : d)) }));
  const setMeasure = (i: number, next: Measure) => onChange(withQuery(chart, { measures: measures.map((m, j) => (j === i ? next : m)) }));
  const setSort = (value: string) => {
    const at = value.indexOf(":");
    onChange(withQuery(chart, { sort: at < 0 ? [] : [{ by: value.slice(at + 1), direction: value.slice(0, at) as "asc" | "desc" }] }));
  };

  // those there are, and one more while there is something to choose for it
  const slots = Array.from({ length: Math.min(most, dimensions.length + 1) }, (_, i) => i).filter(
    (i) => i < dimensions.length || dimensionChoices(source, chart, i).length > 0,
  );
  const dimensionLabel = (i: number) => {
    if (chart.type === "table") return t("column", { number: i + 1 });
    if (chart.type === "heatmap") return t(i === 0 ? "acrossBy" : "downBy");
    const named: Partial<Record<ChartType, "npsOf" | "pointPer" | "placePer" | "stepPer">> = {
      nps: "npsOf", scatter: "pointPer", map: "placePer", funnel: "stepPer",
    };
    const key = named[chart.type];
    if (key) return t(key);
    if (i === 1) return t("splitBy");
    return chart.type === "line" ? t("overTime") : t("groupBy");
  };
  const sortable = [
    ...measures.map((m) => ({ by: m.name, name: measureName(m, fields, source.measures) })),
    ...dimensions.map((d) => ({ by: d.field, name: fieldName(d.field, fields) })),
  ];

  return (
    <>
      <fieldset>
        <legend className="mb-1 text-sm text-foreground">{t("type")}</legend>
        <div className="flex flex-wrap gap-2">
          {CHART_TYPES.map((type) => (
            <button
              key={type}
              type="button"
              aria-pressed={chart.type === type}
              onClick={() => chart.type !== type && onChange(withType(chart, type, source))}
              className={
                chart.type === type
                  ? "min-h-9 cursor-pointer rounded-md border border-primary bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 pointer-coarse:min-h-11"
                  : button
              }
            >
              {tt(type)}
            </button>
          ))}
        </div>
      </fieldset>

      <label className="flex flex-col gap-1 text-sm text-foreground">
        {t("chartTitle")}
        <input
          value={chart.title}
          maxLength={TITLE_MAX}
          onChange={(e) => onChange({ ...chart, title: e.target.value })}
          placeholder={t("chartTitlePlaceholder")}
          className={field}
        />
      </label>

      {/* an NPS counts the answers, and nothing else */}
      {chart.type !== "nps" && measures.map((measure, i) => {
        const choices = measureChoices(source, measure.agg);
        return (
          <fieldset key={measure.name}>
            <legend className="mb-1 text-sm text-foreground">{chart.type === "scatter" ? t(i === 0 ? "across" : "up") : measures.length > 1 ? t("measureNumber", { number: i + 1 }) : t("measure")}</legend>
            <div className="flex items-start gap-2">
              <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
                <select
                  value={measure.agg}
                  onChange={(e) => setMeasure(i, withAggregate(source, measure, e.target.value as Aggregate))}
                  aria-label={t("aggregate")}
                  className={select}
                >
                  {AGGREGATES.map((agg) => (
                    <option
                      key={agg}
                      value={agg}
                      disabled={(agg !== "count" && measureChoices(source, agg).length === 0) || (amounts && agg !== "count" && agg !== "sum")}
                    >
                      {t(`aggregates.${agg}`)}
                    </option>
                  ))}
                  <option value="calculated" disabled={amounts || !source.measures?.length}>{t("aggregates.calculated")}</option>
                </select>
                {measure.agg === "calculated" ? (
                  <select
                    value={measure.measure_id ?? ""}
                    onChange={(e) => setMeasure(i, { name: measure.name, agg: "calculated", measure_id: Number(e.target.value) })}
                    aria-label={t("measureOf")}
                    className={select}
                  >
                    {!source.measures?.some((m) => m.id === measure.measure_id) && (
                      <option value={measure.measure_id ?? ""}>{t("calculatedGone")}</option>
                    )}
                    {source.measures?.map((m) => (
                      <option key={m.id} value={m.id}>{m.name}</option>
                    ))}
                  </select>
                ) : (
                <select
                  value={measure.field ?? ""}
                  onChange={(e) => setMeasure(i, { name: measure.name, agg: measure.agg, field: e.target.value || null })}
                  aria-label={t("measureOf")}
                  className={select}
                >
                  {measure.agg === "count" && <option value="">{t("allResponses")}</option>}
                  {/* stored, and no longer there to be measured */}
                  {measure.field && !choices.some((f) => f.field === measure.field) && (
                    <option value={measure.field}>{fieldName(measure.field, fields)}</option>
                  )}
                  {choices.map((f) => (
                    <option key={f.field} value={f.field}>
                      {fieldName(f.field, fields)}
                    </option>
                  ))}
                </select>
                )}
              </div>
              {measures.length > fewest && (
                <button
                  type="button"
                  className={iconButton}
                  onClick={() => onChange(withQuery(chart, { measures: measures.filter((_, j) => j !== i) }))}
                  aria-label={t("removeMeasure", { number: i + 1 })}
                  title={t("removeMeasure", { number: i + 1 })}
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
          </fieldset>
        );
      })}
      {measures.length < highest && (
        <button
          type="button"
          className={`${button} self-start`}
          onClick={() => onChange(withQuery(chart, { measures: [...measures, newMeasure(measures)] }))}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t("addMeasure")}
        </button>
      )}
      {chart.type !== "nps" && <CalculatedMeasures source={source} onChanged={onMeasures} />}

      {slots.map((i) => {
        const dimension = dimensions[i];
        const choices = dimensionChoices(source, chart, i);
        const isDate = dimension !== undefined && fields.find((f) => f.field === dimension.field)?.type === "date";
        return (
          <div key={i} className="grid gap-2 sm:grid-cols-2">
            <label className={`flex min-w-0 flex-col gap-1 text-sm text-foreground ${isDate ? "" : "sm:col-span-2"}`}>
              {dimensionLabel(i)}
              <select value={dimension?.field ?? ""} onChange={(e) => setDimension(i, e.target.value)} className={select}>
                {(!dimension || dimensions.length > least) && <option value="">{t("nothing")}</option>}
                {dimension && !choices.some((f) => f.field === dimension.field) && (
                  <option value={dimension.field}>{fieldName(dimension.field, fields)}</option>
                )}
                {choices.map((f) => (
                  <option key={f.field} value={f.field}>
                    {fieldName(f.field, fields)}
                  </option>
                ))}
              </select>
            </label>
            {isDate && (
              <label className="flex min-w-0 flex-col gap-1 text-sm text-foreground">
                {t("bucket")}
                <select value={dimension.bucket ?? "day"} onChange={(e) => setBucket(i, e.target.value as Bucket)} className={select}>
                  {BUCKETS.map((b) => (
                    <option key={b} value={b}>
                      {t(`buckets.${b}`)}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        );
      })}

      {chart.type !== "kpi" && chart.type !== "nps" && (
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="flex min-w-0 flex-col gap-1 text-sm text-foreground">
            {t("sort")}
            <select
              value={sort.length > 1 ? "kept" : sort[0] ? `${sort[0].direction}:${sort[0].by}` : ""}
              onChange={(e) => setSort(e.target.value)}
              className={select}
            >
              <option value="">{t("sortDefault")}</option>
              {/* by several: it stays until another is chosen */}
              {sort.length > 1 && <option value="kept">{t("sortKept")}</option>}
              {sortable.flatMap(({ by, name }) =>
                (["desc", "asc"] as const).map((direction) => (
                  <option key={`${direction}:${by}`} value={`${direction}:${by}`}>
                    {t(`sortBy.${direction}`, { name })}
                  </option>
                )),
              )}
            </select>
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-sm text-foreground">
            {t("limit")}
            <input
              type="number"
              min={1}
              max={LIMIT_MAX}
              step={1}
              value={shownLimit}
              onChange={(e) => {
                setLimitText(e.target.value);
                // 0 while it is empty: said as a problem, never sent
                onChange(withQuery(chart, { limit: Number(e.target.value) }));
              }}
              className={field}
            />
          </label>
        </div>
      )}

      {placesFailed && (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <p className="text-sm text-destructive">{t("choicesFailed")}</p>
          <button type="button" className={button} onClick={retryPlaces}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            {tc("retry")}
          </button>
        </div>
      )}
      <FilterRowsEditor rows={rows} onChange={onRows} fields={fields} places={places} />
    </>
  );
}
