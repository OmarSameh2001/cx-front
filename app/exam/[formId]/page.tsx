"use client";

import { use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, ChevronLeft, ChevronRight, Clock, Loader2 } from "lucide-react";
import { SubmissionService } from "@/services/submission/submission";
import type { FormFieldRead } from "@/dto/form/form";
import type {
  RespondentField,
  RespondentForm,
  SubmissionRead,
} from "@/dto/submission/submission";
import QuestionCard, { questionNumbers } from "@/components/form/answer/question-card";
import { CoverImage, ThemedPage } from "@/components/form/answer/form-theme";
import { MediaScope } from "@/components/form/media/media-context";
import { isDisplayType } from "@/dto/form/form-field";
import { UploadScope } from "@/components/form/answer/upload-context";
import {
  showConfirmToast,
  showErrorToast,
  showSuccessToast,
  showWarningToast,
} from "@/utils/toaster/toaster";
import { firstMissingRequired, isAnswerMissing } from "@/utils/form/branching";
import { orderedSections, walk } from "@/utils/form/logic";
import { useSectionPager } from "@/utils/form/use-section-pager";
import { useNavigationGuard } from "@/app/_providers/navigation-guard-provider";
import ProgressBar from "@/components/form/answer/progress-bar";
import { SubjectPicker } from "@/components/form/answer/subject-picker";
import EndingScreen from "@/components/form/answer/ending-screen";
import { useContentDirection } from "@/components/form/answer/form-language";
import { progressOf } from "@/utils/form/progress";
import { linkParam } from "@/utils/form/respondent-id";
import type { EndingRead } from "@/dto/submission/submission";
import { useTranslations } from "next-intl";
import { translated } from "@/i18n/dynamic";
import { LoadingLabel } from "@/components/loading/loading-label";

const submissionService = new SubmissionService();

const AUTO_SAVE_MS = 15_000;
const NO_FIELDS: RespondentField[] = [];

// AnswerField takes the editor's field shape; a respondent has no grading data
function toAnswerField(f: RespondentField): FormFieldRead {
  return {
    ...f,
    key: f.key ?? String(f.id),
    options: f.options ?? null,
    help_text: f.help_text ?? null,
    right_answer: null,
    score_weight: 0,
  };
}

export default function ExamPage({
  params,
}: {
  params: Promise<{ formId: string }>;
}) {
  const { formId } = use(params);
  const t = useTranslations("exam");
  const tp = useTranslations("publicForm");
  const tc = useTranslations("common");
  const tt = useTranslations("table");
  const router = useRouter();

  // ?edit=<submission id>: change a submitted response (T2.2.11);
  // ?prefill=<token>: a prefilled link (T2.2.7). Read once, in the browser.
  const [link] = useState(() => {
    const edit = Number(linkParam("edit"));
    return { edit: Number.isInteger(edit) && edit > 0 ? edit : null, prefill: linkParam("prefill") };
  });
  const editing = link.edit != null;
  // after submitting: the ending earned (T2.2.2)
  const [finished, setFinished] = useState<{ id: number; ending: EndingRead | null } | null>(null);

  const [form, setForm] = useState<RespondentForm | null>(null);
  const [submission, setSubmission] = useState<SubmissionRead | null>(null);
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [draftSaving, setDraftSaving] = useState(false);
  // the last save failed: the respondent's latest answers aren't stored yet
  const [saveFailed, setSaveFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const { setGuarded } = useNavigationGuard();

  // --- which questions are shown and where the path goes (E2.3) ---
  // cheap enough to work out on every render
  const logicPath = walk({ sections: form?.sections, fields: form?.fields ?? NO_FIELDS }, answers, form?.hidden);

  const dirtyRef = useRef(false);
  const answersRef = useRef<Record<string, unknown>>({});
  answersRef.current = answers;
  const submissionRef = useRef<SubmissionRead | null>(null);
  submissionRef.current = submission;

  // --- bootstrap: load form + start (or resume) session ---
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // start (or resume) first: the questions come with the attempt, and
        // without the correct answers. An edit loads the submitted response.
        const s = link.edit != null
          ? await submissionService.getById(link.edit)
          : await submissionService.start({ form_id: Number(formId), prefill: link.prefill });
        if (cancelled) return;
        if (link.edit != null && (s.form_id !== Number(formId) || !s.editable_until)) {
          setError(t("notEditable"));
          return;
        }
        if (s.status !== "in_progress" && link.edit == null) {
          // already finalized — go view it
          router.replace(`/submissions/${s.id}`);
          return;
        }
        const f = await submissionService.getForm(s.id);
        if (cancelled) return;
        setForm(f);
        setSubmission(s);
        // load existing draft answers via detail (owner sees its own answers
        // when in progress; if not, will be null)
        try {
          const detail = await submissionService.getDetail(s.id);
          if (!cancelled && detail.answers) {
            setAnswers(detail.answers);
          }
        } catch {
          // not fatal — start fresh
        }
      } catch (e) {
        if (!cancelled)
          setError(e instanceof Error ? e.message : t("startFailed"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [formId, router, t, link]);

  // --- live clock for countdown ---
  useEffect(() => {
    if (!submission?.expires_at) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [submission?.expires_at]);

  // --- resync on tab focus (handles laptop sleep) ---
  useEffect(() => {
    function onFocus() {
      const s = submissionRef.current;
      if (!s || s.status !== "in_progress") return;
      submissionService
        .getById(s.id)
        .then((latest) => {
          setSubmission(latest);
          if (latest.status !== "in_progress") {
            showWarningToast(t("nowStatus", { status: translated(tt, `status.${latest.status}`, latest.status) }));
            router.replace(`/submissions/${latest.id}`);
          }
        })
        .catch(() => {
          /* ignore */
        });
    }
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [router, t, tt]);

  // --- block tab close / refresh while in progress ---
  useEffect(() => {
    function onUnload(e: BeforeUnloadEvent) {
      if (submissionRef.current?.status !== "in_progress") return;
      e.preventDefault();
      e.returnValue = "";
    }
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, []);

  const leaveMessage =
    form?.type === "exam" ? t("leaveExam") : t("leaveForm");

  // --- block browser back button while in progress ---
  useEffect(() => {
    if (submission?.status !== "in_progress") return;
    window.history.pushState(null, "", window.location.href);
    function onPopState() {
      window.history.pushState(null, "", window.location.href);
      showWarningToast(leaveMessage);
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [submission?.status, leaveMessage]);

  // --- activate/deactivate the global navigation guard ---
  useEffect(() => {
    const active = submission?.status === "in_progress";
    setGuarded(active);
    return () => setGuarded(false);
  }, [submission?.status, setGuarded]);

  // --- block sidebar / all link navigation while in progress ---
  useEffect(() => {
    if (submission?.status !== "in_progress") return;
    function onLinkClick(e: MouseEvent) {
      const anchor = (e.target as Element).closest("a");
      if (!anchor) return;
      const href = anchor.getAttribute("href");
      if (!href || href === "#" || href === window.location.pathname) return;
      e.preventDefault();
      e.stopPropagation();
      showWarningToast(leaveMessage);
    }
    document.addEventListener("click", onLinkClick, true);
    return () => document.removeEventListener("click", onLinkClick, true);
  }, [submission?.status, leaveMessage]);

  // --- autosave loop ---
  // manual: the Save draft button, which says what happened; the loop is
  // silent unless saving fails, which shows until a save gets through
  const saveDraft = useCallback(async (manual = false) => {
    const s = submissionRef.current;
    if (!s || s.status !== "in_progress") return;
    if (!dirtyRef.current) {
      if (manual) showSuccessToast(t("draftSaved"));
      return;
    }
    dirtyRef.current = false;
    if (manual) setDraftSaving(true);
    try {
      const updated = await submissionService.saveDraft(s.id, {
        answers: answersRef.current,
      });
      setSubmission(updated);
      setSaveFailed(false);
      if (manual) showSuccessToast(t("draftSaved"));
    } catch {
      // mark dirty again so we retry next tick
      dirtyRef.current = true;
      setSaveFailed(true);
      if (manual) showErrorToast(t("draftSaveFailed"));
    } finally {
      if (manual) setDraftSaving(false);
    }
  }, [t]);

  useEffect(() => {
    const id = setInterval(() => {
      void saveDraft();
    }, AUTO_SAVE_MS);
    return () => clearInterval(id);
  }, [saveDraft]);

  const updateAnswer = (fieldId: number, value: unknown) => {
    dirtyRef.current = true;
    setAnswers((prev) => ({ ...prev, [String(fieldId)]: value }));
  };

  // --- auto-submit on expiry ---
  const remainingMs = useMemo(() => {
    if (!submission?.expires_at) return null;
    return new Date(submission.expires_at).getTime() - now;
  }, [submission?.expires_at, now]);

  const submittedRef = useRef(false);
  useEffect(() => {
    if (remainingMs == null) return;
    if (remainingMs > 0) return;
    if (submittedRef.current) return;
    submittedRef.current = true;
    showWarningToast(t("timeUp"));
    doSubmit(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remainingMs]);

  const runSubmit = useCallback(async () => {
    const s = submissionRef.current;
    if (!s || s.status !== "in_progress") return;
    setSubmitting(true);
    try {
      await saveDraft();
      const final = await submissionService.submit(s.id, {
        answers: answersRef.current,
      });
      setSubmission(final);
      submittedRef.current = true;
      showSuccessToast(t("saved"));
      if (final.ending) setFinished({ id: final.id, ending: final.ending });
      else router.replace(`/submissions/${final.id}`);
    } catch (e) {
      submittedRef.current = false;
      showErrorToast(e instanceof Error ? e.message : t("submitFailed"));
    } finally {
      setSubmitting(false);
    }
  }, [router, saveDraft, t]);

  async function saveEdit() {
    const s = submissionRef.current;
    if (!s) return;
    setSubmitting(true);
    try {
      const saved = await submissionService.edit(s.id, { answers: answersRef.current });
      showSuccessToast(t("changesSaved"));
      router.replace(`/submissions/${saved.id}`);
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("submitFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  function doSubmit(auto = false) {
    if (editing) {
      void saveEdit();
      return;
    }
    const s = submissionRef.current;
    if (!s || s.status !== "in_progress") return;
    if (auto) {
      void runSubmit();
      return;
    }
    // exam questions aren't required, so warn about blanks instead of blocking
    const unanswered =
      form?.type === "exam"
        ? form.fields.filter(
            (f) =>
              !isDisplayType(f.type) &&
              logicPath.shown.has(f.id) &&
              isAnswerMissing(answersRef.current[String(f.id)])
          ).length
        : 0;
    showConfirmToast({
      title: unanswered > 0 ? t("confirmUnansweredTitle") : t("confirmTitle"),
      message: unanswered > 0 ? t("confirmUnansweredBody", { count: unanswered }) : t("confirmBody"),
      confirmText: unanswered > 0 ? t("submitAnyway") : t("submit"),
      cancelText: tc("cancel"),
      onConfirm: () => void runSubmit(),
    });
  }

  // --- section pages (questionnaires with sections), following the routes ---
  const paged =
    form?.type === "questionnaire" && (form.sections?.length ?? 0) > 0;
  const pager = useSectionPager(
    paged ? form!.sections! : null,
    logicPath,
    form?.fields ?? NO_FIELDS
  );

  // required answers are checked page by page; only questions shown count
  function missingOn(sectionIds: number[] | null) {
    if (!form) return null;
    const ids = sectionIds && new Set(sectionIds);
    return firstMissingRequired(
      [...form.fields]
        .filter((f) => logicPath.shown.has(f.id))
        .filter((f) => !ids || (f.section_id != null && ids.has(f.section_id)))
        .sort((a, b) => a.order - b.order),
      answers
    );
  }

  function goNext() {
    if (!pager.current) return;
    const missing = missingOn([pager.current.id]);
    if (missing) {
      showErrorToast(t("pleaseAnswer", { question: missing.question }));
      return;
    }
    void saveDraft();
    pager.goNext();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function goBack() {
    pager.goBack();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function handleSubmitClick() {
    if (paged) {
      const missing = missingOn(pager.path);
      if (missing) {
        showErrorToast(t("pleaseAnswer", { question: missing.question }));
        return;
      }
    }
    doSubmit(false);
  }

  if (loading) {
    return (
      <div className="flex-1 min-h-screen bg-muted/40 flex items-center justify-center text-sm text-muted-foreground">
        <LoadingLabel label={tc("loading")} />
      </div>
    );
  }
  if (error || !form || !submission) {
    return (
      <div className="flex-1 min-h-screen bg-muted/40 flex flex-col items-center justify-center gap-4">
        <p className="text-sm text-destructive">{error ?? t("loadFailed")}</p>
        <button
          type="button"
          onClick={() => router.push("/dashboard")}
          className="px-4 py-2 rounded-md border border-border text-sm transition-colors hover:bg-muted/60"
        >
          {t("backToDashboard")}
        </button>
      </div>
    );
  }

  if (finished) {
    return (
      <EndingScreen ending={finished.ending} fallbackTitle={tp("submittedTitle")} fallbackBody={tp("submittedBody")}>
        <button
          type="button"
          onClick={() => router.replace(`/submissions/${finished.id}`)}
          className="px-4 py-2 rounded-md border border-border bg-background text-sm font-medium text-foreground transition-colors hover:bg-muted/60"
        >
          {t("viewResponse")}
        </button>
      </EndingScreen>
    );
  }

  const expired = remainingMs != null && remainingMs <= 0;
  const isExam = form.type === "exam";
  const progress = form.show_progress
    ? progressOf(form.fields, answers, logicPath.shown)
    : null;

  return (
    <MediaScope links={form.media}>
    <ThemedPage theme={form.theme}>
      <div className="max-w-3xl mx-auto px-4 py-8 flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              if (submission.status === "in_progress") {
                showWarningToast(leaveMessage);
                return;
              }
              router.push("/dashboard");
            }}
            className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" />
            {t("back")}
          </button>
          {isExam && remainingMs != null && (
            <CountdownChip remainingMs={remainingMs} />
          )}
        </div>

        <CoverImage theme={form.theme} />
        <header className="rounded-lg bg-card text-card-foreground border border-border border-t-8 border-t-primary shadow-sm p-6">
          <h1 dir="auto" className="text-2xl font-semibold text-foreground">{form.name}</h1>
          {form.description && (
            <p dir="auto" className="text-sm text-muted-foreground mt-2">
              {form.description}
            </p>
          )}
          <div className="flex flex-wrap gap-3 mt-3 text-xs text-muted-foreground">
            <span>{t("attempt", { number: submission.attempt_number })}</span>
            {form.max_attempts != null && (
              <span>{t("maxAttempts", { count: form.max_attempts })}</span>
            )}
            {form.time_limit_minutes != null && (
              <span>{t("timeLimit", { count: form.time_limit_minutes })}</span>
            )}
          </div>
          {editing && <p className="text-xs text-muted-foreground mt-2">{tp("editingResponse")}</p>}
          {form.anonymous && !editing && <p className="text-xs text-muted-foreground mt-2">{tp("anonymousNote")}</p>}
          {form.subject && (
            <div className="mt-3">
              <SubjectPicker submissionId={submission.id} subject={form.subject} readOnly={editing} />
            </div>
          )}
          {progress != null && <div className="mt-3"><ProgressBar value={progress} /></div>}
        </header>

        {/* Enter in a lone input would otherwise submit natively and reload */}
        <form className="flex flex-col gap-4" onSubmit={(e) => e.preventDefault()}>
          <UploadScope value={{ kind: "employee", formId: Number(formId) }}>
            <FormFields
              form={form}
              answers={answers}
              disabled={expired || submitting}
              onAnswer={updateAnswer}
              shown={logicPath.shown}
              onlySectionId={paged ? pager.current?.id : undefined}
              startNumber={pager.questionsBefore}
            />
          </UploadScope>
        </form>

        {saveFailed && (
          <p role="status" className="rounded-md border border-warning/40 bg-warning/10 px-4 py-2 text-sm text-foreground">
            {t("notSaved")}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2 pb-10">
          {paged && pager.canGoBack && (
            <button
              type="button"
              onClick={goBack}
              disabled={submitting}
              className="inline-flex items-center gap-1 pointer-coarse:min-h-11 px-4 py-2 rounded-md border border-border bg-background text-sm font-medium text-foreground hover:bg-muted/60 disabled:opacity-50"
            >
              <ChevronLeft className="h-4 w-4 rtl:-scale-x-100" />
              {t("previous")}
            </button>
          )}
          <div className="flex flex-wrap gap-2 ms-auto">
            {!editing && (
            <button
              type="button"
              onClick={() => void saveDraft(true)}
              disabled={submitting || draftSaving}
              aria-busy={draftSaving}
              className="inline-flex items-center gap-2 pointer-coarse:min-h-11 px-4 py-2 rounded-md border border-border bg-background text-sm font-medium text-foreground transition-colors hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {draftSaving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {draftSaving ? t("savingDraft") : t("saveDraft")}
            </button>
            )}
            {paged && !pager.isLast ? (
              <button
                type="button"
                onClick={goNext}
                disabled={submitting}
                className="inline-flex items-center gap-1 pointer-coarse:min-h-11 px-5 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                {t("next")}
                <ChevronRight className="h-4 w-4 rtl:-scale-x-100" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSubmitClick}
                disabled={submitting || expired}
                aria-busy={submitting}
                className="inline-flex items-center gap-2 pointer-coarse:min-h-11 px-5 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {submitting ? t("submitting") : editing ? tp("saveChanges") : t("submit")}
              </button>
            )}
          </div>
        </div>
      </div>
    </ThemedPage>
    </MediaScope>
  );
}

function FormFields({
  form,
  answers,
  disabled,
  onAnswer,
  shown,
  onlySectionId,
  startNumber = 0,
}: {
  form: RespondentForm;
  answers: Record<string, unknown>;
  disabled: boolean;
  onAnswer: (fieldId: number, value: unknown) => void;
  /** The questions the form's logic shows; the rest aren't rendered. */
  shown: Set<number>;
  /** Render just this section (paged questionnaires). */
  onlySectionId?: number;
  /** Questions answered on earlier pages of the path, for numbering. */
  startNumber?: number;
}) {
  const dir = useContentDirection();
  const sections = orderedSections(form.sections ?? []);
  const hasSections = sections.length > 0;

  const sortedFields = form.fields.filter((f) => shown.has(f.id)).sort((a, b) => a.order - b.order);

  // Build global question numbers preserving section order; a single page
  // continues from the questions already seen on the path. Display blocks
  // aren't numbered.
  const fieldNumber =
    onlySectionId != null
      ? questionNumbers(sortedFields.filter((f) => f.section_id === onlySectionId), startNumber)
      : questionNumbers(
          hasSections
            ? sections.flatMap((section) => sortedFields.filter((sf) => sf.section_id === section.id))
            : sortedFields
        );

  if (!hasSections) {
    return (
      <>
        {sortedFields.map((field) => (
          <FieldAnswerCard
            key={field.id}
            field={field}
            num={fieldNumber.get(field.id)}
            answers={answers}
            disabled={disabled}
            onAnswer={onAnswer}
          />
        ))}
      </>
    );
  }

  const pages =
    onlySectionId != null
      ? sections.filter((s) => s.id === onlySectionId)
      : sections;

  return (
    <>
      {pages.map((section) => {
        const sFields = sortedFields.filter((f) => f.section_id === section.id);
        return (
          <div key={section.id} className="flex flex-col gap-4">
            <div className="rounded-lg bg-card text-card-foreground border border-border border-s-4 border-s-primary shadow-sm p-5">
              <h2 dir={dir} className="text-base font-semibold text-foreground">
                {section.title}
              </h2>
              {section.description && (
                <p dir={dir} className="text-sm text-muted-foreground mt-1">
                  {section.description}
                </p>
              )}
            </div>
            {sFields.map((field) => (
              <FieldAnswerCard
                key={field.id}
                field={field}
                num={fieldNumber.get(field.id)}
                answers={answers}
                disabled={disabled}
                onAnswer={onAnswer}
              />
            ))}
          </div>
        );
      })}
    </>
  );
}

function FieldAnswerCard({
  field,
  num,
  answers,
  disabled,
  onAnswer,
}: {
  field: RespondentField;
  num?: number;
  answers: Record<string, unknown>;
  disabled: boolean;
  onAnswer: (fieldId: number, value: unknown) => void;
}) {
  return (
    <QuestionCard
      field={toAnswerField(field)}
      num={num}
      value={answers[String(field.id)]}
      onChange={(v) => onAnswer(field.id, v)}
      disabled={disabled}
    />
  );
}

function CountdownChip({ remainingMs }: { remainingMs: number }) {
  const t = useTranslations("exam");
  const ms = Math.max(0, remainingMs);
  const totalSec = Math.floor(ms / 1000);
  const mm = String(Math.floor(totalSec / 60)).padStart(2, "0");
  const ss = String(totalSec % 60).padStart(2, "0");
  const danger = ms <= 60_000;
  return (
    <span
      dir="ltr"
      role="timer"
      aria-label={t("timeLeft")}
      className={[
        "inline-flex items-center gap-1 text-sm font-mono px-3 py-1 rounded-full border",
        danger
          ? "bg-destructive/10 text-destructive border-destructive/40"
          : "bg-muted text-foreground border-border",
      ].join(" ")}
    >
      <Clock className="h-4 w-4" />
      {mm}:{ss}
    </span>
  );
}
