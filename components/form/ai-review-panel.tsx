"use client";

// AI review of the questions' wording (T2.10.14): leading, loaded,
// double-barrelled, duplicate and ambiguous questions, hard reading, options
// that overlap. It never changes the form: each issue takes the author to
// its question, and they edit it themselves.

import { useState } from "react";
import { CheckCircle2, ChevronDown, Loader2, SearchCheck } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import type { FormType } from "@/dto/form/form";
import { isDisplayType, type FormField } from "@/dto/form/form-field";
import type { ReviewIssue } from "@/dto/ai/form-review";
import { AiService } from "@/services/ai/ai";
import { HttpError } from "@/services/http";
import { showErrorToast } from "@/utils/toaster/toaster";

// the API's limits for one review (modules/ai/chatbot/form/dto.py)
const MAX_REVIEW_QUESTIONS = 100;
const MAX_QUESTION_CHARS = 2000;
const MAX_HELP_CHARS = 1000;

const aiService = new AiService();

interface Props {
  fields: FormField[];
  formType: FormType;
  /** Takes the author to a question. */
  onGoTo: (fieldId: string) => void;
}

export default function AiReviewPanel({ fields, formType, onGoTo }: Props) {
  const t = useTranslations("builder.review");
  const tai = useTranslations("builder.ai");
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [issues, setIssues] = useState<ReviewIssue[] | null>(null);

  const questions = fields.filter((f) => !isDisplayType(f.type) && f.question.trim());
  // what one review takes (the API's limits); a longer form is reviewed in part
  const sent = questions.slice(0, MAX_REVIEW_QUESTIONS);
  const byKey = new Map(questions.map((f) => [f.key, f]));

  async function review() {
    if (running || questions.length === 0) return;
    setRunning(true);
    try {
      const res = await aiService.reviewForm({
        type: formType,
        language: locale === "ar" ? "Arabic" : "English",
        questions: sent.map((f) => ({
          key: f.key,
          type: f.type,
          question: f.question.trim().slice(0, MAX_QUESTION_CHARS),
          ...(f.options?.length ? { options: f.options.filter((o) => o.trim()) } : {}),
          ...(f.help_text?.trim() ? { help_text: f.help_text.trim().slice(0, MAX_HELP_CHARS) } : {}),
        })),
      });
      setIssues(res.issues);
    } catch (e) {
      if (e instanceof HttpError && e.code === "ai_unavailable") showErrorToast(tai("unavailable", { message: e.message }));
      else if (e instanceof HttpError && e.code === "ai_generation_failed") showErrorToast(tai("generationFailed", { message: e.message }));
      else showErrorToast(e instanceof Error ? e.message : t("failed"));
    } finally {
      setRunning(false);
    }
  }

  return (
    <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center gap-2 px-5 py-3 text-sm font-medium text-foreground hover:bg-accent rounded-lg"
      >
        <SearchCheck className="h-4 w-4 text-primary" />
        <span className="flex-1 text-start">{t("title")}</span>
        <ChevronDown className={["h-4 w-4 text-muted-foreground transition-transform", open ? "rotate-180" : ""].join(" ")} />
      </button>
      {open && (
        <div className="px-5 pb-5 flex flex-col gap-3">
          <p className="text-xs text-muted-foreground">{t("hint")}</p>
          <button
            type="button"
            onClick={() => void review()}
            disabled={running || questions.length === 0}
            className="self-start inline-flex items-center gap-2 px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-50"
          >
            {running ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <SearchCheck className="h-4 w-4" />}
            {running ? t("running") : issues ? t("again") : t("run")}
          </button>
          {issues && questions.length > sent.length && (
            <p className="text-xs text-muted-foreground">{t("firstOnly", { count: sent.length })}</p>
          )}
          {issues && issues.length === 0 && (
            <p className="inline-flex items-center gap-2 text-sm text-foreground">
              <CheckCircle2 className="h-4 w-4 text-primary" />
              {t("none")}
            </p>
          )}
          {issues && issues.length > 0 && (
            <ul className="flex flex-col gap-2" aria-label={t("found", { count: issues.length })}>
              {issues.map((issue, i) => {
                const field = byKey.get(issue.question_key);
                return (
                  <li key={i} className="rounded-md border border-border bg-background p-3 flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={[
                          "text-[11px] font-medium px-2 py-0.5 rounded-full border",
                          issue.severity === "high" ? "border-destructive text-destructive" : "border-border text-muted-foreground",
                        ].join(" ")}
                      >
                        {t(`severity.${issue.severity}`)} · {t(`kind.${issue.kind}`)}
                      </span>
                      {field && (
                        <button
                          type="button"
                          onClick={() => onGoTo(field.id)}
                          className="text-sm font-medium text-foreground hover:underline text-start"
                        >
                          <bdi>{field.question}</bdi>
                        </button>
                      )}
                    </div>
                    <p dir="auto" className="text-sm text-foreground">{issue.message}</p>
                    {issue.suggestion && (
                      <p dir="auto" className="text-sm text-muted-foreground">
                        {t("suggestion")} <bdi className="text-foreground">{issue.suggestion}</bdi>
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
