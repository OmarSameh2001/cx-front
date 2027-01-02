"use client";

import { useState } from "react";
import { Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { button, iconButton } from "@/components/workflow/canvas/styles";
import type { CalculatedMeasure, FormSource } from "@/dto/visualisation/dashboard";
import { HttpError } from "@/services/http";
import { DashboardService } from "@/services/visualisation/dashboards";
import { showLoadingError, showLoadingSuccess, showLoadingToast } from "@/utils/toaster/toaster";
import { useQuestion } from "../use-question";
import { MeasureDialog } from "./measure-dialog";

const service = new DashboardService();

/** The calculated measures of a source: make, change and delete them (T4.7.1). */
export function CalculatedMeasures({ source, onChanged }: { source: FormSource; onChanged: () => void }) {
  const t = useTranslations("visualisation.calculated");
  const tc = useTranslations("common");
  const ask = useQuestion();
  const [open, setOpen] = useState<CalculatedMeasure | "new" | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);
  const measures = source.measures ?? [];

  async function remove(measure: CalculatedMeasure, confirmed = false) {
    setDeleting(measure.id);
    const toastId = showLoadingToast(tc("deleting"));
    try {
      await service.removeMeasure(measure.id, confirmed);
      showLoadingSuccess(toastId, t("deleted"));
      onChanged();
    } catch (e) {
      const message = e instanceof Error ? e.message : t("deleteFailed");
      showLoadingError(toastId, message);
      // charts use it: asked once more, with how many
      if (e instanceof HttpError && e.code === "dashboards.measure_in_use" && !confirmed) {
        ask({
          title: t("usedTitle"), message, confirmText: t("deleteAnyway"), cancelText: tc("cancel"),
          onConfirm: () => remove(measure, true),
        });
      }
    } finally {
      setDeleting(null);
    }
  }

  return (
    <details className="rounded-md border border-border">
      <summary className="cursor-pointer rounded-md px-3 py-2 text-sm font-medium text-foreground hover:bg-accent">{t("title")}</summary>
      <div className="flex flex-col gap-3 border-t border-border p-3">
        <p className="text-xs text-muted-foreground">{t("hint")}</p>
        {measures.length > 0 && (
          <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto">
            {measures.map((m) => (
              <li key={m.id} className="flex items-center gap-2">
                <bdi className="min-w-0 flex-1 truncate text-sm text-foreground" title={m.name}>{m.name}</bdi>
                {m.can_edit && (
                  <>
                    <button type="button" className={iconButton} onClick={() => setOpen(m)} aria-label={t("edit", { name: m.name })} title={t("edit", { name: m.name })}>
                      <Pencil className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={`${iconButton} hover:text-destructive`}
                      disabled={deleting !== null}
                      aria-busy={deleting === m.id}
                      onClick={() =>
                        ask({
                          title: t("deleteTitle"), message: t("deleteBody", { name: m.name }), confirmText: tc("delete"), cancelText: tc("cancel"),
                          onConfirm: () => remove(m),
                        })
                      }
                      aria-label={t("delete", { name: m.name })}
                      title={t("delete", { name: m.name })}
                    >
                      {deleting === m.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        <button type="button" className={`${button} self-start`} onClick={() => setOpen("new")}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t("new")}
        </button>
      </div>
      {open !== null && (
        <MeasureDialog
          source={source}
          measure={open === "new" ? null : open}
          onClose={() => setOpen(null)}
          onDone={() => {
            setOpen(null);
            onChanged();
          }}
        />
      )}
    </details>
  );
}
