"use client";

import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, Plus, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { button, field, iconButton, primaryButton } from "@/components/workflow/canvas/styles";
import { useDialog } from "@/components/workflow/list/use-dialog";
import type { CalculatedMeasure, FormSource, MeasureInput } from "@/dto/visualisation/dashboard";
import { DashboardService } from "@/services/visualisation/dashboards";
import { showErrorToast, showSuccessToast } from "@/utils/toaster/toaster";
import { AGGREGATES, measureChoices, withAggregate } from "@/utils/visualisation/chart-document";
import { isComplete, rowsToRule, ruleToRows, type FilterRow } from "@/utils/visualisation/filter-rows";
import { formulaText, parseFormula } from "@/utils/visualisation/formula";
import { keyOf, sourceOf } from "@/utils/visualisation/source";
import { usePlaces } from "../dashboard/use-sources";
import { useNames } from "../texts";
import { FilterRowsEditor } from "./filter-rows-editor";

const service = new DashboardService();
const MOST_INPUTS = 10;
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

interface Input {
  name: string;
  agg: MeasureInput["agg"];
  field: string | null;
  rows: FilterRow[];
}

/** Makes a calculated measure or changes one: a few numbers, each with a letter, and a formula of them. */
export function MeasureDialog({
  source, measure, onDone, onClose,
}: {
  source: FormSource;
  measure: CalculatedMeasure | null;
  onDone: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("visualisation.calculated");
  const te = useTranslations("visualisation.editor");
  const tc = useTranslations("common");
  const { fieldName } = useNames();
  const { fields } = source;
  const titleId = useId();
  const [name, setName] = useState(measure?.name ?? "");
  const [inputs, setInputs] = useState<Input[]>(
    () =>
      measure?.definition.inputs.map((i) => ({ name: i.name, agg: i.agg, field: i.field ?? null, rows: ruleToRows(i.filters, fields) })) ??
      [{ name: "A", agg: "count", field: null, rows: [] }, { name: "B", agg: "count", field: null, rows: [] }],
  );
  const stored = measure ? formulaText(measure.definition.formula) : "A / B * 100";
  const [formula, setFormula] = useState(stored ?? "");
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLFormElement>(null);
  useDialog(box, onClose, !busy);
  const { places } = usePlaces([keyOf(sourceOf(source))], inputs.flatMap((i) => i.rows.flatMap((r) => (r.kind === "condition" ? [r.field] : []))));

  const names = inputs.map((i) => i.name);
  const parsed = parseFormula(formula, names);
  // one made elsewhere, in words this box doesn't have, stays until it is written again
  const kept = stored === null && formula.trim() === "" ? (measure?.definition.formula ?? null) : null;
  const complete = inputs.every((input) =>
    input.rows.every((row) => isComplete(row, row.kind === "condition" ? fields.find((f) => f.field === row.field) : undefined)),
  );
  const change = (i: number, next: Partial<Input>) => setInputs(inputs.map((input, j) => (j === i ? { ...input, ...next } : input)));
  const problem = kept !== null || "rule" in parsed ? null : parsed.problem === "unknown" ? t("unknown", { name: parsed.name }) : t(parsed.problem);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    // a dialog in a dialog: the chart's own form isn't sent
    e.stopPropagation();
    if (busy) return;
    if (!name.trim()) return showErrorToast(t("nameRequired"));
    if (!complete) return showErrorToast(te("problems.filters"));
    if (problem) return showErrorToast(problem);
    setBusy(true);
    try {
      const definition = {
        schema: "measure/1.0" as const,
        source: sourceOf(source),
        inputs: inputs.map(({ rows, ...input }) => ({ ...input, filters: rowsToRule(rows) })),
        formula: kept ?? ("rule" in parsed ? parsed.rule : null),
      };
      if (measure) await service.updateMeasure(measure.id, name.trim(), definition, measure.etag);
      else await service.createMeasure(name.trim(), definition);
      showSuccessToast(t("saved"));
      onDone();
    } catch (err) {
      showErrorToast(err instanceof Error ? err.message : tc("unknownError"));
      setBusy(false);
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-background/70 p-4">
      <form
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onSubmit={(e) => void send(e)}
        className="flex max-h-full w-full max-w-2xl flex-col gap-4 overflow-y-auto rounded-lg border border-border bg-card p-6 text-card-foreground shadow-lg"
      >
        <h2 id={titleId} className="text-lg font-semibold text-foreground">{measure ? t("titleEdit") : t("new")}</h2>
        {measure && <p className="text-sm text-muted-foreground">{t("editHint")}</p>}
        <label className="flex flex-col gap-1 text-sm text-foreground">
          {t("name")}
          <input autoFocus value={name} maxLength={120} onChange={(e) => setName(e.target.value)} disabled={busy} className={field} />
        </label>
        {inputs.map((input, i) => (
          <fieldset key={input.name} disabled={busy} className="flex flex-col gap-2 rounded-md border border-border p-3">
            <legend className="px-1 text-sm font-semibold text-foreground"><bdi>{input.name}</bdi></legend>
            <div className="flex items-start gap-2">
              <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
                <select
                  value={input.agg}
                  onChange={(e) => {
                    const next = withAggregate(source, { name: input.name, agg: input.agg, field: input.field }, e.target.value as Input["agg"]);
                    change(i, { agg: next.agg as Input["agg"], field: next.field ?? null });
                  }}
                  aria-label={te("aggregate")}
                  className={`${field} cursor-pointer`}
                >
                  {AGGREGATES.map((agg) => (
                    <option key={agg} value={agg} disabled={agg !== "count" && measureChoices(source, agg).length === 0}>{te(`aggregates.${agg}`)}</option>
                  ))}
                </select>
                <select
                  value={input.field ?? ""}
                  onChange={(e) => change(i, { field: e.target.value || null })}
                  aria-label={te("measureOf")}
                  className={`${field} cursor-pointer`}
                >
                  {input.agg === "count" && <option value="">{te("allResponses")}</option>}
                  {input.field && !measureChoices(source, input.agg).some((f) => f.field === input.field) && (
                    <option value={input.field}>{fieldName(input.field, fields)}</option>
                  )}
                  {measureChoices(source, input.agg).map((f) => (
                    <option key={f.field} value={f.field}>{fieldName(f.field, fields)}</option>
                  ))}
                </select>
              </div>
              {inputs.length > 1 && (
                <button
                  type="button"
                  className={iconButton}
                  onClick={() => setInputs(inputs.filter((_, j) => j !== i))}
                  aria-label={t("removeInput", { name: input.name })}
                  title={t("removeInput", { name: input.name })}
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
            <FilterRowsEditor rows={input.rows} onChange={(rows) => change(i, { rows })} fields={fields} places={places} />
          </fieldset>
        ))}
        {inputs.length < MOST_INPUTS && (
          <button
            type="button"
            className={`${button} self-start`}
            disabled={busy}
            onClick={() => {
              const letter = [...LETTERS].find((l) => !names.includes(l)) ?? "A";
              setInputs([...inputs, { name: letter, agg: "count", field: null, rows: [] }]);
            }}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t("addInput")}
          </button>
        )}
        <label className="flex flex-col gap-1 text-sm text-foreground">
          {t("formula")}
          <input
            value={formula}
            dir="ltr"
            maxLength={500}
            onChange={(e) => setFormula(e.target.value)}
            disabled={busy}
            aria-invalid={problem !== null}
            aria-describedby={`${titleId}-formula`}
            className={`${field} font-mono ${problem ? "border-destructive" : ""}`}
          />
          <span id={`${titleId}-formula`} className={`text-xs ${problem ? "text-destructive" : "text-muted-foreground"}`}>
            {problem ?? (kept !== null ? t("kept") : t("formulaHint"))}
          </span>
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className={button}>{tc("cancel")}</button>
          <button type="submit" disabled={busy} className={primaryButton}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {busy ? tc("saving") : tc("save")}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
