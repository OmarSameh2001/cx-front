"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { RefreshCw, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { LoadingLabel } from "@/components/loading/loading-label";
import { button, field, iconButton } from "@/components/workflow/canvas/styles";
import { useDialog } from "@/components/workflow/list/use-dialog";
import type { SourceForm } from "@/dto/visualisation/dashboard";
import { idOf } from "@/utils/visualisation/source";
import { DashboardService } from "@/services/visualisation/dashboards";

const service = new DashboardService();

/** Picks a form (T3.8.12) or a workflow (T4.7.7) whose ready-made dashboard to open. */
export function ReadyMadeDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations("visualisation.readyMade");
  const tc = useTranslations("common");
  const [times, setTimes] = useState(0);
  const [forms, setForms] = useState<SourceForm[] | null>(null);
  const [workflows, setWorkflows] = useState<{ id: number; name: string }[]>([]);
  const [failed, setFailed] = useState(false);
  const [search, setSearch] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useDialog(box, onClose);

  useEffect(() => {
    let cancelled = false;
    service
      .allSources()
      .then(({ items, others }) => {
        if (cancelled) return;
        setForms(items);
        setWorkflows(others.flatMap((o) => (o.source.type === "workflow_tasks" ? [{ id: idOf(o.source), name: o.name }] : [])));
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [times]);

  const needle = search.trim().toLowerCase();
  const matches = (one: { name: string }) => one.name.toLowerCase().includes(needle);
  const shown = (forms ?? []).filter(matches);
  const shownWorkflows = workflows.filter(matches);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4">
      <div
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ready-made-title"
        className="flex max-h-full w-full max-w-md flex-col gap-4 rounded-lg border border-border bg-card p-6 text-card-foreground shadow-lg"
      >
        <div className="flex items-start justify-between gap-2">
          <h2 id="ready-made-title" className="text-lg font-semibold text-foreground">
            {t("pick")}
          </h2>
          <button type="button" className={iconButton} onClick={onClose} aria-label={tc("close")} title={tc("close")}>
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <p className="text-sm text-muted-foreground">{t("pickHint")}</p>
        {failed ? (
          <div role="alert" className="flex flex-col items-center gap-3 py-4">
            <p className="text-sm text-destructive">{t("formsFailed")}</p>
            <button
              type="button"
              className={button}
              onClick={() => {
                setFailed(false);
                setTimes((n) => n + 1);
              }}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              {tc("retry")}
            </button>
          </div>
        ) : !forms ? (
          <p className="py-4 text-center text-sm text-muted-foreground">
            <LoadingLabel label={tc("loading")} />
          </p>
        ) : forms.length === 0 && workflows.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">{t("noForms")}</p>
        ) : (
          <>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("search")}
              aria-label={t("search")}
              className={`${field} shrink-0`}
            />
            <ul className="min-h-0 overflow-y-auto">
              {shown.length === 0 && shownWorkflows.length === 0 && <li className="px-3 py-2 text-sm text-muted-foreground">{t("noMatch")}</li>}
              {shown.map((f) => (
                <li key={f.form_id}>
                  <Link
                    href={`/visualisation/form/${f.form_id}`}
                    className="block break-words rounded-md px-3 py-2 text-sm text-foreground hover:bg-accent"
                  >
                    <bdi>{f.name}</bdi>
                  </Link>
                </li>
              ))}
              {shownWorkflows.length > 0 && <li className="px-3 pt-3 pb-1 text-xs font-semibold text-muted-foreground">{t("workflows")}</li>}
              {shownWorkflows.map((w) => (
                <li key={`w${w.id}`}>
                  <Link
                    href={`/visualisation/workflow/${w.id}`}
                    className="block break-words rounded-md px-3 py-2 text-sm text-foreground hover:bg-accent"
                  >
                    <bdi>{w.name}</bdi>
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
