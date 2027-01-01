"use client";

import Link from "next/link";
import { use, useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, ClipboardList, Loader2, Pause, Pencil, Play, RotateCcw, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useAuth } from "@/app/_providers/auth-provider";
import { EmployeePicker, type PickedEmployee } from "@/components/employee-picker";
import AnswerView from "@/components/form/answer/answer-view";
import { AccountGate } from "@/components/workflow/tasks/account-gate";
import { ProtectedRoute } from "@/components/protection/authentication";
import { LoadingLabel } from "@/components/loading/loading-label";
import { Deadline, useOutcomeLabel, usePerson, useRelative, useWhen } from "@/components/workflow/tasks/task-text";
import { TaskHistoryPanel } from "@/components/workflow/tasks/task-history";
import { TaskWhyPanel } from "@/components/workflow/tasks/task-why";
import { CommentReaders } from "@/components/workflow/tasks/comment-readers";
import type { TaskHistoryEntry, TaskRead } from "@/dto/workflow/task";
import { HttpError } from "@/services/http";
import { SubmissionService } from "@/services/submission/submission";
import { WorkflowTaskService } from "@/services/workflow/tasks";
import {
  showConfirmToast, showErrorToast, showLoadingError, showLoadingSuccess, showLoadingToast, showSuccessToast,
} from "@/utils/toaster/toaster";

const taskService = new WorkflowTaskService();
const submissionService = new SubmissionService();

// the answer is the API's truth: show it and read the task again
const STALE = new Set([
  "workflow_tasks.already_claimed", "workflow_tasks.already_decided", "workflow_tasks.closed",
  "workflow_tasks.own_request", "workflow_tasks.not_found", "workflow_tasks.not_reassignable",
  "workflow_tasks.already_answered",
]);
const PICKER_PERMISSIONS = ["employees:create", "employees:update", "units:create", "units:update"];

type Load = "loading" | "ok" | "missing" | "failed";
type Decision = "approved" | "rejected" | "done";

export default function TaskPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { user } = useAuth();
  const tLoading = useTranslations("tasks");
  // another task or another signed-in person: a fresh screen, nothing carried over
  // loaded once the person is known, and again for another one
  return (
    <ProtectedRoute>
    <AccountGate>
      {user ? (
        <TaskScreen key={`${user.id}:${id}`} id={Number(id)} />
      ) : (
        <div className="flex min-h-screen min-w-0 flex-1 items-center justify-center bg-muted/40 text-sm text-muted-foreground">
          <LoadingLabel label={tLoading("loading")} />
        </div>
      )}
    </AccountGate>
    </ProtectedRoute>
  );
}

function TaskScreen({ id }: { id: number }) {
  const t = useTranslations("tasks");
  const tc = useTranslations("common");
  const { user, isAdmin, permissions } = useAuth();
  const userId = user?.id ?? null;
  const pickerScope = isAdmin || PICKER_PERMISSIONS.some((p) => permissions[p]) ? "organisation" : "units";
  const router = useRouter();
  const person = usePerson();
  const relative = useRelative();
  const when = useWhen();
  const outcomeLabel = useOutcomeLabel();

  const [load, setLoad] = useState<Load>("loading");
  const [task, setTask] = useState<TaskRead | null>(null);
  const [history, setHistory] = useState<TaskHistoryEntry[] | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyFailed, setHistoryFailed] = useState(false);
  const [comment, setComment] = useState("");
  const [commentMissing, setCommentMissing] = useState(false);
  const [busy, setBusy] = useState<Decision | "claim" | "reassign" | "answer" | "clock" | null>(null);
  const [decided, setDecided] = useState(false);
  const [next, setNext] = useState<number | null>(null);
  const [assignee, setAssignee] = useState<PickedEmployee | null>(null);
  const [formId, setFormId] = useState<number | null>(null);
  const [formFailed, setFormFailed] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  // one key per outcome: a repeat sends the same, a changed outcome a new one
  const key = useRef<{ outcome: Decision; value: string } | null>(null);
  const call = useRef(0);

  // nothing of a task stays in memory once it can't be read, or for another user
  const clear = useCallback(() => {
    setTask(null);
    setHistory(null);
    setComment("");
    setCommentMissing(false);
    setDecided(false);
    setNext(null);
    setAssignee(null);
    setFormId(null);
    key.current = null;
  }, []);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const list = await taskService.history(id);
      setHistory(list);
      setHistoryFailed(false);
    } catch (e) {
      setHistory(null);
      if (!(e instanceof HttpError && e.status === 404)) setHistoryFailed(true);
    } finally {
      setHistoryLoading(false);
    }
  }, [id]);

  const reload = useCallback(async () => {
    const mine = ++call.current;
    // not an id any task has
    if (!Number.isSafeInteger(id) || id < 1) {
      clear();
      setLoad("missing");
      return;
    }
    try {
      const read = await taskService.getById(id);
      if (mine !== call.current) return;
      setTask(read);
      setLoad("ok");
      void loadHistory();
    } catch (e) {
      if (mine !== call.current) return;
      clear();
      setLoad(e instanceof HttpError && (e.status === 404 || e.status === 422) ? "missing" : "failed");
    }
  }, [id, loadHistory, clear]);

  useEffect(() => {
    // reading from the API on arrival: state is set once the answer comes
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload();
  }, [reload]);

  // where "change and send again" goes: the form is the response's
  useEffect(() => {
    if (!task?.can_resubmit || task.submission_id == null) return;
    let cancelled = false;
    submissionService
      .getById(task.submission_id)
      .then((s) => { if (!cancelled) setFormId(s.form_id); })
      .catch(() => { if (!cancelled) setFormFailed(true); });
    return () => { cancelled = true; };
  }, [task?.can_resubmit, task?.submission_id]);

  async function afterError(e: unknown) {
    const message = e instanceof Error ? e.message : t("actionFailed");
    showErrorToast(message);
    if (e instanceof HttpError && e.code && STALE.has(e.code)) {
      key.current = null;
      await reload();
    }
  }

  async function findNext() {
    try {
      const page = await taskService.list({ scope: "mine", status: "open", limit: 5 });
      setNext(page.items.find((x) => x.id !== id)?.id ?? null);
    } catch {
      setNext(null);
    }
  }

  async function decide(outcome: Decision) {
    if (!task || busy) return;
    const text = comment.trim();
    if (outcome === "rejected" && task.comment_required_on_reject && !text) {
      setCommentMissing(true);
      box.current?.focus();
      return;
    }
    setCommentMissing(false);
    if (key.current?.outcome !== outcome) key.current = { outcome, value: crypto.randomUUID() };
    setBusy(outcome);
    try {
      const read = await taskService.decide(id, { outcome, comment: text || null, decision_key: key.current.value });
      setTask(read);
      setDecided(true);
      showSuccessToast(t("saved"));
      void loadHistory();
      void findNext();
    } catch (e) {
      // a lost connection keeps the comment and the key: pressing again repeats it
      await afterError(e);
    } finally {
      setBusy(null);
    }
  }

  async function claim() {
    if (!task || busy) return;
    setBusy("claim");
    try {
      setTask(await taskService.claim(id));
      showSuccessToast(t("claimed"));
    } catch (e) {
      await afterError(e);
    } finally {
      setBusy(null);
    }
  }

  // stops the deadline's clock, or starts it again
  async function clock(run: "pause" | "resume") {
    if (!task || busy) return;
    setBusy("clock");
    try {
      setTask(await taskService[run](id));
      showSuccessToast(t(run === "pause" ? "clock.pausedDone" : "clock.resumedDone"));
      void loadHistory();
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("actionFailed"));
      // the task is not as it was shown
      if (e instanceof HttpError && (e.status === 404 || e.status === 409)) await reload();
    } finally {
      setBusy(null);
    }
  }

  // starts the form, or goes on with it, on the page where forms are filled in
  async function answer() {
    if (!task || busy) return;
    setBusy("answer");
    try {
      const { form_id } = await taskService.answer(id);
      // stays busy until the other page is there
      router.push(`/exam/${form_id}?answer=${id}`);
    } catch (e) {
      await afterError(e);
      setBusy(null);
    }
  }

  function reassign() {
    if (!task || !assignee || busy) return;
    const target = assignee;
    showConfirmToast({
      title: t("reassign.confirmTitle"),
      message: t("reassign.confirmBody", { name: target.name }),
      confirmText: t("reassign.confirm"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        setBusy("reassign");
        const toast = showLoadingToast(t("reassign.working"));
        try {
          setTask(await taskService.reassign(id, target.id));
          setAssignee(null);
          showLoadingSuccess(toast, t("reassign.done"));
          void loadHistory();
        } catch (e) {
          showLoadingError(toast, e instanceof Error ? e.message : t("actionFailed"));
          if (e instanceof HttpError && e.code && STALE.has(e.code)) await reload();
        } finally {
          setBusy(null);
        }
      },
    });
  }

  const inbox = (
    <Link
      href="/tasks"
      className="inline-flex items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
    >
      <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
      {t("backToInbox")}
    </Link>
  );

  if (load === "loading") {
    return (
      <div className="flex min-h-screen min-w-0 flex-1 items-center justify-center bg-muted/40 text-sm text-muted-foreground">
        <LoadingLabel label={t("loading")} />
      </div>
    );
  }
  if (load !== "ok" || !task) {
    return (
      <div className="flex min-h-screen min-w-0 flex-1 flex-col items-center justify-center gap-4 bg-muted/40 px-4 text-center">
        <p role="alert" className="text-sm text-foreground">{load === "missing" ? t("notFound") : t("loadFailed")}</p>
        <div className="flex flex-wrap justify-center gap-3">
          {load === "failed" && (
            <button
              type="button"
              onClick={() => { setLoad("loading"); void reload(); }}
              className="rounded-md border border-border bg-background px-4 py-2 text-sm text-foreground transition-colors hover:bg-accent"
            >
              {t("retry")}
            </button>
          )}
          <Link href="/tasks" className="rounded-md border border-border bg-background px-4 py-2 text-sm text-foreground transition-colors hover:bg-accent">
            {t("backToInbox")}
          </Link>
        </div>
      </div>
    );
  }

  const open = task.status === "open";
  const sender = person(task.requester, t("senderUnknown"));
  const forWhom = task.assignee == null ? t(task.assignee_hidden ? "notShown" : "forRole") : task.assignee.id === userId ? t("forMe") : person(task.assignee, "");
  const returnedReason = task.kind === "revision"
    ? [...(history ?? [])].reverse().find((h) => h.outcome === "rejected" && h.comment)?.comment ?? null
    : null;
  const showBar = task.can_decide || task.can_claim;
  const claimHint = t(task.kind === "form" ? "claimHintForm" : "claimHint");
  const required = task.comment_required_on_reject;
  const returns = task.returns_on_reject;

  return (
    <div className="min-h-screen min-w-0 flex-1 bg-muted/40">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 pt-8 pb-4">
        {inbox}

        <header className="flex flex-col gap-2 rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h1 dir="auto" className="min-w-0 break-words text-xl font-semibold text-foreground">{task.title}</h1>
            <span className="shrink-0 rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-muted-foreground">
              {t(`kind.${task.kind}`)}
            </span>
          </div>
          <p dir="auto" className="break-words text-sm text-muted-foreground">
            {[task.workflow_name, task.form_name].filter(Boolean).join(" · ")}
          </p>
          <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
            <div className="flex gap-1"><dt className="text-muted-foreground">{t("from")}:</dt><dd dir="auto" className="text-foreground">{sender}</dd></div>
            {task.opened_at && (
              <div className="flex gap-1">
                <dt className="text-muted-foreground">{t("since")}:</dt><dd className="text-foreground" title={when(task.opened_at)}>{relative(task.opened_at)}</dd>
              </div>
            )}
            <div className="flex gap-1"><dt className="text-muted-foreground">{t("assignedTo")}:</dt><dd dir="auto" className="text-foreground">{forWhom}</dd></div>
            {task.outcome && (
              <div className="flex gap-1">
                <dt className="text-muted-foreground">{t("outcomeLabel")}:</dt>
                <dd className={task.outcome === "rejected" ? "font-medium text-destructive" : "font-medium text-foreground"}>
                  {task.outcome === "rejected" && returns ? t("outcome.returned") : outcomeLabel(task.outcome, task.kind)}{task.decided_at && ` · ${when(task.decided_at)}`}
                </dd>
              </div>
            )}
          </dl>
          {task.on_behalf_of && (
            <p dir="auto" className="break-words text-sm font-medium text-foreground">
              {t("onBehalfOf", { name: person(task.on_behalf_of, "") })}
            </p>
          )}
          {open && <p className="text-sm text-foreground"><Deadline task={task} /></p>}
          {open && (task.can_pause || task.can_resume) && (
            <button
              type="button"
              onClick={() => void clock(task.can_resume ? "resume" : "pause")}
              disabled={busy != null}
              aria-busy={busy === "clock"}
              className="inline-flex items-center justify-center gap-2 self-start rounded-md border border-border bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
            >
              {busy === "clock" ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : task.can_resume ? (
                <Play className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Pause className="h-4 w-4" aria-hidden="true" />
              )}
              {t(task.can_resume ? "clock.resume" : "clock.pause")}
            </button>
          )}
          {task.mode && <p className="text-sm text-muted-foreground">{t(`mode.${task.mode}`)}</p>}
          {task.instructions && (
            <p dir="auto" className="whitespace-pre-line break-words rounded-md bg-muted px-3 py-2 text-sm text-foreground">
              {task.instructions}
            </p>
          )}
          {task.comment && (
            <p dir="auto" className="whitespace-pre-line break-words text-sm text-foreground">
              <span className="text-muted-foreground">{t("yourComment")}: </span>{task.comment}
            </p>
          )}
        </header>

        {decided && (
          <section role="status" className="flex flex-col gap-3 rounded-lg border border-primary/40 bg-primary/10 p-4 text-sm text-foreground">
            <p className="font-medium">
              {t("savedAs", {
                outcome: task.outcome === "rejected" && returns ? t("outcome.returned") : task.outcome ? outcomeLabel(task.outcome, task.kind) : "",
              })} {t("continuesSoon")}
            </p>
            <div className="flex flex-wrap gap-2">
              {next != null && (
                <Link href={`/tasks/${next}`} className="rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground transition-colors hover:bg-primary/90 pointer-coarse:min-h-11">
                  {t("nextTask")}
                </Link>
              )}
              <Link href="/tasks" className="rounded-md border border-border bg-background px-4 py-2 text-foreground transition-colors hover:bg-accent pointer-coarse:min-h-11">
                {t("backToInbox")}
              </Link>
            </div>
            {next == null && <p className="text-muted-foreground">{t("noNextTask")}</p>}
          </section>
        )}
        {!decided && !open && task.status !== "done" && (
          <p role="status" className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
            {t(task.status === "pending" ? "notOpen.pending" : "notOpen.cancelled")}
          </p>
        )}
        {!decided && task.status === "done" && (
          <p role="status" className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
            {t("alreadyDone")}
          </p>
        )}

        {task.kind === "form" && open && !task.can_answer && task.answer_submission_id != null && (
          <p role="status" className="rounded-lg border border-primary/40 bg-primary/10 p-4 text-sm font-medium text-foreground">
            {t("formSent")} {t("continuesSoon")}
          </p>
        )}
        {task.can_answer && (
          <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm">
            <h2 className="text-base font-semibold text-foreground">{t("fillForm.title")}</h2>
            {task.form_step?.form_name && <p dir="auto" className="break-words text-sm text-foreground">{task.form_step.form_name}</p>}
            <p className="text-sm text-muted-foreground">{t("fillForm.hint")}</p>
            <button
              type="button"
              onClick={() => void answer()}
              disabled={busy != null}
              aria-busy={busy === "answer"}
              className="inline-flex items-center justify-center gap-2 self-start rounded-md bg-primary px-5 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
            >
              {busy === "answer" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ClipboardList className="h-4 w-4" aria-hidden="true" />}
              {t(busy === "answer" ? "fillForm.opening" : task.answer_submission_id != null ? "fillForm.continue" : "fillForm.start")}
            </button>
          </section>
        )}

        {task.kind === "revision" && returnedReason && (
          <section className="rounded-lg border border-warning/40 bg-warning/10 p-4 text-sm text-foreground">
            <p className="font-medium">{t("returnedBecause")}</p>
            <p dir="auto" className="mt-1 whitespace-pre-line break-words">{returnedReason}</p>
          </section>
        )}

        <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm">
          <h2 className="text-base font-semibold text-foreground">{t("answers.title")}</h2>
          {task.request == null ? (
            <p className="text-sm text-muted-foreground">{t("answers.hidden")}</p>
          ) : (
            <ul className="flex flex-col gap-4">
              {task.request.answers.map((a) => (
                <li key={a.field_id} className="flex flex-col gap-1">
                  <p dir="auto" className="break-words text-sm font-medium text-foreground">{a.question}</p>
                  <div className="flex flex-wrap items-start gap-x-1 gap-y-2 text-sm">
                    <AnswerView type={a.type} config={a.config} options={a.options} answer={a.answer} label={a.label} />
                  </div>
                </li>
              ))}
              {task.request.answers.length === 0 && <li className="text-sm text-muted-foreground">{t("answers.none")}</li>}
            </ul>
          )}
        </section>

        <TaskWhyPanel why={task.why} kind={task.kind} />
        <TaskHistoryPanel
          entries={history} loading={historyLoading} failed={historyFailed} currentId={task.id} onRetry={() => void loadHistory()}
        />

        {task.can_reassign && (
          <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm">
            <h2 className="text-base font-semibold text-foreground">{t("reassign.title")}</h2>
            <EmployeePicker value={assignee} onChange={setAssignee} scope={pickerScope} placeholder={t("reassign.placeholder")} />
            <button
              type="button"
              onClick={reassign}
              disabled={!assignee || busy != null}
              aria-busy={busy === "reassign"}
              className="inline-flex items-center justify-center gap-2 self-start rounded-md border border-border bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
            >
              {busy === "reassign" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {t("reassign.button")}
            </button>
          </section>
        )}

        {task.can_resubmit && (
          <section className="flex flex-col gap-2 rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm">
            <p className="text-sm text-foreground">{t("resubmitHint")}</p>
            {formFailed ? (
              <p className="text-sm text-destructive">{t("formFailed")}</p>
            ) : formId == null ? (
              <p className="text-sm text-muted-foreground"><LoadingLabel label={t("loading")} /></p>
            ) : (
              <Link
                href={`/exam/${formId}?task=${task.id}`}
                className="inline-flex items-center justify-center gap-2 self-start rounded-md bg-primary px-5 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 pointer-coarse:min-h-11"
              >
                <Pencil className="h-4 w-4" aria-hidden="true" />
                {t("resubmit")}
              </Link>
            )}
          </section>
        )}
      </div>

      {showBar && !decided && (
        <div className="sticky bottom-0 z-10 border-t border-border bg-card text-card-foreground shadow-[0_-2px_8px_rgba(0,0,0,0.06)]">
          <div className="mx-auto flex max-w-3xl flex-col gap-2 px-4 py-3">
            {task.can_decide && task.kind === "approval" && (
              <>
                <label htmlFor="task-comment" className="text-xs text-muted-foreground">
                  {required ? t(returns ? "commentRequiredReturn" : "commentRequired") : t("commentOptional")}
                </label>
                <textarea
                  id="task-comment"
                  ref={box}
                  dir="auto"
                  rows={2}
                  maxLength={2000}
                  value={comment}
                  disabled={busy != null}
                  aria-invalid={commentMissing}
                  aria-describedby={commentMissing ? "task-comment-error task-comment-readers" : "task-comment-readers"}
                  onChange={(e) => { setComment(e.target.value); if (e.target.value.trim()) setCommentMissing(false); }}
                  className="w-full resize-y rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
                <CommentReaders task={task} id="task-comment-readers" />
                {commentMissing && (
                  <p id="task-comment-error" role="alert" className="text-xs text-destructive">{t(returns ? "commentNeededReturn" : "commentNeeded")}</p>
                )}
              </>
            )}
            {task.can_decide && task.kind === "task" && (
              <textarea
                ref={box}
                dir="auto"
                rows={2}
                maxLength={2000}
                aria-label={t("commentOptional")}
                placeholder={t("commentOptional")}
                value={comment}
                disabled={busy != null}
                onChange={(e) => setComment(e.target.value)}
                className="w-full resize-y rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            )}
            <div role="group" aria-label={t("decisionFor", { title: task.title })} className="flex flex-wrap gap-2">
              {task.can_decide && task.kind === "approval" && (
                <>
                  <button
                    type="button"
                    onClick={() => void decide("approved")}
                    disabled={busy != null}
                    aria-busy={busy === "approved"}
                    className="inline-flex flex-1 items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
                  >
                    {busy === "approved" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}
                    {t("approve")}
                  </button>
                  <button
                    type="button"
                    onClick={() => void decide("rejected")}
                    disabled={busy != null}
                    aria-busy={busy === "rejected"}
                    className="inline-flex flex-1 items-center justify-center gap-2 rounded-md border border-destructive px-4 py-2 text-sm font-medium text-destructive transition-colors hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
                  >
                    {busy === "rejected" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <X className="h-4 w-4" aria-hidden="true" />}
                    {t(returns ? "returnToSender" : "reject")}
                  </button>
                </>
              )}
              {task.can_decide && task.kind === "task" && (
                <button
                  type="button"
                  onClick={() => void decide("done")}
                  disabled={busy != null}
                  aria-busy={busy === "done"}
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
                >
                  {busy === "done" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}
                  {t("markDone")}
                </button>
              )}
              {task.can_claim && (
                <button
                  type="button"
                  onClick={() => void claim()}
                  disabled={busy != null}
                  aria-busy={busy === "claim"}
                  title={claimHint}
                  className="inline-flex items-center justify-center gap-2 rounded-md border border-border bg-background px-4 py-2 text-sm text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
                >
                  {busy === "claim" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RotateCcw className="h-4 w-4" aria-hidden="true" />}
                  {t("claim")}
                </button>
              )}
            </div>
            {task.can_decide && task.kind === "approval" && returns && (
              <p className="text-xs text-muted-foreground">{t("returnHint")}</p>
            )}
            {task.can_claim && <p className="text-xs text-muted-foreground">{claimHint}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
