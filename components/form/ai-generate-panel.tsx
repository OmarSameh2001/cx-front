"use client";

import { useState } from "react";
import { ChevronDown, Loader2, Sparkles } from "lucide-react";
import {
  AI_DEFAULT_MAX_QUESTIONS,
  AI_MAX_QUESTIONS_LIMIT,
  AI_PROMPT_MAX_LENGTH,
  AI_PROMPT_MIN_LENGTH,
  type FormGenerateRequest,
} from "@/dto/ai/form-generate";
import type { FormCreatePayload, FormType } from "@/dto/form/form";
import { AiService } from "@/services/ai/ai";
import { HttpError } from "@/services/http";
import { showErrorToast } from "@/utils/toaster/toaster";
import { useTranslations } from "next-intl";

const aiService = new AiService();

type Props = {
  onDraft: (payload: FormCreatePayload) => void;
};

function errorMessage(e: unknown, t: ReturnType<typeof useTranslations<"builder.ai">>): string {
  if (e instanceof HttpError) {
    if (e.code === "ai_unavailable") return t("unavailable", { message: e.message });
    if (e.code === "ai_generation_failed") return t("generationFailed", { message: e.message });
    return e.message;
  }
  return t("failed");
}

export default function AiGeneratePanel({ onDraft }: Props) {
  const t = useTranslations("builder.ai");
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [type, setType] = useState<FormType | "">("");
  const [language, setLanguage] = useState("");
  const [maxQuestions, setMaxQuestions] = useState<string>(String(AI_DEFAULT_MAX_QUESTIONS));
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const promptLength = prompt.trim().length;
  const parsedMax = maxQuestions.trim() === "" ? null : Number(maxQuestions);
  const maxValid =
    parsedMax == null ||
    (Number.isInteger(parsedMax) && parsedMax >= 1 && parsedMax <= AI_MAX_QUESTIONS_LIMIT);
  const canGenerate =
    !generating &&
    promptLength >= AI_PROMPT_MIN_LENGTH &&
    promptLength <= AI_PROMPT_MAX_LENGTH &&
    maxValid;

  const handleGenerate = async () => {
    if (!canGenerate) return;
    setError(null);
    const req: FormGenerateRequest = {
      prompt: prompt.trim(),
      ...(type && { type }),
      ...(language.trim() && { language: language.trim() }),
      ...(parsedMax != null && { max_questions: parsedMax }),
    };
    setGenerating(true);
    try {
      const draft = await aiService.generateForm(req);
      onDraft(draft);
      setOpen(false);
    } catch (e) {
      const msg = errorMessage(e, t);
      showErrorToast(msg);
      setError(msg);
    } finally {
      setGenerating(false);
    }
  };

  return (
    <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-3 px-6 py-4 text-start transition-colors hover:bg-muted/40"
      >
        <span className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-primary" />
          <span className="text-sm font-medium text-foreground">{t("title")}</span>
        </span>
        <ChevronDown
          className={[
            "h-4 w-4 text-muted-foreground transition-transform",
            open ? "rotate-180" : "",
          ].join(" ")}
        />
      </button>

      {open && (
        <div className="px-6 pb-6 flex flex-col gap-4 border-t border-border pt-4">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
              {t("describe")}
            </span>
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              maxLength={AI_PROMPT_MAX_LENGTH}
              rows={4}
              disabled={generating}
              placeholder={t("promptPlaceholder")}
              className="px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary resize-y disabled:opacity-60"
            />
            <span className="text-xs text-muted-foreground self-end">
              {prompt.length} / {AI_PROMPT_MAX_LENGTH}
            </span>
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                {t("formType")}
              </span>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as FormType | "")}
                disabled={generating}
                className="px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary"
              >
                <option value="">{t("auto")}</option>
                <option value="questionnaire">{t("questionnaire")}</option>
                <option value="exam">{t("exam")}</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                {t("language")}
              </span>
              <input
                type="text"
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                disabled={generating}
                placeholder={t("languagePlaceholder")}
                className="px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                {t("maxQuestions")}
              </span>
              <input
                type="number"
                min={1}
                max={AI_MAX_QUESTIONS_LIMIT}
                value={maxQuestions}
                onChange={(e) => setMaxQuestions(e.target.value)}
                disabled={generating}
                className={[
                  "px-3 py-2 rounded-md border bg-background text-sm text-foreground outline-none focus:border-primary",
                  maxValid ? "border-border" : "border-destructive",
                ].join(" ")}
              />
            </label>
          </div>

          {error && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 text-destructive text-sm px-4 py-2">
              {error}
            </div>
          )}

          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-xs text-muted-foreground">
              {generating
                ? t("generatingHint")
                : t("replaceHint")}
            </span>
            <button
              type="button"
              onClick={handleGenerate}
              disabled={!canGenerate}
              className="flex items-center gap-2 px-5 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:opacity-90 disabled:opacity-50"
            >
              {generating ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              {generating ? t("generating") : t("generate")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
