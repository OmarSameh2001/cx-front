"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { RefreshCw, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { LoadingLabel } from "@/components/loading/loading-label";
import { button, iconButton } from "@/components/workflow/canvas/styles";
import { useDialog } from "@/components/workflow/list/use-dialog";
import type { ChartRecord, ChartRecords, FilterRequest, Mark, Query } from "@/dto/visualisation/dashboard";
import { DashboardService } from "@/services/visualisation/dashboards";
import { numberText } from "@/utils/visualisation/format";
import { useWriting } from "../texts";

const service = new DashboardService();
const LIMIT = 20;
const RUN_STATUSES = ["running", "waiting", "completed", "failed", "cancelled"] as const;
const OUTCOMES = ["completed", "approved", "rejected"] as const;
const one = <T extends string>(known: readonly T[], value: string | null): T | undefined => known.find((k) => k === value);

/** The responses or runs behind a chart or one of its marks, of those this person may open (T4.7.4). */
export function RecordsDialog({
  name, about, query, filters, mark, onClose,
}: {
  // the chart's
  name: string;
  // the mark's own, in words
  about: string;
  query: Query;
  filters: FilterRequest[];
  mark: Mark;
  onClose: () => void;
}) {
  const t = useTranslations("visualisation.records");
  const tc = useTranslations("common");
  const { locale, words } = useWriting();
  const titleId = useId();
  const [offset, setOffset] = useState(0);
  const [times, setTimes] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; page: ChartRecords | null; message: string } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useDialog(box, onClose);

  // what was asked when it opened: the filters may change behind it
  const [asked] = useState({ query, filters, mark });
  const key = `${offset}|${times}`;
  useEffect(() => {
    const controller = new AbortController();
    service
      .records(asked.query, asked.filters, asked.mark, { limit: LIMIT, offset }, controller.signal)
      .then((page) => !controller.signal.aborted && setLoaded({ key, page, message: "" }))
      .catch((e) => !controller.signal.aborted && setLoaded({ key, page: null, message: e instanceof Error ? e.message : "" }));
    return () => controller.abort();
  }, [asked, key, offset]);
  const current = loaded?.key === key ? loaded : null;
  const page = current?.page ?? null;

  const status = (r: ChartRecord) => {
    if (page?.kind === "submission") return r.status === "late" ? words.late : words.submitted;
    const outcome = one(OUTCOMES, r.outcome);
    const state = one(RUN_STATUSES, r.status);
    return outcome && r.status === "completed" ? t(`outcomes.${outcome}`) : state ? t(`statuses.${state}`) : r.status;
  };
  const date = (at: string) => new Date(at).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4">
      <div
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex max-h-full w-full max-w-2xl flex-col gap-3 rounded-lg border border-border bg-card p-6 text-card-foreground shadow-lg"
      >
        <div className="flex items-start justify-between gap-2">
          <h2 id={titleId} className="min-w-0 text-lg font-semibold break-words text-foreground">
            <bdi>{name}</bdi>
            {about && <span className="block text-sm font-normal text-muted-foreground"><bdi>{about}</bdi></span>}
          </h2>
          <button type="button" className={iconButton} onClick={onClose} aria-label={tc("close")} title={tc("close")}>
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        {!current ? (
          <p className="py-6 text-center text-sm text-muted-foreground"><LoadingLabel label={tc("loading")} /></p>
        ) : !page ? (
          <div role="alert" className="flex flex-col items-center gap-3 py-4 text-center">
            <p className="text-sm text-destructive">{current.message || t("failed")}</p>
            <button type="button" className={button} onClick={() => setTimes((n) => n + 1)}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              {tc("retry")}
            </button>
          </div>
        ) : page.total === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t("empty")}</p>
        ) : (
          <>
            <p role="status" className="text-xs text-muted-foreground">
              {t("range", { from: offset + 1, to: offset + page.items.length, total: page.total })}
              {page.truncated && ` ${t("truncated")}`}
            </p>
            <ul className="min-h-0 divide-y divide-border overflow-y-auto">
              {page.items.map((r) => (
                <li key={r.id}>
                  <Link
                    href={page.kind === "submission" ? `/submissions/${r.id}` : `/workflow/runs/${r.id}`}
                    className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-md px-2 py-2 text-sm text-foreground hover:bg-accent"
                  >
                    <span className="min-w-0 font-medium break-words">
                      <bdi>{page.kind === "workflow_instance" ? t("run", { id: String(r.id) }) : r.anonymous ? t("anonymous") : r.sender || t("response", { id: String(r.id) })}</bdi>
                    </span>
                    <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                      <span>{status(r)}</span>
                      {r.score !== null && <span>{t("score", { score: numberText(r.score, locale) })}</span>}
                      {r.at && <time dateTime={r.at}>{date(r.at)}</time>}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            {page.total > LIMIT && (
              <div className="flex justify-between gap-2">
                <button type="button" className={button} disabled={offset === 0} onClick={() => setOffset(offset - LIMIT)}>{t("previous")}</button>
                <button type="button" className={button} disabled={offset + LIMIT >= page.total} onClick={() => setOffset(offset + LIMIT)}>{t("next")}</button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
