"use client";

import { use, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, ChevronLeft, ChevronRight, Clock, Loader2 } from "lucide-react";
import { SubmissionService } from "@/services/submission/submission";
import { useAuth } from "@/app/_providers/auth-provider";
import { AccountChangedNotice, AccountWatch } from "@/components/workflow/tasks/account-gate";
import { WorkflowTaskService } from "@/services/workflow/tasks";
import type { FormFieldRead } from "@/dto/form/form";
import type { TaskRead } from "@/dto/workflow/task";
import type {
  RespondentField,
  RespondentForm,
  SubmissionRead,
} from "@/dto/submission/submission";
import QuestionCard, { questionNumbers } from "@/components/form/answer/question-card";
import { BrandBar, CoverImage, ThemedPage } from "@/components/form/answer/form-theme";
import { MediaScope } from "@/components/form/media/media-context";
import { isDisplayType } from "@/dto/form/form-field";
import { UploadScope } from "@/components/form/answer/upload-context";
import { AnswersScope } from "@/components/form/answer/answers-context";
import {
  showConfirmToast,
  showErrorToast,
  showSuccessToast,
  showWarningToast,
} from "@/utils/toaster/toaster";
import { HttpError } from "@/services/http";
import { isAnswerMissing } from "@/utils/form/branching";
import { validAnswers, type AnswerProblem } from "@/utils/form/answer-check";
import { useAnswerCheck } from "@/utils/form/use-answer-check";
import { orderedSections, walk } from "@/utils/form/logic";
import { useSectionPager } from "@/utils/form/use-section-pager";
import { useQuestionSteps } from "@/utils/form/use-question-steps";
import { firstProblem, showQuestion } from "@/utils/form/answer-check";
import { useNavigationGuard } from "@/app/_providers/navigation-guard-provider";
import ProgressBar from "@/components/form/answer/progress-bar";
import { SubjectPicker } from "@/components/form/answer/subject-picker";
import EndingScreen from "@/components/form/answer/ending-screen";
import { useContentDirection } from "@/components/form/answer/form-language";
import { progressOf } from "@/utils/form/progress";
import type { EndingRead } from "@/dto/submission/submission";
import { useLocale, useTranslations } from "next-intl";
import { translated } from "@/i18n/dynamic";
import { LoadingLabel } from "@/components/loading/loading-label";

const submissionService = new SubmissionService();
const taskService = new WorkflowTaskService();

const AUTO_SAVE_MS = 15_000;
// when sending a timed attempt fails as its time runs out, how soon to try again
const AUTO_SUBMIT_RETRY_MS = 5_000;
// the attempt is closed on the server: trying again can't help
const ATTEMPT_OVER = new Set(["submissions.expired", "submissions.locked", "submissions.draft_expired"]);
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
  const tf = useTranslations("forms");
  const locale = useLocale();
  const router = useRouter();

  // ?edit=<submission id>: change a submitted response (T2.2.11);
  // ?task=<task id>: change a response that a workflow returned to its sender
  // and send it again (E3.7), like ?edit but through the task;
  // ?answer=<task id>: fill in the form a workflow asks for (T4.1.5). Only its
  // start and where it leads to afterwards differ from any other attempt;
  // ?prefill=<token>: a prefilled link (T2.2.7). Read once, through the
  // router: coming from another page of the app, the browser's own address
  // is still that page's when this one first renders.
  const searchParams = useSearchParams();
  const [link] = useState(() => {
    const edit = Number(searchParams.get("edit"));
    const task = Number(searchParams.get("task"));
    const answer = Number(searchParams.get("answer"));
    const isId = (id: number) => Number.isInteger(id) && id > 0;
    return {
      edit: isId(edit) ? edit : null,
      task: isId(task) ? task : null,
      // changing a response that is there comes first
      answer: isId(answer) && !isId(edit) && !isId(task) ? answer : null,
      prefill: searchParams.get("prefill"),
    };
  });
  // a returned response is changed like an edited one: no draft, consent or timer
  const editing = link.edit != null || link.task != null;
  // where an attempt leads once it is over: the task that asked for it, or the response
  const { answer: askedBy } = link;
  const whenDone = useCallback((id: number) => (askedBy != null ? `/tasks/${askedBy}` : `/submissions/${id}`), [askedBy]);
  // why the workflow returned it, from the history of the task
  const [returnReason, setReturnReason] = useState<string | null>(null);
  // what was last sent, and its key: a repeat of the same answers (after a
  // lost connection) sends the same key; changed answers get a new one
  const resubmitSent = useRef<{ body: string; key: string } | null>(null);
  // another person signed in from another tab: nothing of the task stays
  const { user } = useAuth();
  const [accountChanged, setAccountChanged] = useState(false);
  // the loading effect must not depend on the language: reloading would lose
  // what was typed. Its messages are worded when they are needed.
  const failWith = useEffectEvent((key: "notReturned" | "notEditable" | "startFailed", e?: unknown) =>
    setError(e instanceof Error ? e.message : t(key))
  );
  // after submitting: the ending earned (T2.2.2)
  const [finished, setFinished] = useState<{ id: number; ending: EndingRead | null } | null>(null);

  const [loadedForm, setForm] = useState<RespondentForm | null>(null);
  const [submission, setSubmission] = useState<SubmissionRead | null>(null);
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // the consent notice's tick box (T2.11.10)
  const [consent, setConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [draftSaving, setDraftSaving] = useState(false);
  // the last save failed: the respondent's latest answers aren't stored yet
  const [saveFailed, setSaveFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const { setGuarded } = useNavigationGuard();

  // --- which questions are shown and where the path goes (E2.3) ---
  // cheap enough to work out on every render
  const logicPath = walk(
    { type: loadedForm?.type, sections: loadedForm?.sections, fields: loadedForm?.fields ?? NO_FIELDS },
    answers,
    loadedForm?.hidden,
    loadedForm?.respondent
  );
  // the form as answered: a question a `required_if` rule holds for is required (T2.11.14);
  // exams have no required questions, so no rule makes one. Keyed by the ids, as
  // logicPath is made anew on every render.
  const requiredNow = [...logicPath.required].join(",");
  const form = useMemo(
    () => {
      if (!loadedForm) return null;
      const ids = new Set(requiredNow ? requiredNow.split(",").map(Number) : []);
      return {
        ...loadedForm,
        fields: loadedForm.fields.map((f) => (!f.is_required && ids.has(f.id) ? { ...f, is_required: true } : f)),
      };
    },
    [loadedForm, requiredNow]
  );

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
        // a returned response: the task says which response, and may say no
        let returned: TaskRead | null = null;
        if (link.task != null) {
          returned = await taskService.getById(link.task);
          if (!returned.can_resubmit || returned.submission_id == null) {
            if (!cancelled) failWith("notReturned");
            return;
          }
        }
        let attempt: number | null = null;
        if (link.answer != null) {
          const asked = await taskService.getById(link.answer);
          if (cancelled) return;
          if (!asked.can_answer || asked.answer_submission_id == null || asked.form_step?.form_id !== Number(formId)) {
            // Sent already, not this one's to fill in, or no attempt under way:
            // a new one, which may be timed, starts only from the task's button
            router.replace(whenDone(0));
            return;
          }
          attempt = asked.answer_submission_id;
        }
        const s = returned
          ? await submissionService.getById(returned.submission_id!)
          : link.edit != null || attempt != null
            ? await submissionService.getById((link.edit ?? attempt)!)
            : await submissionService.start({ form_id: Number(formId), prefill: link.prefill });
        if (cancelled) return;
        if (returned && s.form_id !== Number(formId)) {
          failWith("notReturned");
          return;
        }
        if (link.edit != null && (s.form_id !== Number(formId) || !s.editable_until)) {
          failWith("notEditable");
          return;
        }
        if (s.status !== "in_progress" && link.edit == null && link.task == null) {
          // already finalized — go view it
          router.replace(whenDone(s.id));
          return;
        }
        const f = link.task != null ? await taskService.form(link.task) : await submissionService.getForm(s.id);
        if (cancelled) return;
        if (link.task != null) {
          // the reason is a comfort: the page works without it
          const history = await taskService.history(link.task).catch(() => []);
          const rejected = history.filter((h) => h.outcome === "rejected" && h.comment);
          if (!cancelled) setReturnReason(rejected.length ? rejected[rejected.length - 1].comment : null);
        }
        if (cancelled) return;
        setForm(f);
        setSubmission(s);
        // what was saved so far, or the answers a prefilled link starts with
        setAnswers(f.answers ?? {});
      } catch (e) {
        if (!cancelled) failWith("startFailed", e);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [formId, router, link, whenDone]);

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
            router.replace(whenDone(latest.id));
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
  }, [router, t, tt, whenDone]);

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
    // a cleared answer is null, not missing: the server adds what it's sent to
    // the saved draft, and would keep the old answer
    setAnswers((prev) => ({ ...prev, [String(fieldId)]: value === undefined ? null : value }));
  };

  // --- auto-submit on expiry ---
  const remainingMs = useMemo(() => {
    if (!submission?.expires_at) return null;
    return new Date(submission.expires_at).getTime() - now;
  }, [submission?.expires_at, now]);

  const submittedRef = useRef(false);
  const autoSubmit = useRef({ told: false, nextAt: 0 });
  useEffect(() => {
    if (remainingMs == null || remainingMs > 0) return;
    // sent, being sent, or waiting a moment before the next try
    if (submittedRef.current || Date.now() < autoSubmit.current.nextAt) return;
    submittedRef.current = true;
    autoSubmit.current.nextAt = Date.now() + AUTO_SUBMIT_RETRY_MS;
    if (!autoSubmit.current.told) {
      autoSubmit.current.told = true;
      showWarningToast(t("timeUp"));
    }
    doSubmit(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remainingMs]);

  const runSubmit = useCallback(async (auto = false) => {
    const s = submissionRef.current;
    if (!s || s.status !== "in_progress") return;
    setSubmitting(true);
    try {
      if (!auto) await saveDraft();
      // when time runs out, a half-typed answer is left out rather than
      // losing the whole attempt to it
      const sent = auto ? validAnswers(form?.fields ?? NO_FIELDS, answersRef.current) : answersRef.current;
      const final = await submissionService.submit(s.id, {
        answers: sent,
        consent: form?.consent ? consent : undefined,
        locale,
      });
      setSubmission(final);
      submittedRef.current = true;
      showSuccessToast(t("saved"));
      if (final.ending) setFinished({ id: final.id, ending: final.ending });
      else router.replace(whenDone(final.id));
    } catch (e) {
      submittedRef.current = false;
      if (e instanceof HttpError && e.code && ATTEMPT_OVER.has(e.code)) {
        // over on the server: show how it ended
        submittedRef.current = true;
        setSubmission({ ...s, status: "expired" });
        showErrorToast(e.message);
        router.replace(whenDone(s.id));
        return;
      }
      // while time-up tries repeat, the notice on the page says so
      if (auto) setSaveFailed(true);
      else showErrorToast(e instanceof Error ? e.message : t("submitFailed"));
    } finally {
      setSubmitting(false);
    }
  }, [form, router, saveDraft, t, consent, locale, whenDone]);

  async function saveEdit() {
    const s = submissionRef.current;
    if (!s) return;
    setSubmitting(true);
    try {
      if (link.task != null) {
        const body = JSON.stringify(answersRef.current);
        if (resubmitSent.current?.body !== body) resubmitSent.current = { body, key: crypto.randomUUID() };
        try {
          await taskService.resubmit(link.task, { answers: answersRef.current, decision_key: resubmitSent.current.key });
        } catch (e) {
          if (e instanceof HttpError && e.code === "workflow_tasks.already_decided") {
            // it was sent already (the answer was lost): say so and show the task
            showWarningToast(e.message);
            router.replace(`/tasks/${link.task}`);
            return;
          }
          throw e;
        }
        showSuccessToast(t("returnedSent"));
        router.replace(`/tasks/${link.task}`);
        return;
      }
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
      void runSubmit(true);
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
      message:
        unanswered > 0
          ? t("confirmUnansweredBody", { count: unanswered })
          : t(form?.edit_window_minutes ? "confirmBodyEditable" : "confirmBody"),
      confirmText: unanswered > 0 ? t("submitAnyway") : t("submit"),
      cancelText: tc("cancel"),
      onConfirm: () => void runSubmit(),
    });
  }

  // --- section pages (questionnaires with sections, and exams that route
  // between theirs, T2.10.23), following the routes ---
  const paged =
    (form?.sections?.length ?? 0) > 0 &&
    (form?.type === "questionnaire" || (form?.sections ?? []).some((s) => (s.routes?.length ?? 0) > 0));
  const pager = useSectionPager(
    paged ? form!.sections! : null,
    logicPath,
    form?.fields ?? NO_FIELDS
  );

  const { check, problemOf } = useAnswerCheck<RespondentField>();

  // one question per screen (T2.10.12), along the path, sections or not
  const onePerScreen = form?.layout === "one_per_screen";
  const steps = useQuestionSteps(form?.fields ?? NO_FIELDS, (form?.sections?.length ?? 0) > 0, logicPath);

  // answers are checked page by page; only questions shown count. Without
  // pages, sections follow each other in their order.
  function answersOk(sectionIds: number[] | null) {
    if (!form) return false;
    const order = sectionIds ?? orderedSections(form.sections ?? []).map((s) => s.id);
    const page = (f: RespondentField) => (f.section_id != null ? order.indexOf(f.section_id) : 0);
    const asked = form.fields
      .filter((f) => logicPath.shown.has(f.id) && (!sectionIds || (f.section_id != null && page(f) >= 0)))
      .sort((a, b) => page(a) - page(b) || a.order - b.order);
    if (onePerScreen) {
      // to the screen of the first question to fix
      const found = firstProblem(asked, answers);
      if (found) steps.goToField(found.field.id);
      return check(asked, answers);
    }
    return check(asked, answers, sectionIds ? pager.goTo : undefined);
  }

  // one question per screen: Next checks the question on it, keeps the
  // answers, then moves on
  function nextScreen() {
    const current = steps.step.question;
    if (current && !check([current], answers)) return;
    void saveDraft();
    steps.next();
    const next = steps.steps[steps.index + 1]?.question;
    if (next) showQuestion(next.id);
  }

  function previousScreen() {
    steps.back();
    const before = steps.steps[steps.index - 1]?.question;
    if (before) showQuestion(before.id);
  }

  function goNext() {
    if (!pager.current) return;
    if (!answersOk([pager.current.id])) return;
    void saveDraft();
    pager.goNext();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function goBack() {
    pager.goBack();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function handleSubmitClick() {
    // one question per screen goes through the whole path, not page by page
    if (!answersOk(paged ? (onePerScreen ? logicPath.sections ?? [] : pager.path) : null)) return;
    if (!editing && form?.consent?.required && !consent) {
      showErrorToast(tf("consentNeeded"));
      return;
    }
    doSubmit(false);
  }

  if (accountChanged) return <AccountChangedNotice />;
  if (loading) {
    return (
      <div className="flex-1 min-w-0 min-h-screen bg-muted/40 flex items-center justify-center text-sm text-muted-foreground">
        <LoadingLabel label={tc("loading")} />
      </div>
    );
  }
  if (error || !form || !submission) {
    return (
      <div className="flex-1 min-w-0 min-h-screen bg-muted/40 flex flex-col items-center justify-center gap-4">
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
          onClick={() => router.replace(whenDone(finished.id))}
          className="px-4 py-2 rounded-md border border-border bg-background text-sm font-medium text-foreground transition-colors hover:bg-muted/60"
        >
          {t(askedBy != null ? "backToTask" : "viewResponse")}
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
    {(link.task ?? askedBy) != null && user && <AccountWatch key={user.id} userId={user.id} onChange={setAccountChanged} />}
    <ThemedPage theme={form.theme} brand={form.brand}>
      <div className="max-w-3xl mx-auto px-4 py-8 flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              if (submission.status === "in_progress") {
                showWarningToast(leaveMessage);
                return;
              }
              const task = link.task ?? askedBy;
              router.push(task != null ? `/tasks/${task}` : "/dashboard");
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

        <BrandBar brand={form.brand} />
        <CoverImage theme={form.theme} />
        <header className="rounded-lg bg-card text-card-foreground border border-border border-t-8 border-t-primary shadow-sm p-6">
          <h1 dir="auto" className="break-words text-2xl font-semibold text-foreground">{form.name}</h1>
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
          {link.task != null && (
            <div role="note" className="mt-3 rounded-md border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-foreground">
              <p className="font-medium">{t("returnedTitle")}</p>
              {returnReason && <p dir="auto" className="mt-1 whitespace-pre-line break-words">{returnReason}</p>}
            </div>
          )}
          {editing && link.task == null && <p className="text-xs text-muted-foreground mt-2">{tp("editingResponse")}</p>}
          {form.anonymous && !editing && <p className="text-xs text-muted-foreground mt-2">{tp("anonymousNote")}</p>}
          {form.email_receipt && !form.anonymous && !editing && (
            <p className="text-xs text-muted-foreground mt-2">{tf("emailReceiptNote")}</p>
          )}
          {form.subject && (
            <div className="mt-3">
              <SubjectPicker submissionId={submission.id} subject={form.subject} readOnly={editing} />
            </div>
          )}
          {progress != null && <div className="mt-3"><ProgressBar value={progress} /></div>}
        </header>

        {form.consent && !editing && (
          <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5">
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                data-testid="consent-box"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                disabled={submitting}
                className="h-4 w-4 mt-0.5 accent-primary"
              />
              <span dir="auto" className="text-sm text-foreground whitespace-pre-line">
                {form.consent.text}
              </span>
            </label>
          </section>
        )}

        {/* Enter in a lone input would otherwise submit natively and reload */}
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            // one question per screen: Enter goes on, except in a long answer
            const target = e.target as HTMLElement;
            if (!onePerScreen || e.key !== "Enter" || target.tagName === "TEXTAREA" || target.tagName === "BUTTON") return;
            e.preventDefault();
            if (!steps.isLast) nextScreen();
          }}
        >
          <UploadScope value={{ kind: "employee", formId: Number(formId) }}>
            <AnswersScope fields={form.fields} answers={answers}>
            {onePerScreen ? (
              [...steps.step.before, ...(steps.step.question ? [steps.step.question] : []), ...steps.step.after].map((field) => (
                <QuestionCard
                  key={field.id}
                  field={toAnswerField(field)}
                  num={field === steps.step.question ? steps.index + 1 : undefined}
                  value={answers[String(field.id)]}
                  onChange={(v) => updateAnswer(field.id, v)}
                  disabled={expired || submitting}
                  problem={problemOf(field, answers[String(field.id)])}
                />
              ))
            ) : (
              <FormFields
                form={form}
                answers={answers}
                disabled={expired || submitting}
                onAnswer={updateAnswer}
                problemOf={problemOf}
                shown={logicPath.shown}
                onlySectionId={paged ? pager.current?.id : undefined}
                startNumber={pager.questionsBefore}
              />
            )}
          </AnswersScope>
          </UploadScope>
        </form>

        {saveFailed && (
          <p role="status" className="rounded-md border border-warning/40 bg-warning/10 px-4 py-2 text-sm text-foreground">
            {t("notSaved")}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2 pb-10">
          {onePerScreen && !steps.isFirst && (
            <button
              type="button"
              onClick={previousScreen}
              disabled={submitting}
              className="inline-flex items-center gap-1 pointer-coarse:min-h-11 px-4 py-2 rounded-md border border-border bg-background text-sm font-medium text-foreground hover:bg-muted/60 disabled:opacity-50"
            >
              <ChevronLeft className="h-4 w-4 rtl:-scale-x-100" />
              {t("previous")}
            </button>
          )}
          {!onePerScreen && paged && pager.canGoBack && (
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
            {onePerScreen && !steps.isLast ? (
              <button
                type="button"
                onClick={nextScreen}
                disabled={submitting}
                className="inline-flex items-center gap-1 pointer-coarse:min-h-11 px-5 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                {t("next")}
                <ChevronRight className="h-4 w-4 rtl:-scale-x-100" />
              </button>
            ) : !onePerScreen && paged && !pager.isLast ? (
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
  problemOf,
  shown,
  onlySectionId,
  startNumber = 0,
}: {
  form: RespondentForm;
  answers: Record<string, unknown>;
  disabled: boolean;
  onAnswer: (fieldId: number, value: unknown) => void;
  /** What's wrong with an answer, once it has been checked. */
  problemOf: (field: RespondentField, value: unknown) => AnswerProblem | null;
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
            problem={problemOf(field, answers[String(field.id)])}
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
                problem={problemOf(field, answers[String(field.id)])}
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
  problem,
}: {
  field: RespondentField;
  num?: number;
  answers: Record<string, unknown>;
  disabled: boolean;
  onAnswer: (fieldId: number, value: unknown) => void;
  problem: AnswerProblem | null;
}) {
  return (
    <QuestionCard
      field={toAnswerField(field)}
      num={num}
      value={answers[String(field.id)]}
      onChange={(v) => onAnswer(field.id, v)}
      disabled={disabled}
      problem={problem}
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
