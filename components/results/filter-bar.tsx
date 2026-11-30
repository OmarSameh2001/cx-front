"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import type { FilterOptions } from "@/dto/results/results";
import { ResultsService } from "@/services/results/results";
import { NO_FILTERS, activeCount, rangeProblem, type FilterState } from "@/utils/results/filters";

const resultsService = new ResultsService();
const NO_OPTIONS: FilterOptions = { units: [], branches: [], employees: [] };
const STATUSES = ["in_progress", "submitted", "late", "expired"] as const;

const inputClass =
  "w-full px-3 py-1.5 text-sm rounded border border-border bg-card text-foreground focus:outline-none focus:ring-1 focus:ring-primary";

// The filters of a form's results and submissions pages (T2.7.4): unit,
// branch, employee, date, status and score. Units, branches and employees
// are the ones the form's responses are about.
export default function FilterBar({
  formId,
  value,
  onChange,
  children,
}: {
  formId: number;
  value: FilterState;
  onChange: (next: FilterState) => void;
  // more filters of the page's own, first
  children?: ReactNode;
}) {
  const t = useTranslations("results.filters");
  const ts = useTranslations("submissions");
  const [options, setOptions] = useState<FilterOptions>(NO_OPTIONS);

  useEffect(() => {
    let cancelled = false;
    resultsService
      .filterOptions(formId)
      .then((o) => !cancelled && setOptions(o))
      // the rest of the bar still works
      .catch(() => !cancelled && setOptions(NO_OPTIONS));
    return () => {
      cancelled = true;
    };
  }, [formId]);

  const set = (patch: Partial<FilterState>) => onChange({ ...value, ...patch });
  const problem = rangeProblem(value);

  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {children}
        {options.units.length > 0 && (
          <Select label={t("unit")} any={t("anyUnit")} value={value.unit} onChange={(unit) => set({ unit })} options={options.units} />
        )}
        {options.branches.length > 0 && (
          <Select label={t("branch")} any={t("anyBranch")} value={value.branch} onChange={(branch) => set({ branch })} options={options.branches} />
        )}
        {options.employees.length > 0 && (
          <Select label={t("employee")} any={t("anyEmployee")} value={value.employee} onChange={(employee) => set({ employee })} options={options.employees} />
        )}
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{t("status")}</span>
          <select aria-label={t("status")} value={value.status} onChange={(e) => set({ status: e.target.value })} className={inputClass}>
            <option value="">{ts("allStatuses")}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {ts(`status.${s}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{t("from")}</span>
          <input type="date" value={value.from} onChange={(e) => set({ from: e.target.value })} className={inputClass} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{t("to")}</span>
          <input type="date" value={value.to} onChange={(e) => set({ to: e.target.value })} className={inputClass} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{t("minScore")}</span>
          <input type="number" min={0} max={100} value={value.minScore} onChange={(e) => set({ minScore: e.target.value })} className={inputClass} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{t("maxScore")}</span>
          <input type="number" min={0} max={100} value={value.maxScore} onChange={(e) => set({ maxScore: e.target.value })} className={inputClass} />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3 min-h-6">
        {problem && <p className="text-xs text-destructive">{t(`problem.${problem}`)}</p>}
        {activeCount(value) > 0 && (
          <button
            type="button"
            onClick={() => onChange(NO_FILTERS)}
            className="text-xs px-2 py-1 rounded border border-border text-foreground hover:bg-accent"
          >
            {t("clear")}
          </button>
        )}
      </div>
    </div>
  );
}

function Select({
  label,
  any,
  value,
  onChange,
  options,
}: {
  label: string;
  any: string;
  value: string;
  onChange: (id: string) => void;
  options: { id: number; name: string }[];
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={inputClass}>
        <option value="">{any}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </label>
  );
}
