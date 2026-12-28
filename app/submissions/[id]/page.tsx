"use client";

import { formatDateTime } from "@/utils/helper/dates";
import Link from "next/link";
import { use, useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, Pencil, Printer } from "lucide-react";
import { SubmissionService } from "@/services/submission/submission";
import type {
  SubmissionDetail,
  SubmissionDetailField,
  SubmissionScores,
} from "@/dto/submission/submission";
import ReviewPanel from "@/components/submission/review-panel";
import { DecisionPanel } from "@/components/submission/decision";
import GradingForm, {
  QuestionGradeInputs,
  SUGGESTABLE_TYPES,
  gradeDraftOf,
  type GradeDraft,
} from "@/components/submission/grading-form";
import type { GradingSuggestion } from "@/dto/ai/grading-suggestions";
import { showErrorToast } from "@/utils/toaster/toaster";
import FileAnswerView from "@/components/file/file-answer-view";
import AnswerView from "@/components/form/answer/answer-view";
import { questionNumbers } from "@/components/form/answer/question-card";
import { MediaScope } from "@/components/form/media/media-context";
import { isFileAnswer } from "@/dto/file/file";
import { KEYED_GRID_TYPES, isDisplayType, parseGridKey, parseRankingKey, splitChoices } from "@/dto/form/form-field";
import { useLocale, useTranslations } from "next-intl";
import { translated } from "@/i18n/dynamic";
import { useAuth } from "@/app/_providers/auth-provider";
import { durationParts } from "@/utils/results/format";
import { LoadingLabel } from "@/components/loading/loading-label";

const submissionService = new SubmissionService();

const STATUS_TONE: Record<string, string> = {
  in_progress: "bg-muted text-muted-foreground border-border",
  submitted: "bg-primary/10 text-primary border-primary/40",
  late: "bg-yellow-500/10 text-yellow-700 dark:text-yellow-300 border-yellow-500/40",
  expired: "bg-destructive/10 text-destructive border-destructive/40",
};

export default function SubmissionDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const t = useTranslations("submissions");
  const tt = useTranslations("table");
  const tc = useTranslations("common");
  const tr = useTranslations("results");
  const tp = useTranslations("print");
  const locale = useLocale();
  const { user, isAdmin, permissions } = useAuth();

  const [detail, setDetail] = useState<SubmissionDetail | null>(null);
  // what a reviewer is entering by hand (T2.4.6), saved by GradingForm
  const [draft, setDraft] = useState<GradeDraft>(() => gradeDraftOf(null));
  // what the AI suggested (T2.10.25), by question, until accepted or dismissed
  const [suggestions, setSuggestions] = useState<Record<string, GradingSuggestion>>({});
  // the respondent may still change it (T2.2.11), as of loading it
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    submissionService
      .getDetail(Number(id))
      .then((d) => {
        if (cancelled) return;
        setDetail(d);
        setDraft(gradeDraftOf(d.grading));
        setCanEdit(!!d.editable_until && new Date(d.editable_until).getTime() > Date.now());
      })
      .catch((e) => {
        if (!cancelled)
          showErrorToast(e instanceof Error ? e.message : t("loadDetailFailed"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id, t]);

  if (loading) {
    return (
      <div className="flex-1 min-w-0 min-h-screen bg-muted/40 flex items-center justify-center text-sm text-muted-foreground">
        <LoadingLabel label={tc("loading")} />
      </div>
    );
  }
  if (!detail) {
    return (
      <div className="flex-1 min-w-0 min-h-screen bg-muted/40 flex items-center justify-center text-sm text-muted-foreground">
        {t("notFound")}
      </div>
    );
  }

  const revealed = detail.fields.some((f) => f.question != null);
  const scores = detail.scores?.scored ? detail.scores : null;
  const earned = new Map((scores?.questions ?? []).map((q) => [q.field_id, q]));
  const pending = new Set(scores?.pending ?? []);
  const canGrade = !!detail.can_grade;
  // a reviewer reading someone else's response came from the form's list
  const reviewing = !!detail.can_review && (detail.user_id == null || detail.user_id !== user?.id);
  const time = detail.duration_seconds != null ? durationParts(detail.duration_seconds) : null;
  const contact = detail.contact;
  const hidden = Object.entries(detail.hidden_fields ?? {});
  // display blocks aren't questions: no number, no answer
  const numbers = questionNumbers(detail.fields);

  return (
    <MediaScope links={detail.media}>
    <div className="flex-1 min-w-0 min-h-screen bg-muted/40">
      <div className="max-w-3xl mx-auto px-4 py-8 flex flex-col gap-4">
        <Link
          href={reviewing ? `/form/${detail.form_id}/submissions` : "/submissions/mine"}
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" />
          {reviewing ? t("backToSubmissions") : t("backToMine")}
        </Link>

        <header className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-6 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex flex-col gap-0.5 min-w-0">
              <h1 className="text-xl font-semibold text-foreground">
                {t("heading", { id: detail.id })}
              </h1>
              {detail.form_name && <p dir="auto" className="text-sm text-muted-foreground break-words">{detail.form_name}</p>}
            </div>
            <span
              className={[
                "text-xs px-2 py-0.5 rounded-full border",
                STATUS_TONE[detail.status] ?? "",
              ].join(" ")}
            >
              {translated(tt, `status.${detail.status}`, detail.status)}
            </span>
          </div>
          <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
            <span>{t("attemptNumber", { number: detail.attempt_number })}</span>
            <span>{t("startedAt", { date: formatDate(detail.started_at, locale) })}</span>
            {detail.submitted_at && (
              <span>{t("submittedAt", { date: formatDate(detail.submitted_at, locale) })}</span>
            )}
            {time && <span>{t("timeTaken", { time: tr(`duration.${time.key}`, time.values) })}</span>}
            {(detail.scored || detail.score == null) && (
              <span>{t("scoreLine", { score: detail.score == null ? "—" : formatScore(detail.score) })}</span>
            )}
            {detail.anonymous && <span>{t("anonymous")}</span>}
            {(detail.subject_employee_name || detail.subject_unit_name) && (
              <span>
                {t("about", {
                  about: [detail.subject_employee_name, detail.subject_unit_name].filter(Boolean).join(" · "),
                })}
              </span>
            )}
            {detail.edited_at && <span>{t("editedAt", { date: formatDate(detail.edited_at, locale) })}</span>}
          </div>
          {reviewing && !detail.anonymous && (detail.submitter_name || contact) && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-foreground">
              <span>{t("respondent", { name: detail.submitter_name ?? "—" })}</span>
              {contact?.email && (
                <a href={`mailto:${contact.email}`} dir="ltr" className="text-primary hover:underline">{contact.email}</a>
              )}
              {contact?.phone && (
                <a href={`tel:${contact.phone}`} dir="ltr" className="text-primary hover:underline">{contact.phone}</a>
              )}
              {detail.customer_id != null && (isAdmin || !!permissions["customers:read"]) && (
                <Link href={`/customers/${detail.customer_id}`} className="text-primary hover:underline">{t("customerRecord")}</Link>
              )}
            </div>
          )}
          {canEdit && (
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link
                href={`/exam/${detail.form_id}?edit=${detail.id}`}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border border-border bg-background text-foreground hover:bg-muted/60"
              >
                <Pencil className="h-3.5 w-3.5" />
                {t("changeResponse")}
              </Link>
              <span className="text-xs text-muted-foreground">
                {t("changeUntil", { date: formatDate(detail.editable_until!, locale) })}
              </span>
            </div>
          )}
          <div className="flex pt-1">
            <Link
              href={`/submissions/${detail.id}/print`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border border-border bg-background text-foreground hover:bg-muted/60"
            >
              <Printer className="h-3.5 w-3.5" aria-hidden="true" />
              {tp("print")}
            </Link>
          </div>
          {hidden.length > 0 && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 pt-2 text-xs">
              <dt className="col-span-2 font-medium text-muted-foreground uppercase tracking-wide">{t("hiddenFields")}</dt>
              {hidden.map(([key, value]) => (
                <div key={key} className="contents">
                  <dt className="font-mono text-muted-foreground" dir="ltr">{key}</dt>
                  <dd className="text-foreground break-words">{String(value)}</dd>
                </div>
              ))}
            </dl>
          )}
        </header>

        {/* the sender's own response: whether it was approved, and why not */}
        {detail.decision && <DecisionPanel decision={detail.decision} />}

        {revealed && scores && <ScoreSummary scores={scores} detail={detail} />}

        {!revealed ? (
          <div className="rounded-lg bg-card text-card-foreground border border-border p-8 text-center text-sm text-muted-foreground">
            {t("notRevealed")}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {detail.fields.map((field) =>
              isDisplayType(field.type) ? (
                <BlockReveal key={field.id} field={field} />
              ) : (
                <FieldReveal
                  key={field.id}
                  idx={(numbers.get(field.id) ?? 1) - 1}
                  field={field}
                  answer={detail.answers?.[String(field.id)]}
                  label={detail.lookup_labels?.[String(field.id)]}
                  points={earned.get(field.id)}
                  pending={pending.has(field.id)}
                  reviewing={reviewing}
                  comment={detail.grading?.questions?.[String(field.id)]?.comment ?? null}
                  editor={
                    canGrade && field.grading && !field.skipped ? (
                      <QuestionGradeInputs
                        max={field.score_weight}
                        value={draft.questions[String(field.id)]}
                        onChange={(v) =>
                          setDraft((d) => ({ ...d, questions: { ...d.questions, [String(field.id)]: v } }))
                        }
                        suggestion={suggestions[String(field.id)]}
                        onSuggestionDone={() =>
                          setSuggestions((all) => {
                            const rest = { ...all };
                            delete rest[String(field.id)];
                            return rest;
                          })
                        }
                      />
                    ) : null
                  }
                />
              )
            )}
            {/* its review (T2.10.13), for the form's reviewers */}
            {detail.can_review && (detail.status === "submitted" || detail.status === "late") && (
              <ReviewPanel submissionId={detail.id} own={!reviewing} />
            )}
            {canGrade && (
              <GradingForm
                submissionId={detail.id}
                fields={detail.fields}
                draft={draft}
                onDraft={setDraft}
                onSaved={(d) => {
                  setDetail(d);
                  setDraft(gradeDraftOf(d.grading));
                }}
                suggestable={detail.fields
                  .filter(
                    (f) =>
                      f.grading &&
                      !f.skipped &&
                      SUGGESTABLE_TYPES.has(f.type) &&
                      !isBlankAnswer(detail.answers?.[String(f.id)]),
                  )
                  .map((f) => ({ id: f.id, points: draft.questions[String(f.id)]?.points ?? "" }))}
                onSuggestions={(list) =>
                  setSuggestions((all) => ({
                    ...all,
                    ...Object.fromEntries(list.map((s) => [String(s.field_id), s])),
                  }))
                }
              />
            )}
          </div>
        )}
      </div>
    </div>
    </MediaScope>
  );
}

function isBlankAnswer(value: unknown): boolean {
  if (value == null) return true;
  if (typeof value === "string") return value.trim() === "";
  return Array.isArray(value) && value.length === 0;
}

// A heading or text block between the questions, for context.
function BlockReveal({ field }: { field: SubmissionDetailField }) {
  if (field.type !== "heading" && field.type !== "paragraph") return null;
  if (!field.question && !field.help_text) return null;
  return (
    <div className="px-1">
      {field.question && (
        <p dir="auto" className={field.type === "heading" ? "text-base font-semibold text-foreground" : "text-sm font-medium text-foreground"}>
          {field.question}
        </p>
      )}
      {field.help_text && <p dir="auto" className="text-xs text-muted-foreground whitespace-pre-line">{field.help_text}</p>}
    </div>
  );
}

// The score, its grade band and verdict, and how each section did (E2.4)
function ScoreSummary({ scores, detail }: { scores: SubmissionScores; detail: SubmissionDetail }) {
  const t = useTranslations("submissions.scoring");
  const waiting = (scores.pending ?? []).length;
  // the breakdown holds only the sections with something to grade
  const titles = new Map((detail.sections ?? []).map((s, i) => [s.id, { number: i + 1, title: s.title }]));
  const reason = detail.grading?.override?.reason;
  return (
    <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-6 flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h2 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{t("title")}</h2>
        <div className="flex items-center gap-2 flex-wrap">
          {scores.band && (
            <span className="text-xs px-2 py-0.5 rounded-full border border-primary/40 bg-primary/10 text-primary">
              {scores.band}
            </span>
          )}
          {scores.passed != null && (
            <span
              className={[
                "text-xs px-2 py-0.5 rounded-full border",
                scores.passed
                  ? "border-primary/40 bg-primary/10 text-primary"
                  : "border-destructive/40 bg-destructive/10 text-destructive",
              ].join(" ")}
            >
              {scores.passed ? t("passed") : t("failed")}
            </span>
          )}
        </div>
      </div>
      <p className="text-3xl font-semibold text-foreground">
        <span dir="ltr">{formatScore(scores.total)}</span>
        <span className="text-base font-normal text-muted-foreground"> / 100</span>
      </p>
      {waiting > 0 && !scores.overridden && (
        <p className="text-xs text-muted-foreground">{t("awaiting", { count: waiting })}</p>
      )}
      {scores.overridden && (
        <p className="text-xs text-muted-foreground">
          {t("overridden", { score: formatScore(scores.computed ?? 0) })}
          {reason ? ` ${t("overrideReason", { reason })}` : ""}
        </p>
      )}
      {scores.sections.length > 0 && (
        <ul className="flex flex-col gap-1 pt-1">
          {scores.sections.map((s, i) => (
            <li key={s.id} className="flex items-center justify-between gap-3 text-sm">
              <span dir="auto" className="text-foreground">
                {titles.get(s.id)?.title || t("section", { number: titles.get(s.id)?.number ?? i + 1 })}
              </span>
              <span className="flex items-center gap-2 text-muted-foreground">
                <span dir="ltr">{formatScore(s.score)}</span>
                <span className="text-xs">{t("weight", { weight: s.weight })}</span>
                {s.passed != null && (
                  <span className={["text-xs", s.passed ? "text-primary" : "text-destructive"].join(" ")}>
                    {s.passed ? t("passed") : t("failed")}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function formatScore(n: number): string {
  return String(Math.round(n * 100) / 100);
}

function FieldReveal({
  idx,
  field,
  answer,
  label,
  points,
  pending,
  comment,
  editor,
  reviewing,
}: {
  idx: number;
  field: SubmissionDetailField;
  answer: unknown;
  // a picker's answer, by name (T2.10.10)
  label?: string;
  // what it earned, when it counts toward the score
  points?: { score: number; max: number };
  // answered, waiting for a grader
  pending?: boolean;
  // the grader's comment
  comment?: string | null;
  // a reviewer's points and comment inputs
  editor?: ReactNode;
  // someone else's answer
  reviewing?: boolean;
}) {
  const t = useTranslations("submissions");
  const tc = useTranslations("common");
  const ts = useTranslations("submissions.scoring");
  // set by the backend for finalized submissions only
  if (field.skipped) {
    return (
      <div className="rounded-lg bg-muted/40 text-card-foreground border border-dashed border-border p-5 flex flex-col gap-2">
        <p dir="auto" className="text-sm font-medium text-muted-foreground">
          {idx + 1}. {field.question ?? t("question", { number: idx + 1 })}
        </p>
        <p className="text-xs text-muted-foreground italic">
          {t("skipped")}
        </p>
      </div>
    );
  }
  const correct = isCorrect(field, answer);
  return (
    <div className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5 flex flex-col gap-2">
      <p dir="auto" className="text-sm font-medium text-foreground">
        {idx + 1}. {field.question ?? t("question", { number: idx + 1 })}
      </p>
      {field.type === "file" && isFileAnswer(answer) ? (
        <FileAnswerView answer={answer} />
      ) : (
        <div className="text-xs text-muted-foreground flex flex-wrap items-start gap-x-1 gap-y-2">
          <span>{reviewing ? t("theirAnswer") : t("yourAnswer")}</span>
          <AnswerView type={field.type} config={field.config} options={field.options} answer={answer} label={label} />
        </div>
      )}
      {field.right_answer != null && KEYED_GRID_TYPES.has(field.type) && (
        <div className="text-xs text-muted-foreground flex flex-wrap items-start gap-x-1 gap-y-2">
          <span>{t("correctAnswer")}:</span>
          <AnswerView type={field.type} config={field.config} options={field.options} answer={parseGridKey(field.right_answer)} />
        </div>
      )}
      {field.right_answer != null && !KEYED_GRID_TYPES.has(field.type) && (
        <p className="text-xs text-muted-foreground">
          {field.type === "text" ? t("referenceAnswer") : t("correctAnswer")}:{" "}
          <bdi className="text-foreground">
            {field.type === "boolean"
              ? tc(field.right_answer.trim().toLowerCase() === "true" ? "yes" : "no")
              : field.type === "multi_choice"
                ? splitChoices(field.right_answer, field.options).join(", ")
                : field.type === "ranking"
                  ? parseRankingKey(field.right_answer).join(" > ")
                  : field.right_answer}
          </bdi>
        </p>
      )}
      {field.accepted_answers && field.accepted_answers.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("acceptedAnswers")}: <bdi className="text-foreground">{field.accepted_answers.join(", ")}</bdi>
        </p>
      )}
      {field.feedback && Object.keys(field.feedback).length > 0 && (
        <ul className="flex flex-col gap-1 rounded-md bg-muted p-3 text-xs" data-testid="answer-feedback">
          {feedbackOptions(field, answer).map((o) => (
            <li key={o} dir="auto" className="text-foreground">
              <span className="font-medium">{o}:</span> {field.feedback?.[o]}
            </li>
          ))}
        </ul>
      )}
      {correct != null && (
        <p
          className={[
            "text-xs font-medium",
            correct ? "text-green-700 dark:text-green-400" : "text-destructive",
          ].join(" ")}
        >
          {correct ? t("correct") : t("incorrect")}
        </p>
      )}
      {pending ? (
        <p className="text-xs text-muted-foreground">{ts("awaitingQuestion")}</p>
      ) : (
        points && (
          <p className="text-xs text-muted-foreground">
            {ts("points", { score: formatScore(points.score), max: formatScore(points.max) })}
          </p>
        )
      )}
      {comment && !editor && (
        <p className="text-xs text-foreground whitespace-pre-line border-s-2 border-primary/40 ps-2">
          <span className="text-muted-foreground">{ts("graderComment")} </span>
          <bdi>{comment}</bdi>
        </p>
      )}
      {editor}
    </div>
  );
}

function isCorrect(
  field: SubmissionDetailField,
  answer: unknown
): boolean | null {
  if (field.right_answer == null) return null;
  // text earns partial credit by similarity (it's in the score), so a
  // right/wrong verdict from exact matching would mislead
  if (field.type === "text") return null;
  if (field.type === "ranking") {
    // right only in exactly the key's order (a near miss earns part of the score)
    const key = parseRankingKey(field.right_answer);
    const given = Array.isArray(answer) ? answer.map(String) : [];
    return key.length > 0 && key.length === given.length && key.every((k, i) => given[i] === k);
  }
  if (KEYED_GRID_TYPES.has(field.type)) {
    // right only when every keyed row is (each row earns its share in the score)
    const key = parseGridKey(field.right_answer);
    const given = answer && typeof answer === "object" && !Array.isArray(answer) ? (answer as Record<string, unknown>) : {};
    const same = (a: unknown, b: unknown) => {
      const set = (v: unknown) => new Set(Array.isArray(v) ? v.map(String) : typeof v === "string" ? [v] : []);
      const x = set(a);
      const y = set(b);
      return x.size === y.size && [...x].every((v) => y.has(v));
    };
    return Object.keys(key).length > 0 && Object.entries(key).every(([row, want]) => same(given[row], want));
  }
  if (field.type === "multi_choice") {
    const expected = new Set(splitChoices(field.right_answer, field.options));
    const got = new Set(
      Array.isArray(answer)
        ? answer.map((a) => String(a).trim())
        : typeof answer === "string"
        ? splitChoices(answer, field.options)
        : []
    );
    if (expected.size !== got.size) return false;
    for (const v of expected) if (!got.has(v)) return false;
    return true;
  }
  if (field.type === "boolean") {
    return String(answer ?? "").trim().toLowerCase() === field.right_answer.trim().toLowerCase();
  }
  return String(answer ?? "").trim() === field.right_answer.trim();
}

function formatDate(s: string, locale: string): string {
  try {
    return formatDateTime(s, locale);
  } catch {
    return s;
  }
}

// The options whose explanation is shown (T2.11.17): the ones answered,
// then the right ones, each once, as the form's key wrote them.
function feedbackOptions(field: SubmissionDetailField, answer: unknown): string[] {
  const chosen = Array.isArray(answer) ? answer.map(String) : answer == null || answer === "" ? [] : [String(answer)];
  const right = field.right_answer ? splitChoices(field.right_answer, field.options) : [];
  return [...new Set([...chosen, ...right])].filter((o) => field.feedback?.[o]);
}
