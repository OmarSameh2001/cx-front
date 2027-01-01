"use client";

import { sourceFrom } from "@/utils/visualisation/source";
import { useEffect, useState } from "react";
import { Loader2, Save, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { LoadingLabel } from "@/components/loading/loading-label";
import { button, field, iconButton } from "@/components/workflow/canvas/styles";
import type { Chart, SavedQuery } from "@/dto/visualisation/dashboard";
import { DashboardService } from "@/services/visualisation/dashboards";
import {
  showErrorToast, showLoadingError, showLoadingSuccess, showLoadingToast, showSuccessToast,
} from "@/utils/toaster/toaster";
import { useQuestion } from "../use-question";

const service = new DashboardService();

/** Charts kept to start others from: use one, keep this one, delete one (T3.8.8). */
export function SavedQueries({
  sourceKey, chart, onUse,
}: {
  // of this source; null: of every one
  sourceKey: string | null;
  // what would be saved; null: it isn't whole yet
  chart: Chart | null;
  onUse: (chart: Chart) => void;
}) {
  const t = useTranslations("visualisation.saved");
  const tc = useTranslations("common");
  const ask = useQuestion();
  const [times, setTimes] = useState(0);
  const key = `${sourceKey ?? "all"}|${times}`;
  const [loaded, setLoaded] = useState<{ key: string; items: SavedQuery[] | null } | null>(null);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    service
      .savedQueries(sourceKey ? sourceFrom(sourceKey) : undefined)
      .then((items) => !cancelled && setLoaded({ key, items }))
      .catch(() => !cancelled && setLoaded({ key, items: null }));
    return () => {
      cancelled = true;
    };
  }, [key, sourceKey]);

  async function save() {
    if (!chart || saving) return;
    if (!name.trim()) return showErrorToast(t("nameRequired"));
    setSaving(true);
    try {
      await service.saveQuery(name.trim(), chart);
      showSuccessToast(t("done"));
      setName("");
      setTimes((n) => n + 1);
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  function remove(query: SavedQuery) {
    ask({
      title: t("deleteTitle"),
      message: t("deleteBody", { name: query.name }),
      confirmText: tc("delete"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        setDeleting(query.id);
        const toastId = showLoadingToast(tc("deleting"));
        try {
          await service.removeQuery(query.id);
          showLoadingSuccess(toastId, t("deleted"));
          setTimes((n) => n + 1);
        } catch (e) {
          showLoadingError(toastId, e instanceof Error ? e.message : t("deleteFailed"));
        } finally {
          setDeleting(null);
        }
      },
    });
  }

  const items = loaded?.key === key ? loaded.items : undefined;
  return (
    <details className="rounded-md border border-border">
      <summary className="cursor-pointer rounded-md px-3 py-2 text-sm font-medium text-foreground hover:bg-accent">{t("title")}</summary>
      <div className="flex flex-col gap-3 border-t border-border p-3">
        {items === undefined ? (
          <p className="text-sm text-muted-foreground">
            <LoadingLabel label={tc("loading")} />
          </p>
        ) : items === null ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm text-destructive">{t("loadFailed")}</p>
            <button type="button" className={button} onClick={() => setTimes((n) => n + 1)}>
              {tc("retry")}
            </button>
          </div>
        ) : items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("empty")}</p>
        ) : (
          <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto">
            {items.map((q) => (
              <li key={q.id} className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onUse(q.definition)}
                  title={t("use", { name: q.name })}
                  className="min-w-0 flex-1 cursor-pointer rounded-md px-2 py-1.5 text-start text-sm text-foreground hover:bg-accent"
                >
                  <bdi className="block truncate">{q.name}</bdi>
                </button>
                {q.can_delete && (
                  <button
                    type="button"
                    className={`${iconButton} hover:text-destructive`}
                    disabled={deleting !== null}
                    aria-busy={deleting === q.id}
                    onClick={() => remove(q)}
                    aria-label={t("delete", { name: q.name })}
                    title={t("delete", { name: q.name })}
                  >
                    {deleting === q.id ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {sourceKey !== null && (
          <div className="flex items-end gap-2">
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">
              {t("name")}
              <input
                value={name}
                maxLength={120}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  void save();
                }}
                disabled={saving}
                className={field}
              />
            </label>
            <button type="button" className={button} onClick={() => void save()} disabled={saving || !chart || !name.trim()}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
              {saving ? tc("saving") : t("save")}
            </button>
          </div>
        )}
      </div>
    </details>
  );
}
