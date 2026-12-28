"use client";

// A finished response's review (T2.10.13): put it in review, approve it or
// reject it (with a reason), reopen it; who reviews it and by when. Its
// history is the response's change log. For the form's reviewers only, and on
// one's own response it only says that somebody else has to review it.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle2, ClipboardCheck, Loader2, RotateCcw, XCircle } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { EmployeePicker, type PickedEmployee } from "@/components/employee-picker";
import { RecordHistory } from "@/components/audit/record-history";
import type { ReviewRead, ReviewStatus, ReviewUpdate } from "@/dto/submission/submission";
import { formatLocale } from "@/i18n/dynamic";
import { HttpError } from "@/services/http";
import { SubmissionService } from "@/services/submission/submission";
import { showErrorToast, showSuccessToast } from "@/utils/toaster/toaster";

const submissionService = new SubmissionService();

const inputCls =
  "w-full px-3 py-2 rounded-md border border-border bg-background outline-none focus:border-primary text-sm text-foreground disabled:opacity-60";

// a datetime-local value (the reader's own clock) from an ISO time, and back
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const fromLocalInput = (value: string): string | null => (value ? new Date(value).toISOString() : null);

export default function ReviewPanel({ submissionId, own = false }: { submissionId: number; own?: boolean }) {
  const t = useTranslations("submissions.review");
  const locale = useLocale();
  const [review, setReview] = useState<ReviewRead | null>(null);
  // an employee sent it, whom it names: they are told why it is rejected
  const [senderReads, setSenderReads] = useState(false);
  const [assignee, setAssignee] = useState<PickedEmployee | null>(null);
  const [due, setDue] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [historyKey, setHistoryKey] = useState(0);

  const show = useCallback((r: ReviewRead) => {
    setReview(r);
    setAssignee(r.assignee_id ? { id: r.assignee_id, name: r.assignee_name ?? "" } : null);
    setDue(toLocalInput(r.due_at));
  }, []);

  useEffect(() => {
    let cancelled = false;
    submissionService
      .getById(submissionId)
      .then((s) => {
        if (cancelled || !s.review) return;
        show(s.review);
        setSenderReads(s.user_id != null && !s.anonymous);
      })
      .catch(() => {
        // the rest of the page says what went wrong
      });
    return () => {
      cancelled = true;
    };
  }, [submissionId, show]);

  if (!review) return null;

  async function send(action: string, payload: ReviewUpdate) {
    setBusy(action);
    try {
      const saved = await submissionService.changeReview(submissionId, payload);
      if (saved.review) show(saved.review);
      setReason("");
      setHistoryKey((k) => k + 1);
      showSuccessToast(t("saved"));
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("failed"));
      // a workflow took it since the page was opened: the buttons go
      if (e instanceof HttpError && e.code === "submissions.review_by_workflow") {
        setReview((r) => r && { ...r, by_workflow: true });
      }
    } finally {
      setBusy(null);
    }
  }

  const status = review.status;
  // the reason of a rejection, never why it was reopened
  const senderToldWhy = status === "in_review" && senderReads;
  const move = (to: ReviewStatus, needsReason = false) => {
    if (needsReason && !reason.trim()) {
      showErrorToast(t("reasonNeeded"));
      return;
    }
    void send(to, { status: to, ...(reason.trim() ? { reason: reason.trim() } : {}) });
  };
  const dueText = review.due_at
    ? new Intl.DateTimeFormat(formatLocale(locale), { dateStyle: "medium", timeStyle: "short" }).format(new Date(review.due_at))
    : null;
  const button =
    "inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-sm font-medium transition-colors disabled:opacity-50";

  return (
    <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5 flex flex-col gap-4" aria-labelledby="review-title">
      <div className="flex flex-wrap items-center gap-2">
        <ClipboardCheck className="h-4 w-4 text-primary" aria-hidden="true" />
        <h2 id="review-title" className="text-sm font-semibold text-foreground">{t("title")}</h2>
        <span className="text-xs px-2 py-0.5 rounded-full border border-border bg-muted text-foreground">
          {status ? t(`status.${status}`) : t("status.none")}
        </span>
        {!own && review.overdue && <span className="text-xs px-2 py-0.5 rounded-full border border-destructive text-destructive">{t("overdue")}</span>}
        {!own && dueText && <span className="text-xs text-muted-foreground">{t("dueOn", { date: dueText })}</span>}
      </div>
      {own ? (
        <p className="text-sm text-muted-foreground">{t("ownResponse")}</p>
      ) : (
      <>
      {review.reason && (
        <p className="text-sm text-foreground border-s-2 border-border ps-3">
          <span className="text-muted-foreground">{t("reasonLabel")} </span>
          <bdi>{review.reason}</bdi>
        </p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span id="review-assignee">{t("assignee")}</span>
          <EmployeePicker value={assignee} onChange={setAssignee} placeholder={t("assigneePlaceholder")} id="review-assignee-picker" />
        </div>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          {t("due")}
          <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} className={inputCls} />
        </label>
      </div>
      <button
        type="button"
        onClick={() => void send("details", { assignee_id: assignee?.id ?? null, due_at: fromLocalInput(due) })}
        disabled={!!busy}
        className={`${button} self-start border border-border bg-background text-foreground hover:bg-accent`}
      >
        {busy === "details" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        {busy === "details" ? t("saving") : t("saveDetails")}
      </button>

      {review.by_workflow ? (
        <p className="rounded-md border border-border bg-muted px-3 py-2 text-sm text-foreground">
          {t("byWorkflow")}{" "}
          <Link href="/tasks" className="font-medium text-primary hover:underline">{t("openTasks")}</Link>
        </p>
      ) : (
      <>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        {status === "in_review" ? t("reasonForReject") : t("reasonForReopen")}
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={2}
          maxLength={1000}
          aria-describedby={senderToldWhy ? "review-reason-readers" : undefined}
          className={`${inputCls} resize-y`}
        />
      </label>
      {senderToldWhy && <p id="review-reason-readers" className="text-xs text-muted-foreground">{t("reasonReaders")}</p>}

      <div className="flex flex-wrap gap-2">
        {status === null && (
          <button type="button" onClick={() => move("in_review")} disabled={!!busy} className={`${button} bg-primary text-primary-foreground hover:bg-primary/90`}>
            {busy === "in_review" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ClipboardCheck className="h-4 w-4" />}
            {t("start")}
          </button>
        )}
        {status === "in_review" && (
          <>
            <button type="button" onClick={() => move("approved")} disabled={!!busy} className={`${button} bg-primary text-primary-foreground hover:bg-primary/90`}>
              {busy === "approved" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="h-4 w-4" />}
              {t("approve")}
            </button>
            <button type="button" onClick={() => move("rejected", true)} disabled={!!busy} className={`${button} border border-destructive text-destructive hover:bg-accent`}>
              {busy === "rejected" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <XCircle className="h-4 w-4" />}
              {t("reject")}
            </button>
          </>
        )}
        {(status === "approved" || status === "rejected") && (
          <button type="button" onClick={() => move("in_review")} disabled={!!busy} className={`${button} border border-border bg-background text-foreground hover:bg-accent`}>
            {busy === "in_review" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RotateCcw className="h-4 w-4" />}
            {t("reopen")}
          </button>
        )}
      </div>
      </>
      )}

      <RecordHistory key={historyKey} entityType="submission" entityId={submissionId} />
      </>
      )}
    </section>
  );
}
