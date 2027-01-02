"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { CalendarClock, Link2, Loader2, Pencil, RefreshCw, Save, Share2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { LoadingLabel } from "@/components/loading/loading-label";
import { button, field, primaryButton } from "@/components/workflow/canvas/styles";
import { isLocked, type DashboardDefinition, type DashboardRead } from "@/dto/visualisation/dashboard";
import { HttpError } from "@/services/http";
import { DashboardService } from "@/services/visualisation/dashboards";
import { showConfirmToast, showErrorToast, showSuccessToast } from "@/utils/toaster/toaster";
import { DESCRIPTION_MAX, NAME_MAX } from "../list/dashboard-dialog";
import { useUnsavedGuard } from "../use-unsaved-guard";
import { BrokenNotice } from "./broken-notice";
import { DashboardBody } from "./dashboard-body";
import { ExportButtons } from "./export-buttons";
import { LinksDialog } from "./links-dialog";
import { BackToList, PageMessage } from "./page-message";
import { SchedulesDialog } from "./schedules-dialog";
import { SharingDialog } from "./sharing-dialog";

const service = new DashboardService();

interface Draft {
  name: string;
  description: string;
  definition: DashboardDefinition;
}

const draftOf = (d: DashboardRead): Draft => ({ name: d.name, description: d.description ?? "", definition: d.definition });
const sameDraft = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b);

type Load = { state: "loading" } | { state: "gone"; why: "notFound" | "forbidden" } | { state: "failed"; message: string } | { state: "ready" };

/**
 * A saved dashboard (T3.8.7 to T3.8.10), looked at or edited. Edits are only
 * on this page until they are saved: others may be looking at the dashboard.
 * Render it with a key of the person and the dashboard.
 */
export default function DashboardPage({ id }: { id: number }) {
  const t = useTranslations("visualisation.dashboard");
  const tc = useTranslations("common");
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [times, setTimes] = useState(0);
  const [saved, setSaved] = useState<DashboardRead | null>(null);
  // null: only looked at
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [open, setOpen] = useState<"links" | "schedules" | null>(null);
  const [problem, setProblem] = useState<{ kind: "conflict" } | { kind: "failed"; message: string } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** Nothing of it may be shown any more; false: another failure. */
  const gone = (e: unknown): boolean => {
    if (!(e instanceof HttpError)) return false;
    // 422: an id no dashboard can have
    const why = e.status === 404 || e.status === 422 ? "notFound" : e.status === 403 ? "forbidden" : null;
    if (!why) return false;
    setSaved(null);
    setDraft(null);
    setLoad({ state: "gone", why });
    return true;
  };
  const notLoaded = useEffectEvent((e: unknown) => {
    if (!gone(e)) setLoad({ state: "failed", message: e instanceof Error ? e.message : t("loadFailed") });
  });
  useEffect(() => {
    let cancelled = false;
    service
      .getById(id)
      .then((read) => {
        if (cancelled) return;
        setSaved(read);
        setLoad({ state: "ready" });
      })
      .catch((e) => !cancelled && notLoaded(e));
    return () => {
      cancelled = true;
    };
  }, [id, times]);

  const dirty = !!saved && !!draft && !sameDraft(draft, draftOf(saved));
  // and what is in the chart editor, before it is put on the dashboard
  const [pending, setPending] = useState(false);
  useUnsavedGuard(dirty || pending);

  if (load.state === "gone") return <PageMessage title={t(`${load.why}Title`)} body={t(`${load.why}Body`)} />;
  if (load.state === "failed") {
    return (
      <PageMessage title={t("loadFailed")} body={load.message}>
        <button
          type="button"
          className={button}
          onClick={() => {
            setLoad({ state: "loading" });
            setTimes((n) => n + 1);
          }}
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          {tc("retry")}
        </button>
      </PageMessage>
    );
  }
  if (load.state === "loading" || !saved) {
    return (
      <div className="flex min-h-screen min-w-0 flex-1 items-center justify-center text-sm text-muted-foreground">
        <LoadingLabel label={tc("loading")} />
      </div>
    );
  }

  const reload = () => {
    setSaved(null);
    setDraft(null);
    setProblem(null);
    setLoad({ state: "loading" });
    setTimes((n) => n + 1);
  };
  const cancel = () => {
    const stop = () => {
      setDraft(null);
      setProblem(null);
    };
    if (!dirty) return stop();
    showConfirmToast({ title: t("discardTitle"), message: t("discardBody"), confirmText: t("discard"), cancelText: t("keep"), onConfirm: stop });
  };

  // reloading drops the edits: they are asked about first
  const reloadAsking = () => {
    if (!dirty) return reload();
    showConfirmToast({ title: t("discardTitle"), message: t("discardBody"), confirmText: t("discard"), cancelText: t("keep"), onConfirm: reload });
  };

  async function save() {
    if (!draft || !saved || saving || !draft.name.trim()) return;
    if (!dirty) return setDraft(null);
    setSaving(true);
    setProblem(null);
    try {
      const read = await service.update(
        id,
        { name: draft.name.trim(), description: draft.description.trim() || null, definition: draft.definition },
        saved.etag,
      );
      if (!alive.current) return;
      setSaved(read);
      setDraft(null);
      showSuccessToast(t("saved"));
    } catch (e) {
      if (!alive.current) return;
      const code = e instanceof HttpError ? e.code : undefined;
      if (code === "dashboards.hidden_widgets") {
        // a chart is hidden from this person now: what they see is read again
        showErrorToast((e as HttpError).message);
        reload();
      } else if (e instanceof HttpError && (e.status === 404 || (e.status === 403 && code !== "organisations.subscription_expired"))) gone(e);
      // the edits stay: one of the charts has to go first
      else if ((code === "dashboards.form_unavailable" || code === "dashboards.source_unavailable")) setProblem({ kind: "failed", message: t("formMissing") });
      else if (e instanceof HttpError && e.status === 409) {
        // an answer that was lost looks like a conflict: if the stored
        // dashboard is what was being saved, it was saved
        const sent: Draft = { name: draft.name.trim(), description: draft.description.trim(), definition: draft.definition };
        const stored = await service.getById(id).catch(() => null);
        if (!alive.current) return;
        if (stored && sameDraft(draftOf(stored), sent)) {
          setSaved(stored);
          setDraft(null);
          showSuccessToast(t("saved"));
        } else setProblem({ kind: "conflict" });
      }
      // a query the form can't answer now, or an ended subscription: the edits stay
      else setProblem({ kind: "failed", message: e instanceof Error ? e.message : t("saveFailed") });
    } finally {
      if (alive.current) setSaving(false);
    }
  }

  const shown = draft ?? draftOf(saved);
  const hidden = shown.definition.widgets.some(isLocked);
  const nameless = shown.name.trim() === "";

  return (
    <div className="flex min-h-screen min-w-0 flex-1 flex-col gap-4 p-4 sm:p-6">
      <BackToList />
      <header className="flex flex-wrap items-start justify-between gap-3">
        {draft ? (
          <div className="flex min-w-0 flex-1 basis-72 flex-col gap-2">
            <h1 className="sr-only">{shown.name}</h1>
            <input
              value={draft.name}
              maxLength={NAME_MAX}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              aria-label={t("name")}
              aria-invalid={nameless}
              disabled={saving}
              className={`${field} text-base font-semibold ${nameless ? "border-destructive" : ""}`}
            />
            <textarea
              rows={1}
              value={draft.description}
              maxLength={DESCRIPTION_MAX}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              aria-label={t("description")}
              placeholder={t("description")}
              disabled={saving}
              className={`${field} min-h-9 resize-y`}
            />
          </div>
        ) : (
          <div className="min-w-0 flex-1 basis-72">
            <h1 className="text-xl font-semibold break-words text-foreground">
              <bdi>{shown.name}</bdi>
            </h1>
            {shown.description && (
              <p className="text-sm break-words whitespace-pre-line text-muted-foreground">
                <bdi>{shown.description}</bdi>
              </p>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          {draft ? (
            <>
              <span role="status" className="text-xs text-muted-foreground">
                {dirty && !saving ? t("unsaved") : ""}
              </span>
              <button type="button" className={button} onClick={cancel} disabled={saving}>
                {tc("cancel")}
              </button>
              <button
                type="button"
                className={primaryButton}
                onClick={() => void save()}
                disabled={saving || nameless || problem?.kind === "conflict"}
              >
                {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
                {saving ? tc("saving") : tc("save")}
              </button>
            </>
          ) : (
            <>
              {saved.can_export && <ExportButtons id={id} />}
              {saved.can_share && (
                <>
                  <button type="button" className={button} onClick={() => setOpen("links")}>
                    <Link2 className="h-4 w-4" aria-hidden="true" />
                    {t("links")}
                  </button>
                  <button type="button" className={button} onClick={() => setOpen("schedules")}>
                    <CalendarClock className="h-4 w-4" aria-hidden="true" />
                    {t("schedule")}
                  </button>
                </>
              )}
              {saved.can_share && (
                <button type="button" className={button} onClick={() => setSharing(true)}>
                  <Share2 className="h-4 w-4" aria-hidden="true" />
                  {t("share")}
                </button>
              )}
              {saved.can_edit && !hidden && (
                // a phone only shows dashboards
                <button type="button" className={`${button} max-md:hidden`} onClick={() => setDraft(draftOf(saved))}>
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                  {tc("edit")}
                </button>
              )}
            </>
          )}
        </div>
      </header>

      {problem && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive bg-card p-3 text-sm">
          <p className="min-w-0 flex-1 text-destructive">{problem.kind === "conflict" ? t("conflict") : problem.message}</p>
          {problem.kind === "conflict" && (
            <button type="button" className={button} onClick={reloadAsking}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              {t("reload")}
            </button>
          )}
        </div>
      )}

      <BrokenNotice dashboardId={id} etag={saved.etag} />
      <DashboardBody
        definition={shown.definition}
        edit={draft && !saving ? (change) => setDraft((d) => d && { ...d, definition: change(d.definition) }) : undefined}
        onPending={setPending}
        empty={<p>{saved.can_edit ? t("emptyCanEdit") : t("empty")}</p>}
      />
      {open === "links" && <LinksDialog id={id} onClose={() => setOpen(null)} />}
      {open === "schedules" && <SchedulesDialog id={id} onClose={() => setOpen(null)} />}
      {sharing && (
        <SharingDialog
          id={id}
          onClose={() => setSharing(false)}
          onDone={(visibility) => {
            setSaved((s) => s && { ...s, visibility });
            setSharing(false);
          }}
        />
      )}
    </div>
  );
}
