"use client";

import { Plus, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { button, field as fieldClass } from "@/components/workflow/canvas/styles";
import type { FilterOption } from "@/dto/results/results";
import type { GlobalFilter, SourceField } from "@/dto/visualisation/dashboard";
import {
  DATE_FILTER, MAX_FILTERS, NO_VALUE, canFilterBy, isActive, rangeProblem, type FilterState, type FilterValue,
} from "@/utils/visualisation/url-filters";
import { newId } from "@/utils/visualisation/chart-document";
import { useNames } from "../texts";
import { MultiPick, type PickOption } from "./multi-pick";

/**
 * The filters over a dashboard (T3.8.10): each has the values this address
 * carries, and applies to every chart that has its field. While the dashboard
 * is edited, which filters there are changes here too.
 */
export function DashboardFilters({
  filters, state, onState, fields, complete, places, editing, onFilters,
}: {
  filters: GlobalFilter[];
  state: FilterState;
  onState: (next: FilterState) => void;
  // of the forms behind the charts, by name
  fields: Record<string, SourceField>;
  // every form's fields are in it
  complete: boolean;
  places: Record<"unit" | "branch" | "employee", FilterOption[]>;
  editing: boolean;
  onFilters: (next: GlobalFilter[]) => void;
}) {
  const t = useTranslations("visualisation.filters");
  const tv = useTranslations("visualisation.values");
  const { fieldName } = useNames();
  const all = Object.values(fields);

  const set = (dimension: string, value: FilterValue) => {
    const next = { ...state };
    if (isActive(value)) next[dimension] = value;
    else delete next[dimension];
    onState(next);
  };
  const optionsOf = (dimension: string): PickOption[] => {
    if (dimension === "unit" || dimension === "branch" || dimension === "employee") {
      return places[dimension].map((o) => ({ value: String(o.id), label: o.name }));
    }
    if (dimension === "status") return [{ value: "submitted", label: tv("submitted") }, { value: "late", label: tv("late") }];
    const field = Object.hasOwn(fields, dimension) ? fields[dimension] : undefined;
    if (field?.type === "boolean") return [{ value: "true", label: tv("yes") }, { value: "false", label: tv("no") }];
    return (field?.options ?? []).map((o) => ({ value: String(o.value), label: o.value === "__other__" ? tv("other") : o.label }));
  };

  // two filters of one field would be one in the address
  const shown = filters.filter((f, i) => filters.findIndex((o) => o.dimension === f.dimension) === i);
  const free = all.filter((f) => canFilterBy(f) && !filters.some((o) => o.dimension === f.field));
  const problem = rangeProblem(state);
  const active = shown.some((f) => isActive(state[f.dimension]));
  if (shown.length === 0 && !editing) return null;

  return (
    <section aria-label={t("title")} className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3 print:hidden">
      <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {shown.map((filter) => {
          const name = filter.label || fieldName(filter.dimension, all, complete);
          const value = state[filter.dimension] ?? NO_VALUE;
          return (
            <div key={filter.id} className={`flex min-w-0 flex-col gap-1 ${filter.dimension === DATE_FILTER ? "sm:col-span-2" : ""}`}>
              <span className="flex min-h-6 items-center justify-between gap-2 text-xs text-muted-foreground">
                <bdi className="min-w-0 truncate" title={name}>{name}</bdi>
                {editing && (
                  <button
                    type="button"
                    onClick={() => {
                      set(filter.dimension, NO_VALUE);
                      onFilters(filters.filter((f) => f.dimension !== filter.dimension));
                    }}
                    aria-label={t("remove", { name })}
                    title={t("remove", { name })}
                    className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-accent hover:text-destructive"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </span>
              {filter.dimension === DATE_FILTER ? (
                <div className="flex min-w-0 items-center gap-2">
                  {(["from", "to"] as const).map((end) => (
                    <input
                      key={end}
                      type="date"
                      min="1900-01-01"
                      max="2999-12-31"
                      value={value[end]}
                      onChange={(e) => set(filter.dimension, { ...value, [end]: e.target.value })}
                      aria-label={`${name}: ${t(end)}`}
                      title={t(end)}
                      className={fieldClass}
                    />
                  ))}
                </div>
              ) : (
                <MultiPick
                  label={name}
                  anyLabel={t("any")}
                  options={optionsOf(filter.dimension)}
                  value={value.values}
                  onChange={(values) => set(filter.dimension, { ...NO_VALUE, values })}
                />
              )}
            </div>
          );
        })}
        {editing && filters.length < MAX_FILTERS && free.length > 0 && (
          <label className="flex min-w-0 flex-col gap-1">
            <span className="flex min-h-6 items-center gap-1 text-xs text-muted-foreground">
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              {t("add")}
            </span>
            <select
              value=""
              onChange={(e) => {
                if (e.target.value) onFilters([...filters, { id: newId("f"), dimension: e.target.value }]);
              }}
              className={`${fieldClass} cursor-pointer`}
            >
              <option value="">{t("choose")}</option>
              {free.map((f) => (
                <option key={f.field} value={f.field}>
                  {fieldName(f.field, all)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {(active || problem) && (
        <div className="flex flex-wrap items-center gap-3">
          {problem && <p role="alert" className="text-xs text-destructive">{t(`dates.${problem}`)}</p>}
          {active && (
            <button type="button" onClick={() => onState({})} className={button}>
              {t("clear")}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
