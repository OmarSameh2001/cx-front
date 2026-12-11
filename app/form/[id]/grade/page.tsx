"use client";

import Link from "next/link";
import { use, useEffect, useState } from "react";
import { ArrowLeft, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { AccessDenied } from "@/components/auth/access-denied";
import { LoadingLabel } from "@/components/loading/loading-label";
import type { BulkGradeResult } from "@/dto/submission/submission";
import type { SubmissionDetail } from "@/dto/submission/submission";
import type { FormRead } from "@/dto/form/form";
import { FormService } from "@/services/form/form";
import { HttpError } from "@/services/http";
import { SubmissionService } from "@/services/submission/submission";
import { canReviewForm } from "@/utils/form/access";
import { showErrorToast, showInfoToast, showSuccessToast } from "@/utils/toaster/toaster";

const formService = new FormService();
const submissionService = new SubmissionService();

// the questions a grader marks by hand
const OPEN_TYPES = new Set(["text", "long_text", "file"]);
const PAGE = 25;
const inputClass =
  "px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary";

interface Row {
  detail: SubmissionDetail;
  points: string;
  comment: string;
}

// Grade one open question across many responses in one go (T2.11.16): the
// answers listed one under another, points and a comment beside each.
export default function BulkGradePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const formId = Number(id);
  const t = useTranslations("submissions.bulk");
  const { user, isAdmin, permissions, loading: authLoading } = useAuth();
  const [form, setForm] = useState<FormRead | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [fieldId, setFieldId] = useState<number | null>(null);
  // the rows of one question; another question's are not shown
  const [loaded, setLoaded] = useState<{ key: number; rows: Row[]; failed: Record<number, string> } | null>(null);
  const rows = loaded && loaded.key === fieldId ? loaded.rows : null;
  const failed = loaded && loaded.key === fieldId ? loaded.failed : {};
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    formService
      .getById(formId)
      .then((f) => {
        setForm(f);
        const first = f.fields.find((q) => OPEN_TYPES.has(q.type) && q.score_weight > 0);
        setFieldId(first?.id ?? null);
      })
      .catch((e) => {
        if (e instanceof HttpError && e.status === 403) setForbidden(true);
      });
  }, [formId]);

  useEffect(() => {
    if (fieldId == null) return;
    let cancelled = false;
    const key = fieldId;
    (async () => {
      try {
        const page = await submissionService.list({ form_id: formId, status_in: "submitted,late", limit: PAGE, sort_by: "submitted_at", sort_dir: "asc" });
        const details = await Promise.all(page.items.map((s) => submissionService.getDetail(s.id)));
        if (cancelled) return;
        setLoaded({
          key,
          failed: {},
          rows: details
            .filter((d) => d.can_grade)
            .map((detail) => {
              const mark = detail.grading?.questions?.[String(key)];
              return { detail, points: mark?.points == null ? "" : String(mark.points), comment: mark?.comment ?? "" };
            }),
        });
      } catch (e) {
        if (!cancelled) {
          setLoaded({ key, rows: [], failed: {} });
          showErrorToast(e instanceof Error ? e.message : t("loadFailed"));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [formId, fieldId, t]);

  const field = form?.fields.find((q) => q.id === fieldId);
  const denied = forbidden || (!!form && !authLoading && !canReviewForm(form, { userId: user?.id, isAdmin, permissions }));
  if (denied) return <AccessDenied />;

  const setRow = (i: number, patch: Partial<Row>) =>
    setLoaded((l) => (l ? { ...l, rows: l.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) } : l));

  function answerOf(r: Row): string {
    const a = r.detail.answers?.[String(fieldId)];
    if (a == null || a === "") return "—";
    return Array.isArray(a) ? t("files", { count: a.length }) : String(a);
  }

  async function save() {
    if (!rows || fieldId == null || !field) return;
    const items = [];
    for (const r of rows) {
      const points = r.points.trim() === "" ? null : Number(r.points);
      if (points !== null && (!Number.isFinite(points) || points < 0 || points > field.score_weight)) {
        showErrorToast(t("pointsRange", { max: field.score_weight }));
        return;
      }
      if (points === null && !r.comment.trim()) continue;
      items.push({ submission_id: r.detail.id, questions: { [String(fieldId)]: { points, comment: r.comment.trim() || null } } });
    }
    if (items.length === 0) {
      showInfoToast(t("nothing"));
      return;
    }
    setSaving(true);
    try {
      const res = await submissionService.bulkGrade({ items });
      const bad: Record<number, string> = {};
      res.results.filter((x: BulkGradeResult) => !x.ok).forEach((x) => (bad[x.submission_id] = x.message ?? x.error ?? ""));
      setLoaded((l) => (l ? { ...l, failed: bad } : l));
      if (res.failed === 0) showSuccessToast(t("saved", { count: res.graded }));
      else showErrorToast(t("partly", { graded: res.graded, failed: res.failed }));
    } catch (e) {
      showErrorToast(e instanceof HttpError ? e.message : t("saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  const open = (form?.fields ?? []).filter((q) => OPEN_TYPES.has(q.type) && q.score_weight > 0);
  return (
    <div className="flex-1 min-w-0 min-h-screen p-6 flex flex-col gap-6">
      <Link href={`/form/${id}/submissions`} className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" />
        {t("back")}
      </Link>
      <div>
        <h1 className="text-xl font-semibold text-foreground">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("hint")}</p>
      </div>
      {!form ? (
        <LoadingLabel label={t("loading")} />
      ) : open.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noQuestions")}</p>
      ) : (
        <>
          <label className="flex flex-col gap-1 max-w-md">
            <span className="text-xs text-muted-foreground">{t("question")}</span>
            <select value={fieldId ?? ""} onChange={(e) => setFieldId(Number(e.target.value))} data-testid="bulk-question" className={inputClass}>
              {open.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.question}
                </option>
              ))}
            </select>
          </label>
          {rows === null ? (
            <LoadingLabel label={t("loading")} />
          ) : rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("none")}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted text-muted-foreground text-xs uppercase">
                  <tr>
                    <th className="p-2 text-start">#</th>
                    <th className="p-2 text-start">{t("answer")}</th>
                    <th className="p-2 text-start whitespace-nowrap">{t("points", { max: field?.score_weight ?? 0 })}</th>
                    <th className="p-2 text-start">{t("comment")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={r.detail.id} className="border-t border-border align-top hover:bg-accent" data-testid={`bulk-row-${r.detail.id}`}>
                      <td className="p-2">
                        <Link href={`/submissions/${r.detail.id}`} className="text-primary hover:underline">{r.detail.id}</Link>
                      </td>
                      <td className="p-2 max-w-md whitespace-pre-wrap break-words" dir="auto">{answerOf(r)}</td>
                      <td className="p-2">
                        <input
                          type="number"
                          min={0}
                          max={field?.score_weight}
                          step="0.5"
                          value={r.points}
                          aria-label={t("pointsFor", { id: r.detail.id })}
                          onChange={(e) => setRow(i, { points: e.target.value })}
                          className={`${inputClass} w-24`}
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="text"
                          maxLength={2000}
                          dir="auto"
                          value={r.comment}
                          aria-label={t("commentFor", { id: r.detail.id })}
                          onChange={(e) => setRow(i, { comment: e.target.value })}
                          className={`${inputClass} w-full min-w-48`}
                        />
                        {failed[r.detail.id] && <p className="mt-1 text-xs text-destructive">{failed[r.detail.id]}</p>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || !rows || rows.length === 0}
            aria-busy={saving}
            data-testid="bulk-save"
            className="self-start inline-flex items-center gap-2 px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {saving ? t("saving") : t("save")}
          </button>
        </>
      )}
    </div>
  );
}
