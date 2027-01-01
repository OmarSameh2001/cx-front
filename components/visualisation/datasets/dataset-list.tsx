"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Link2, Pencil, Plus, RefreshCw, Trash2, TriangleAlert } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { LoadingLabel } from "@/components/loading/loading-label";
import { button, iconButton, primaryButton } from "@/components/workflow/canvas/styles";
import type { BrokenWidget } from "@/dto/visualisation/dashboard";
import type { Dataset } from "@/dto/visualisation/dataset";
import { formatLocale } from "@/i18n/dynamic";
import { DashboardService } from "@/services/visualisation/dashboards";
import { DatasetService } from "@/services/visualisation/datasets";
import { showLoadingError, showLoadingSuccess, showLoadingToast, showSuccessToast } from "@/utils/toaster/toaster";
import { BrokenList } from "../dashboard/broken-notice";
import { useQuestion } from "../use-question";
import { DatasetDialog } from "./dataset-dialog";

const service = new DatasetService();
const dashboards = new DashboardService();

/** Data from outside that charts can be made of (E4.6). */
export default function DatasetList() {
  const t = useTranslations("visualisation.datasets");
  const tc = useTranslations("common");
  const locale = useLocale();
  const ask = useQuestion();
  const { permissions, isAdmin } = useAuth();
  const [items, setItems] = useState<Dataset[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [times, setTimes] = useState(0);
  const [open, setOpen] = useState<{ dataset: Dataset | null; part: "details" | "source" } | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    service
      .list()
      .then((found) => !cancelled && setItems(found))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [times]);

  const again = () => {
    setFailed(false);
    setTimes((n) => n + 1);
  };

  async function act(id: number, doing: string, done: string, run: () => Promise<unknown>) {
    setBusy(id);
    const toastId = showLoadingToast(doing);
    try {
      await run();
      showLoadingSuccess(toastId, done);
      again();
    } catch (e) {
      showLoadingError(toastId, e instanceof Error ? e.message : tc("unknownError"));
    } finally {
      setBusy(null);
    }
  }

  const remove = (d: Dataset) =>
    ask({
      title: t("deleteTitle"),
      message: t("deleteBody", { name: d.name }),
      confirmText: tc("delete"),
      cancelText: tc("cancel"),
      onConfirm: () => void act(d.id, tc("deleting"), t("deleted"), () => service.remove(d.id)),
    });

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4 p-4">
      <Link href="/visualisation" className="w-fit text-sm text-muted-foreground hover:text-foreground hover:underline">
        {t("back")}
      </Link>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-foreground">{t("title")}</h1>
          <p className="text-sm text-muted-foreground">{t("subtitle")}</p>
        </div>
        {(isAdmin || permissions["datasets:update"]) && (
          <button type="button" className={primaryButton} onClick={() => setOpen({ dataset: null, part: "details" })}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t("new")}
          </button>
        )}
      </header>
      {failed ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <p className="text-destructive">{t("loadFailed")}</p>
          <button type="button" className={button} onClick={again}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            {tc("retry")}
          </button>
        </div>
      ) : !items ? (
        <p className="text-sm text-muted-foreground">
          <LoadingLabel label={tc("loading")} />
        </p>
      ) : items.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border bg-card p-10 text-center text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full text-sm text-foreground">
            <thead>
              <tr className="border-b border-border text-start text-muted-foreground">
                {(["name", "kind", "columns", "rows", "read"] as const).map((c) => (
                  <th key={c} scope="col" className="p-3 text-start font-medium">
                    {t(`heads.${c}`)}
                  </th>
                ))}
                <th className="p-3">
                  <span className="sr-only">{tc("actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((d) => (
                <tr key={d.id} className="border-b border-border align-top last:border-0">
                  <td className="p-3 font-medium">
                    {d.name}
                    {d.drift.length > 0 && <Drift key={d.refreshed_at} dataset={d} />}
                  </td>
                  <td className="p-3">{t(`kinds.${d.kind}`)}</td>
                  <td className="max-w-xs truncate p-3" title={d.columns.map((c) => c.name).join(", ")}>
                    {d.columns.map((c) => c.name).join(", ")}
                  </td>
                  <td className="p-3">{d.row_count === null ? "–" : d.row_count.toLocaleString(formatLocale(locale))}</td>
                  <td className="whitespace-nowrap p-3">
                    {new Date(d.refreshed_at).toLocaleString(formatLocale(locale), { dateStyle: "medium", timeStyle: "short" })}
                  </td>
                  <td className="p-3">
                    <div className="flex justify-end gap-1">
                      {d.can_edit && (
                        <>
                          {d.kind !== "file" && (
                            <Action
                              label={t("refresh", { name: d.name })}
                              disabled={busy !== null}
                              onClick={() => void act(d.id, t("reading"), t("refreshed"), () => service.refresh(d.id))}
                            >
                              <RefreshCw className={`h-4 w-4 ${busy === d.id ? "animate-spin" : ""}`} aria-hidden="true" />
                            </Action>
                          )}
                          <Action label={t("source", { name: d.name })} disabled={busy !== null} onClick={() => setOpen({ dataset: d, part: "source" })}>
                            <Link2 className="h-4 w-4" aria-hidden="true" />
                          </Action>
                          <Action label={t("edit", { name: d.name })} disabled={busy !== null} onClick={() => setOpen({ dataset: d, part: "details" })}>
                            <Pencil className="h-4 w-4" aria-hidden="true" />
                          </Action>
                        </>
                      )}
                      {d.can_delete && (
                        <Action label={t("delete", { name: d.name })} disabled={busy !== null} onClick={() => remove(d)}>
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </Action>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && (
        <DatasetDialog
          dataset={open.dataset}
          part={open.part}
          onClose={() => setOpen(null)}
          onDone={() => {
            setOpen(null);
            showSuccessToast(t("saved"));
            again();
          }}
        />
      )}
    </div>
  );
}

function Action({ label, disabled, onClick, children }: { label: string; disabled: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" className={iconButton} aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

/** Which columns went or changed, and the charts that still ask for them (T4.6.7). */
function Drift({ dataset }: { dataset: Dataset }) {
  const t = useTranslations("visualisation.datasets");
  const [charts, setCharts] = useState<BrokenWidget[]>([]);
  useEffect(() => {
    let cancelled = false;
    dashboards
      .brokenBySource({ type: "dataset", dataset_id: dataset.id })
      .then((found) => !cancelled && setCharts(found))
      // without dashboards:read there are none to name
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [dataset.id]);
  // one that no chart asks for is no one's problem
  if (charts.length === 0) return null;
  return (
    <div className="mt-2 flex max-w-md items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-2 text-xs font-normal">
      <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div>
        <p>{t("drift", { columns: dataset.drift.map((c) => c.name).join(", ") })}</p>
        <BrokenList items={charts} withDashboard />
      </div>
    </div>
  );
}
