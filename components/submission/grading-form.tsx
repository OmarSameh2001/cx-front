"use client";

import { useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";

import type {
  GradingUpdate,
  SubmissionDetail,
  SubmissionDetailField,
  SubmissionGrading,
} from "@/dto/submission/submission";
import type { GradingSuggestion } from "@/dto/ai/grading-suggestions";
import { AiService } from "@/services/ai/ai";
import { HttpError } from "@/services/http";
import { SubmissionService } from "@/services/submission/submission";
import { showErrorToast, showInfoToast, showSuccessToast } from "@/utils/toaster/toaster";

const submissionService = new SubmissionService();
const aiService = new AiService();

// the questions the AI can suggest marks for (T2.10.25)
export const SUGGESTABLE_TYPES = new Set(["text", "long_text", "file"]);

const inputClass =
  "px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary";

export interface QuestionDraft {
  points: string;
  comment: string;
}

// What a reviewer is typing, as text until it's saved
export interface GradeDraft {
  questions: Record<string, QuestionDraft>;
  override: { on: boolean; score: string; reason: string };
}

const EMPTY: QuestionDraft = { points: "", comment: "" };

export function gradeDraftOf(grading: SubmissionGrading | null | undefined): GradeDraft {
  const questions: Record<string, QuestionDraft> = {};
  for (const [id, q] of Object.entries(grading?.questions ?? {})) {
    questions[id] = { points: q.points == null ? "" : String(q.points), comment: q.comment ?? "" };
  }
  const override = grading?.override;
  return {
    questions,
    override: override
      ? { on: true, score: String(override.score), reason: override.reason }
      : { on: false, score: "", reason: "" },
  };
}

function toNumber(text: string): number | null {
  if (text.trim() === "") return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : NaN;
}

/**
 * What the AI suggests for one question (T2.10.25). Accepting puts its points
 * in the grader's marks, which are saved with the rest; the reason is for the
 * grader and never goes into the respondent's comment by itself.
 */
function SuggestionNote({
  suggestion,
  onAccept,
  onDismiss,
}: {
  suggestion: GradingSuggestion;
  onAccept: () => void;
  onDismiss: () => void;
}) {
  const t = useTranslations("submissions.grading");
  const judged = suggestion.points != null;
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-muted p-3" data-testid="grading-suggestion">
      <span className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
        <Sparkles className="h-4 w-4 text-primary" />
        {judged ? (
          t("suggested", { points: suggestion.points as number, max: suggestion.max_points })
        ) : (
          t("cantJudge")
        )}
      </span>
      <p dir="auto" className="text-sm text-muted-foreground whitespace-pre-wrap break-words">{suggestion.reason}</p>
      <div className="flex gap-2 justify-end">
        <button
          type="button"
          onClick={onDismiss}
          className="px-3 py-1.5 rounded-md border border-border text-sm text-foreground hover:bg-accent"
        >
          {t("dismiss")}
        </button>
        {judged && (
          <button
            type="button"
            onClick={onAccept}
            className="px-3 py-1.5 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:opacity-90"
          >
            {t("accept")}
          </button>
        )}
      </div>
    </div>
  );
}

/** Points (0 to the question's weight) and a comment the respondent will read. */
export function QuestionGradeInputs({
  max,
  value,
  onChange,
  suggestion,
  onSuggestionDone,
}: {
  max: number;
  value: QuestionDraft | undefined;
  onChange: (next: QuestionDraft) => void;
  // what the AI suggested, until the grader accepts or dismisses it
  suggestion?: GradingSuggestion;
  onSuggestionDone?: () => void;
}) {
  const t = useTranslations("submissions.grading");
  const draft = value ?? EMPTY;
  return (
    <div className="flex flex-col gap-2 pt-3 border-t border-border">
      <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{t("heading")}</span>
      {suggestion && (
        <SuggestionNote
          suggestion={suggestion}
          onAccept={() => {
            onChange({ ...draft, points: String(suggestion.points) });
            onSuggestionDone?.();
          }}
          onDismiss={() => onSuggestionDone?.()}
        />
      )}
      <label className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground">{t("points")}</span>
        <input
          type="number"
          min={0}
          max={max}
          step="0.5"
          value={draft.points}
          onChange={(e) => onChange({ ...draft, points: e.target.value })}
          placeholder={t("auto")}
          className={`${inputClass} w-28`}
        />
        <span className="text-xs text-muted-foreground" dir="ltr">/ {max}</span>
      </label>
      <textarea
        value={draft.comment}
        maxLength={2000}
        rows={2}
        onChange={(e) => onChange({ ...draft, comment: e.target.value })}
        placeholder={t("comment")}
        aria-label={t("comment")}
        className={`${inputClass} resize-y`}
      />
    </div>
  );
}

/**
 * Saves the reviewer's points and comments (entered on each question) and an
 * override of the total with its reason (T2.4.6). Respondents see the
 * comments once results are revealed; the reason stays with reviewers.
 */
export default function GradingForm({
  submissionId,
  fields,
  draft,
  onDraft,
  onSaved,
  suggestable,
  onSuggestions,
}: {
  submissionId: number;
  fields: SubmissionDetailField[];
  draft: GradeDraft;
  onDraft: (next: GradeDraft) => void;
  onSaved: (detail: SubmissionDetail) => void;
  // written answers and uploads that can be marked by hand: the AI button
  // shows when there are any, and asks about those without points yet
  suggestable: { id: number; points: string }[];
  onSuggestions: (suggestions: GradingSuggestion[]) => void;
}) {
  const t = useTranslations("submissions.grading");
  const tai = useTranslations("builder.ai");
  const [saving, setSaving] = useState(false);
  const [suggesting, setSuggesting] = useState(false);

  async function suggest() {
    const ids = suggestable.filter((q) => q.points.trim() === "").map((q) => q.id);
    if (ids.length === 0) {
      showInfoToast(t("suggestNone"));
      return;
    }
    setSuggesting(true);
    try {
      const res = await aiService.suggestGrading(submissionId, { field_ids: ids });
      onSuggestions(res.suggestions);
      showInfoToast(t("suggestReady", { count: res.suggestions.length }));
    } catch (e) {
      if (e instanceof HttpError && e.code === "ai_unavailable") showErrorToast(tai("unavailable", { message: e.message }));
      // the API's own text asks to rephrase a request, which a grader didn't write
      else if (e instanceof HttpError && e.code === "ai_generation_failed") showErrorToast(t("suggestFailed"));
      else showErrorToast(e instanceof Error ? e.message : t("suggestFailed"));
    } finally {
      setSuggesting(false);
    }
  }
  const override = draft.override;
  const setOverride = (patch: Partial<GradeDraft["override"]>) =>
    onDraft({ ...draft, override: { ...override, ...patch } });

  async function save() {
    const weights = new Map(fields.map((f) => [String(f.id), f.score_weight]));
    const questions: GradingUpdate["questions"] = {};
    for (const [id, q] of Object.entries(draft.questions)) {
      const points = toNumber(q.points);
      const max = weights.get(id) ?? 0;
      if (points != null && (Number.isNaN(points) || points < 0 || points > max)) {
        showErrorToast(t("pointsRange", { max }));
        return;
      }
      const comment = q.comment.trim() || null;
      if (points != null || comment) questions[id] = { points, comment };
    }
    let overridePayload: GradingUpdate["override"] = null;
    if (override.on) {
      const score = toNumber(override.score);
      if (score == null || Number.isNaN(score) || score < 0 || score > 100) {
        showErrorToast(t("overrideRange"));
        return;
      }
      if (!override.reason.trim()) {
        showErrorToast(t("reasonRequired"));
        return;
      }
      overridePayload = { score, reason: override.reason.trim() };
    }
    setSaving(true);
    try {
      const saved = await submissionService.grade(submissionId, { questions, override: overridePayload });
      onSaved(saved);
      showSuccessToast(t("saved"));
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5 flex flex-col gap-3">
      <div>
        <h2 className="text-sm font-medium text-foreground">{t("title")}</h2>
        <p className="text-xs text-muted-foreground">{t("hint")}</p>
      </div>
      {suggestable.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-md border border-border p-3">
          <p className="flex-1 text-xs text-muted-foreground">{t("suggestHint")}</p>
          <button
            type="button"
            onClick={suggest}
            disabled={suggesting}
            className="self-end sm:self-auto inline-flex items-center gap-2 px-3 py-2 rounded-md border border-border text-sm text-foreground hover:bg-accent disabled:opacity-60"
          >
            {suggesting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4 text-primary" />}
            {suggesting ? t("suggesting") : t("suggest")}
          </button>
        </div>
      )}
      <label className="flex items-start gap-2 cursor-pointer">
        <input
          type="checkbox"
          checked={override.on}
          onChange={(e) => setOverride({ on: e.target.checked })}
          className="h-4 w-4 mt-0.5 accent-primary"
        />
        <span className="flex flex-col">
          <span className="text-sm text-foreground">{t("override")}</span>
          <span className="text-xs text-muted-foreground">{t("overrideHint")}</span>
        </span>
      </label>
      {override.on && (
        <div className="grid grid-cols-1 sm:grid-cols-[8rem_1fr] gap-2">
          <input
            type="number"
            min={0}
            max={100}
            value={override.score}
            onChange={(e) => setOverride({ score: e.target.value })}
            placeholder={t("overrideScore")}
            aria-label={t("overrideScore")}
            className={inputClass}
          />
          <input
            type="text"
            maxLength={500}
            value={override.reason}
            onChange={(e) => setOverride({ reason: e.target.value })}
            placeholder={t("reason")}
            aria-label={t("reason")}
            className={inputClass}
          />
        </div>
      )}
      <button
        type="button"
        onClick={save}
        disabled={saving}
        className="self-end inline-flex items-center gap-2 px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:opacity-90 disabled:opacity-60"
      >
        {saving && <Loader2 className="h-4 w-4 animate-spin" />}
        {saving ? t("saving") : t("save")}
      </button>
    </section>
  );
}
