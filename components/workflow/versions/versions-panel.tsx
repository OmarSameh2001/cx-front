"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { GitCompare, Loader2, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { LoadingLabel } from "@/components/loading/loading-label";
import type { WorkflowDocument } from "@/dto/workflow/document";
import type { WorkflowRead, WorkflowVersionSummary } from "@/dto/workflow/workflow";
import { formatLocale, translated } from "@/i18n/dynamic";
import { WorkflowService } from "@/services/workflow/workflows";
import { diffDocuments, isEmptyDiff, type StepRef, type WorkflowDiff } from "@/utils/workflow/diff";
import { showErrorToast } from "@/utils/toaster/toaster";

const service = new WorkflowService();

const buttonClass =
  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border border-border bg-background text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50";

type Shown = number | "draft";

/**
 * A workflow's published versions, newest first, and what each one changed
 * since the one before (T3.7.1). There is no way back to an older version.
 * Fits a panel 360px wide beside the canvas as well as a dialog.
 */
export default function VersionsPanel({ workflow, onClose }: { workflow: WorkflowRead; onClose?: () => void }) {
  const t = useTranslations("workflows.versions");
  const tc = useTranslations("common");
  const locale = useLocale();
  const current = workflow.version ?? 0;
  const [loaded, setLoaded] = useState<{ current: number; items: WorkflowVersionSummary[] } | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  // the documents of the versions read so far, by number
  const [docs, setDocs] = useState<Record<number, WorkflowDocument>>({});
  const requested = useRef(new Set<number>());

  useEffect(() => {
    if (current === 0 || loaded?.current === current) return;
    let cancelled = false;
    service
      .versions(workflow.id)
      .then((items) => !cancelled && setLoaded({ current, items }))
      .catch((e) => {
        if (cancelled) return;
        setLoaded({ current, items: [] });
        showErrorToast(e instanceof Error ? e.message : t("loadFailed"));
      });
    return () => {
      cancelled = true;
    };
  }, [current, loaded, workflow.id, t]);

  const need = useCallback(
    (numbers: number[]) => {
      for (const n of numbers) {
        if (n < 1 || requested.current.has(n)) continue;
        requested.current.add(n);
        service
          .version(workflow.id, n)
          .then((v) => setDocs((d) => ({ ...d, [n]: v.document })))
          .catch((e) => {
            requested.current.delete(n);
            setShown(null);
            showErrorToast(e instanceof Error ? e.message : t("loadFailed"));
          });
      }
    },
    [workflow.id, t],
  );

  function toggle(of: Shown) {
    if (shown === of) {
      setShown(null);
      return;
    }
    setShown(of);
    need(of === "draft" ? [current] : [of, of - 1]);
  }

  // the diff is worked out on every render from what was read, so a draft saved meanwhile shows
  function diffOf(of: Shown): WorkflowDiff | null {
    if (of === "draft") {
      const base = docs[current];
      return base ? diffDocuments(base, workflow.document) : null;
    }
    const doc = docs[of];
    if (!doc) return null;
    if (of === 1) return diffDocuments(null, doc);
    const before = docs[of - 1];
    return before ? diffDocuments(before, doc) : null;
  }

  const compareButton = (of: Shown, label: string) => {
    const waiting = shown === of && diffOf(of) === null;
    return (
      <button type="button" className={buttonClass} onClick={() => toggle(of)} aria-expanded={shown === of}>
        {waiting ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <GitCompare className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        {shown === of && !waiting ? t("hideChanges") : label}
      </button>
    );
  };

  return (
    <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm min-w-0 flex flex-col gap-3 p-4">
      <div className="flex items-center gap-2">
        <h2 className="flex-1 min-w-0 text-sm font-semibold text-foreground">{t("title")}</h2>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label={t("close")}
            title={tc("close")}
            className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{t("hint")}</p>

      {current === 0 ? (
        <p className="text-sm text-muted-foreground">{t("none")}</p>
      ) : current > 0 && loaded?.current !== current ? (
        <p className="text-sm text-muted-foreground">
          <LoadingLabel label={tc("loading")} />
        </p>
      ) : (
        <ol className="flex flex-col gap-2">
          {workflow.has_unpublished_changes && (
            <li className="rounded-md border border-dashed border-border p-3 flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium text-foreground">{t("draft")}</span>
                {compareButton("draft", t("draftChanges"))}
              </div>
              {shown === "draft" && (
                <>
                  <p className="text-xs text-muted-foreground">{t("draftHint", { number: current })}</p>
                  <DiffView diff={diffOf("draft")} />
                </>
              )}
            </li>
          )}
          {(loaded?.items ?? []).map((v) => (
            <li key={v.number} className="rounded-md border border-border p-3 flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-col gap-0.5 min-w-0">
                  <span className="text-sm font-medium text-foreground">
                    {t("version", { number: v.number })}
                    {v.number === current && (
                      <span className="ms-2 text-xs px-2 py-0.5 rounded-full border border-primary/40 bg-primary/10 text-primary font-normal">
                        {t("current")}
                      </span>
                    )}
                  </span>
                  <span className="text-xs text-muted-foreground break-words">
                    {new Date(v.published_at).toLocaleString(formatLocale(locale), { dateStyle: "medium", timeStyle: "short" })}
                    {" · "}
                    {t("publishedBy", {
                      name: v.published_by_name ?? (v.published_by === null ? t("noPerson") : t("unknownPerson")),
                    })}
                  </span>
                </div>
                {compareButton(v.number, t("whatChanged"))}
              </div>
              {shown === v.number && (
                <>
                  {v.number === 1 && <p className="text-xs text-muted-foreground">{t("firstVersion")}</p>}
                  <DiffView diff={diffOf(v.number)} />
                </>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function stepName(t: ReturnType<typeof useTranslations>, step: StepRef): string {
  return step.name || t(`nodeType.${step.type}`);
}

// Steps and connections added, removed and changed
function DiffView({ diff }: { diff: WorkflowDiff | null }) {
  const t = useTranslations("workflows");
  const td = useTranslations("workflows.diff");
  const tc = useTranslations("common");
  if (!diff) {
    return (
      <p className="text-xs text-muted-foreground border-t border-border pt-2">
        <LoadingLabel label={tc("loading")} />
      </p>
    );
  }
  if (isEmptyDiff(diff)) return <p className="text-xs text-muted-foreground border-t border-border pt-2">{td("noChanges")}</p>;

  const line = (c: WorkflowDiff["connectionsAdded"][number]) => {
    const raw = c.port;
    const port =
      raw === "next"
        ? null
        : raw === "approved" || raw === "rejected" || raw === "default"
          ? td(`port.${raw}`)
          : (c.portLabel ?? translated(td, `port.${raw}`, raw));
    const from = stepName(t, c.source);
    const to = stepName(t, c.target);
    return port === null ? td("lineNoPort", { from, to }) : td("line", { from, port, to });
  };

  const row = (key: string, mark: string, tone: string, kind: string, body: React.ReactNode) => (
    <li key={key} className="flex flex-wrap gap-x-2">
      <span className={`font-medium ${tone}`}>{mark}</span>
      <span className="text-muted-foreground">{kind}</span>
      <span className="text-foreground break-words min-w-0">{body}</span>
    </li>
  );

  return (
    <ul className="flex flex-col gap-1 border-t border-border pt-2 text-xs">
      {diff.added.map((s) => row(`a${s.id}`, td("added"), "text-primary", td("step"), <bdi>{stepName(t, s)}</bdi>))}
      {diff.removed.map((s) => row(`r${s.id}`, td("removed"), "text-destructive", td("step"), <bdi>{stepName(t, s)}</bdi>))}
      {diff.changed.map((c) =>
        row(
          `c${c.step.id}`,
          td("changed"),
          "text-muted-foreground",
          td("step"),
          <>
            <bdi>{stepName(t, c.step)}</bdi>{" "}
            <span className="text-muted-foreground">
              ({c.settings.map((s) => td(`setting.${s}`)).join(", ")})
            </span>
          </>,
        ),
      )}
      {diff.connectionsAdded.map((c, i) =>
        row(`ca${i}`, td("added"), "text-primary", td("connection"), <bdi>{line(c)}</bdi>),
      )}
      {diff.connectionsRemoved.map((c, i) =>
        row(`cr${i}`, td("removed"), "text-destructive", td("connection"), <bdi>{line(c)}</bdi>),
      )}
    </ul>
  );
}
