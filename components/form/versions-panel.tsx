"use client";

import { useEffect, useState } from "react";
import { ChevronDown, GitCompare, Layers, Loader2, RotateCcw } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { LoadingLabel } from "@/components/loading/loading-label";
import type { DiffItem, FormRead, FormVersionDiff, FormVersionSummary } from "@/dto/form/form";
import { formatLocale, translated } from "@/i18n/dynamic";
import { FormService } from "@/services/form/form";
import {
  showConfirmToast,
  showErrorToast,
  showLoadingError,
  showLoadingSuccess,
  showLoadingToast,
} from "@/utils/toaster/toaster";

const formService = new FormService();

const buttonClass =
  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border border-border bg-background text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50";

/**
 * A form's published versions (T1.5.4): what each one changed, and bringing
 * one back as the draft. Respondents get the current one until the draft is
 * published. Closed until opened.
 */
export default function VersionsPanel({
  form,
  canRestore,
  onRestored,
}: {
  form: FormRead;
  /** Only the form's creator edits its draft. */
  canRestore: boolean;
  onRestored: (form: FormRead) => void;
}) {
  const t = useTranslations("builder.versions");
  const tc = useTranslations("common");
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  // the list belongs to the version it was loaded at: a publish loads it again
  const current = form.current_version?.number ?? 0;
  const [loaded, setLoaded] = useState<{ current: number; items: FormVersionSummary[] } | null>(null);
  // the version whose changes are shown ("draft": the draft's), with them once loaded
  const [shown, setShown] = useState<number | "draft" | null>(null);
  const [diff, setDiff] = useState<{ of: number | "draft"; diff: FormVersionDiff } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || loaded?.current === current) return;
    let cancelled = false;
    formService
      .versions(form.id)
      .then((items) => !cancelled && setLoaded({ current, items }))
      .catch((e) => {
        if (cancelled) return;
        setLoaded({ current, items: [] });
        showErrorToast(e instanceof Error ? e.message : t("loadFailed"));
      });
    return () => {
      cancelled = true;
    };
  }, [open, loaded, current, form.id, t]);

  async function compare(of: number | "draft") {
    if (shown === of) {
      setShown(null);
      return;
    }
    setShown(of);
    setDiff(null);
    try {
      const found = await formService.versionDiff(form.id, of === "draft" ? current : of, of === "draft" ? "draft" : undefined);
      setDiff({ of, diff: found });
    } catch (e) {
      setShown(null);
      showErrorToast(e instanceof Error ? e.message : t("loadFailed"));
    }
  }

  function restore(number: number) {
    showConfirmToast({
      title: t("restoreTitle", { number }),
      message: t("restoreBody"),
      confirmText: t("restore"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        setBusy(true);
        const toastId = showLoadingToast(tc("working"));
        try {
          onRestored(await formService.restoreVersion(form.id, number));
          setShown(null);
          showLoadingSuccess(toastId, t("restored", { number }));
        } catch (e) {
          showLoadingError(toastId, e instanceof Error ? e.message : t("restoreFailed"));
        } finally {
          setBusy(false);
        }
      },
    });
  }

  const compareButton = (of: number | "draft", label: string) => (
    <button type="button" className={buttonClass} onClick={() => void compare(of)} aria-expanded={shown === of}>
      {shown === of && diff?.of !== of ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
      ) : (
        <GitCompare className="h-3.5 w-3.5" aria-hidden="true" />
      )}
      {label}
    </button>
  );

  return (
    <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center gap-2 px-6 py-4 text-start rounded-lg hover:bg-muted/40"
      >
        <Layers className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <span className="flex-1 text-sm font-medium text-foreground">{t("title")}</span>
        <span className="text-xs text-muted-foreground">
          {current > 0 ? t("currentIs", { number: current }) : t("none")}
        </span>
        <ChevronDown className={["h-4 w-4 text-muted-foreground transition-transform", open ? "rotate-180" : ""].join(" ")} />
      </button>
      {open && (
        <div className="px-6 pb-6 flex flex-col gap-3">
          <p className="text-xs text-muted-foreground">{t("hint")}</p>
          {current === 0 ? (
            <p className="text-sm text-muted-foreground">{t("none")}</p>
          ) : loaded?.current !== current ? (
            <p className="text-sm text-muted-foreground">
              <LoadingLabel label={tc("loading")} />
            </p>
          ) : (
            <ol className="flex flex-col gap-2">
              {form.has_unpublished_changes && (
                <li className="rounded-md border border-dashed border-border p-3 flex flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium text-foreground">{t("draft")}</span>
                    {compareButton("draft", t("draftChanges"))}
                  </div>
                  {shown === "draft" && diff?.of === "draft" && <Changes diff={diff.diff} />}
                </li>
              )}
              {loaded.items.map((v) => (
                <li key={v.id} className="rounded-md border border-border p-3 flex flex-col gap-2">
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
                      <span className="text-xs text-muted-foreground">
                        {new Date(v.published_at).toLocaleString(formatLocale(locale), { dateStyle: "medium", timeStyle: "short" })}
                        {" · "}
                        {t("questions", { count: v.question_count })}
                        {" · "}
                        {t("responses", { count: v.submission_count })}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {compareButton(v.number, t("changes"))}
                      {canRestore && (
                        <button type="button" className={buttonClass} disabled={busy} onClick={() => restore(v.number)}>
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          {t("restore")}
                        </button>
                      )}
                    </div>
                  </div>
                  {shown === v.number && diff?.of === v.number && <Changes diff={diff.diff} />}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </section>
  );
}

// What a version changed: questions and sections added, removed and changed
function Changes({ diff }: { diff: FormVersionDiff }) {
  const t = useTranslations("builder.versions");
  const rows: { key: string; mark: string; tone: string; item: DiffItem; section: boolean }[] = [];
  for (const [part, section] of [[diff.sections, true], [diff.questions, false]] as const) {
    for (const item of part.added) rows.push({ key: `a${section}${item.ref}`, mark: t("added"), tone: "text-primary", item, section });
    for (const item of part.removed) rows.push({ key: `r${section}${item.ref}`, mark: t("removed"), tone: "text-destructive", item, section });
    for (const item of part.changed) rows.push({ key: `c${section}${item.ref}`, mark: t("changed"), tone: "text-muted-foreground", item, section });
  }
  if (rows.length === 0 && !diff.scoring_changed) return <p className="text-xs text-muted-foreground">{t("noChanges")}</p>;
  return (
    <ul className="flex flex-col gap-1 border-t border-border pt-2 text-xs">
      {rows.map((r) => (
        <li key={r.key} className="flex flex-wrap gap-x-2">
          <span className={`font-medium ${r.tone}`}>{r.mark}</span>
          {r.section && <span className="text-muted-foreground">{t("section")}</span>}
          <bdi className="text-foreground break-words min-w-0">{r.item.label || "—"}</bdi>
          {r.item.changes.length > 0 && (
            <span className="text-muted-foreground">
              ({r.item.changes.map((c) => translated(t, `attr.${c}`, c)).join(", ")})
            </span>
          )}
        </li>
      ))}
      {diff.scoring_changed && (
        <li className="flex gap-2">
          <span className="font-medium text-muted-foreground">{t("changed")}</span>
          <span className="text-foreground">{t("scoring")}</span>
        </li>
      )}
    </ul>
  );
}
