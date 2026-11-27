"use client";

import Link from "next/link";
import { use, useEffect, useState } from "react";
import { ArrowLeft, Pencil } from "lucide-react";
import { SubmissionService } from "@/services/submission/submission";
import type {
  SubmissionDetail,
  SubmissionDetailField,
} from "@/dto/submission/submission";
import { showErrorToast } from "@/utils/toaster/toaster";
import FileAnswerView from "@/components/file/file-answer-view";
import AnswerView from "@/components/form/answer/answer-view";
import { questionNumbers } from "@/components/form/answer/question-card";
import { MediaScope } from "@/components/form/media/media-context";
import { isFileAnswer } from "@/dto/file/file";
import { isDisplayType } from "@/dto/form/form-field";
import { useLocale, useTranslations } from "next-intl";
import { formatLocale, translated } from "@/i18n/dynamic";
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
  const locale = useLocale();

  const [detail, setDetail] = useState<SubmissionDetail | null>(null);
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
      <div className="flex-1 min-h-screen bg-muted/40 flex items-center justify-center text-sm text-muted-foreground">
        <LoadingLabel label={tc("loading")} />
      </div>
    );
  }
  if (!detail) {
    return (
      <div className="flex-1 min-h-screen bg-muted/40 flex items-center justify-center text-sm text-muted-foreground">
        {t("notFound")}
      </div>
    );
  }

  const revealed = detail.fields.some((f) => f.question != null);
  const hidden = Object.entries(detail.hidden_fields ?? {});
  // display blocks aren't questions: no number, no answer
  const numbers = questionNumbers(detail.fields);

  return (
    <MediaScope links={detail.media}>
    <div className="flex-1 min-h-screen bg-muted/40">
      <div className="max-w-3xl mx-auto px-4 py-8 flex flex-col gap-4">
        <Link
          href="/submissions/mine"
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" />
          {t("backToMine")}
        </Link>

        <header className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-6 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h1 className="text-xl font-semibold text-foreground">
              {t("heading", { id: detail.id })}
            </h1>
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
            <span>{t("scoreLine", { score: detail.score == null ? "—" : detail.score })}</span>
            {detail.anonymous && <span>{t("anonymous")}</span>}
            {detail.edited_at && <span>{t("editedAt", { date: formatDate(detail.edited_at, locale) })}</span>}
          </div>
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
                />
              )
            )}
          </div>
        )}
      </div>
    </div>
    </MediaScope>
  );
}

// A heading or text block between the questions, for context.
function BlockReveal({ field }: { field: SubmissionDetailField }) {
  if (field.type !== "heading" && field.type !== "paragraph") return null;
  if (!field.question && !field.help_text) return null;
  return (
    <div className="px-1">
      {field.question && (
        <p className={field.type === "heading" ? "text-base font-semibold text-foreground" : "text-sm font-medium text-foreground"}>
          {field.question}
        </p>
      )}
      {field.help_text && <p className="text-xs text-muted-foreground whitespace-pre-line">{field.help_text}</p>}
    </div>
  );
}

function FieldReveal({
  idx,
  field,
  answer,
}: {
  idx: number;
  field: SubmissionDetailField;
  answer: unknown;
}) {
  const t = useTranslations("submissions");
  // set by the backend for finalized submissions only
  if (field.skipped) {
    return (
      <div className="rounded-lg bg-muted/40 text-card-foreground border border-dashed border-border p-5 flex flex-col gap-2">
        <p className="text-sm font-medium text-muted-foreground">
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
      <p className="text-sm font-medium text-foreground">
        {idx + 1}. {field.question ?? t("question", { number: idx + 1 })}
      </p>
      {field.type === "file" && isFileAnswer(answer) ? (
        <FileAnswerView answer={answer} />
      ) : (
        <div className="text-xs text-muted-foreground flex flex-wrap items-start gap-x-1 gap-y-2">
          <span>{t("yourAnswer")}</span>
          <AnswerView type={field.type} config={field.config} options={field.options} answer={answer} />
        </div>
      )}
      {field.right_answer != null && (
        <p className="text-xs text-muted-foreground">
          {field.type === "text" ? t("referenceAnswer") : t("correctAnswer")}:{" "}
          <span className="text-foreground">{field.right_answer}</span>
        </p>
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
  if (field.type === "multi_choice") {
    const expected = new Set(
      field.right_answer.split(",").map((s) => s.trim()).filter(Boolean)
    );
    const got = new Set(
      Array.isArray(answer)
        ? answer.map(String)
        : typeof answer === "string"
        ? answer.split(",").map((s) => s.trim()).filter(Boolean)
        : []
    );
    if (expected.size !== got.size) return false;
    for (const v of expected) if (!got.has(v)) return false;
    return true;
  }
  return String(answer ?? "").trim() === field.right_answer.trim();
}

function formatDate(s: string, locale: string): string {
  try {
    return new Date(s).toLocaleString(formatLocale(locale));
  } catch {
    return s;
  }
}
