"use client";

import { useState } from "react";
import { Award, ChevronDown, Loader2, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import {
  DEFAULT_SCORING,
  type FormScoring,
  type FormSection,
  type FormType,
  type GapRule,
  type GradeBand,
} from "@/dto/form/form";
import { FormService } from "@/services/form/form";
import { isScored } from "@/utils/form/grading";
import {
  showConfirmToast,
  showLoadingError,
  showLoadingSuccess,
  showLoadingToast,
} from "@/utils/toaster/toaster";

const formService = new FormService();

const inputClass =
  "px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary disabled:opacity-60 disabled:cursor-not-allowed";

const GAP_RULES = ["unanswered", "hidden", "not_applicable"] as const;

function numberOrNull(value: string): number | null {
  if (value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** A stored scoring config with every key set (the API fills defaults; a new form has none). */
export function scoringOf(scoring: Partial<FormScoring> | null | undefined): FormScoring {
  return { ...DEFAULT_SCORING, ...(scoring ?? {}) };
}

/**
 * The scoring config to save: bands without blanks, pass marks of sections
 * the form still has. `problem` names a builder.scoringEditor message when
 * it can't be saved as it is.
 */
export function cleanScoring(
  value: FormScoring,
  sections: FormSection[]
): { scoring: FormScoring; problem?: "bandNoLabel" | "bandSameStart" | "bandSameLabel" } {
  const bands = (value.bands ?? []).map((b) => ({ ...b, label: b.label.trim() }));
  if (bands.some((b) => !b.label)) return { scoring: value, problem: "bandNoLabel" };
  if (new Set(bands.map((b) => b.min_score)).size !== bands.length) return { scoring: value, problem: "bandSameStart" };
  if (new Set(bands.map((b) => b.label.toLowerCase())).size !== bands.length)
    return { scoring: value, problem: "bandSameLabel" };
  const ids = new Set(sections.map((s) => s.id));
  return {
    scoring: {
      ...value,
      bands: [...bands].sort((a, b) => a.min_score - b.min_score),
      section_pass_marks: (value.section_pass_marks ?? []).filter((m) => ids.has(m.section_id)),
    },
  };
}

const clamp = (n: number) => Math.min(100, Math.max(0, n));

// How the form is scored (E2.4): the "scored" switch for questionnaires,
// pass marks, grade bands, how blank, hidden and "not applicable" answers
// count, and rounding. Closed until opened.
export default function ScoringEditor({
  value,
  onChange,
  formType,
  sections,
  disabled,
}: {
  value: FormScoring;
  onChange: (next: FormScoring) => void;
  formType: FormType;
  sections: FormSection[];
  disabled?: boolean;
}) {
  const t = useTranslations("builder.scoringEditor");
  const [open, setOpen] = useState(false);
  const set = (patch: Partial<FormScoring>) => onChange({ ...value, ...patch });
  const scored = isScored(formType, value);
  const bands = value.bands ?? [];
  const marks = value.section_pass_marks ?? [];

  const setBand = (index: number, patch: Partial<GradeBand>) =>
    set({ bands: bands.map((b, i) => (i === index ? { ...b, ...patch } : b)) });
  const setSectionMark = (sectionId: number, mark: number | null) =>
    set({
      section_pass_marks: [
        ...marks.filter((m) => m.section_id !== sectionId),
        ...(mark == null ? [] : [{ section_id: sectionId, min_score: clamp(mark) }]),
      ],
    });

  return (
    <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center gap-2 px-6 py-4 text-start rounded-lg hover:bg-muted/40"
      >
        <Award className="h-4 w-4 text-muted-foreground" />
        <span className="flex-1 text-sm font-medium text-foreground">{t("title")}</span>
        <span className="text-xs text-muted-foreground">{scored ? t("on") : t("off")}</span>
        <ChevronDown className={["h-4 w-4 text-muted-foreground transition-transform", open ? "rotate-180" : ""].join(" ")} />
      </button>
      {open && (
        <fieldset disabled={disabled} className="px-6 pb-6 flex flex-col gap-6 min-w-0">
          {formType === "questionnaire" ? (
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={value.enabled}
                onChange={(e) => set({ enabled: e.target.checked })}
                className="h-4 w-4 mt-0.5 accent-primary"
              />
              <span className="flex flex-col">
                <span className="text-sm text-foreground">{t("scoreThisForm")}</span>
                <span className="text-xs text-muted-foreground">{t("scoreThisFormHint")}</span>
              </span>
            </label>
          ) : (
            <p className="text-xs text-muted-foreground">{t("examsAlwaysScored")}</p>
          )}

          {scored && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">{t("passMark")}</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={value.pass_mark ?? ""}
                    placeholder={t("noPassMark")}
                    onChange={(e) => {
                      const n = numberOrNull(e.target.value);
                      set({ pass_mark: n == null ? null : clamp(n) });
                    }}
                    className={inputClass}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">{t("decimals")}</span>
                  <select
                    value={value.decimals == null ? "" : String(value.decimals)}
                    onChange={(e) => set({ decimals: e.target.value === "" ? null : Number(e.target.value) })}
                    className={inputClass}
                  >
                    <option value="">{t("notRounded")}</option>
                    {[0, 1, 2].map((d) => (
                      <option key={d} value={d}>
                        {t("decimalPlaces", { count: d })}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="flex flex-col gap-2">
                <div>
                  <h3 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{t("gaps")}</h3>
                  <p className="text-xs text-muted-foreground mt-0.5">{t("gapsHint")}</p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {GAP_RULES.map((rule) => (
                    <label key={rule} className="flex flex-col gap-1">
                      <span className="text-xs text-muted-foreground">{t(`gap.${rule}`)}</span>
                      <select
                        value={value[rule] ?? DEFAULT_SCORING[rule]}
                        onChange={(e) => set({ [rule]: e.target.value as GapRule })}
                        className={inputClass}
                      >
                        <option value="zero">{t("countsAsZero")}</option>
                        <option value="exclude">{t("leftOut")}</option>
                      </select>
                    </label>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <div>
                  <h3 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{t("bands")}</h3>
                  <p className="text-xs text-muted-foreground mt-0.5">{t("bandsHint")}</p>
                </div>
                {bands.map((band, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={band.label}
                      maxLength={60}
                      onChange={(e) => setBand(i, { label: e.target.value })}
                      placeholder={t("bandLabel")}
                      aria-label={t("bandLabel")}
                      className={`${inputClass} flex-1 min-w-0`}
                    />
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={band.min_score}
                      onChange={(e) => setBand(i, { min_score: clamp(Number(e.target.value) || 0) })}
                      aria-label={t("bandFrom")}
                      className={`${inputClass} w-24`}
                    />
                    <button
                      type="button"
                      onClick={() => set({ bands: bands.filter((_, j) => j !== i) })}
                      aria-label={t("removeBand")}
                      className="p-2 rounded-md text-muted-foreground hover:text-destructive hover:bg-muted/60"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => set({ bands: [...bands, { label: "", min_score: 0 }] })}
                  className="self-start inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs border border-border bg-background text-foreground hover:bg-muted/60"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t("addBand")}
                </button>
              </div>

              {sections.length > 0 && (
                <div className="flex flex-col gap-2">
                  <div>
                    <h3 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                      {t("sectionPassMarks")}
                    </h3>
                    <p className="text-xs text-muted-foreground mt-0.5">{t("sectionPassMarksHint")}</p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {sections.map((s, i) => (
                      <label key={s.id} className="flex flex-col gap-1">
                        <span className="text-xs text-muted-foreground truncate">
                          {s.title.trim() || t("sectionNumber", { number: i + 1 })}
                        </span>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          value={marks.find((m) => m.section_id === s.id)?.min_score ?? ""}
                          placeholder={t("noPassMark")}
                          onChange={(e) => setSectionMark(s.id, numberOrNull(e.target.value))}
                          className={inputClass}
                        />
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </fieldset>
      )}
    </section>
  );
}

/**
 * Gives every older version the published answer key and regrades every
 * response in the worker (T2.4.7). Fix the key, save, and turn the form on
 * (which publishes it) first.
 */
export function RegradePanel({
  formId,
  unpublishedChanges,
}: {
  formId: number;
  unpublishedChanges: boolean;
}) {
  const t = useTranslations("builder.scoringEditor");
  const [busy, setBusy] = useState(false);

  const regrade = () =>
    showConfirmToast({
      title: t("regradeTitle"),
      message: t("regradeBody"),
      confirmText: t("regradeConfirm"),
      cancelText: t("cancel"),
      onConfirm: async () => {
        setBusy(true);
        const toastId = showLoadingToast(t("regrading"));
        try {
          const res = await formService.regrade(formId);
          showLoadingSuccess(
            toastId,
            res.versions_fixed.length
              ? t("regradeStartedFixed", { version: res.version, count: res.versions_fixed.length })
              : t("regradeStarted", { version: res.version })
          );
        } catch (e) {
          showLoadingError(toastId, e instanceof Error ? e.message : t("regradeFailed"));
        } finally {
          setBusy(false);
        }
      },
    });

  return (
    <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm px-6 py-4 flex flex-col sm:flex-row sm:items-center gap-3">
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-foreground">{t("regradeHeading")}</p>
        <p className="text-xs text-muted-foreground">
          {unpublishedChanges ? t("regradeUnpublished") : t("regradeHint")}
        </p>
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={regrade}
        className="self-start sm:self-auto shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border border-border bg-background text-foreground hover:bg-muted/60 disabled:opacity-50"
      >
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
        {t("regrade")}
      </button>
    </section>
  );
}
