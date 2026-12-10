"use client";

// The organisation's own answer lists for picker questions (T2.10.10):
// product lines, departments, regions... One item per line, written as
// "code | English | Arabic" (a sheet's three columns pasted in work too).
// The code is what answers keep, so it shouldn't change once forms use it.

import { useCallback, useEffect, useState } from "react";
import { ListPlus, Loader2, Pencil, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import type { LookupItem, LookupListSummary } from "@/dto/lookup/lookup-list";
import { LookupListService } from "@/services/lookup/lookup-lists";
import {
  showConfirmToast,
  showErrorToast,
  showLoadingError,
  showLoadingSuccess,
  showLoadingToast,
  showSuccessToast,
} from "@/utils/toaster/toaster";

const service = new LookupListService();

const inputCls =
  "w-full px-3 py-2 rounded-md border border-border bg-background outline-none focus:border-primary text-sm text-foreground disabled:opacity-60";

/** Lines of "code | English | Arabic" (or tab-separated) as items, or the line that doesn't fit. */
export function parseItems(text: string): { items: LookupItem[]; badLine: number | null } {
  const items: LookupItem[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const parts = line.split(line.includes("\t") ? "\t" : "|").map((p) => p.trim());
    const [code, en, ar] = parts;
    if (!code || !en || !/^[A-Za-z0-9_.-]{1,64}$/.test(code)) return { items, badLine: i + 1 };
    items.push({ code, en, ...(ar ? { ar } : {}) });
  }
  return { items, badLine: null };
}

const itemsText = (items: LookupItem[]) => items.map((i) => [i.code, i.en, i.ar ?? ""].join(" | ").replace(/ \| $/, "")).join("\n");

export default function LookupListsPanel() {
  const t = useTranslations("organisation.lookupLists");
  const tc = useTranslations("common");
  const { permissions, isAdmin } = useAuth();
  const can = (action: string) => isAdmin || !!permissions[`lookup_lists:${action}`];
  const [lists, setLists] = useState<LookupListSummary[] | null>(null);
  const [editing, setEditing] = useState<{ id: number | null; name: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadingId, setLoadingId] = useState<number | null>(null);

  const load = useCallback(() => {
    service
      .list()
      .then(setLists)
      .catch((e) => showErrorToast(e instanceof Error ? e.message : t("loadFailed")));
  }, [t]);
  useEffect(() => {
    if (can("read")) load();
    // the permissions don't change while the page is open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  if (!can("read")) return null;

  async function open(id: number) {
    setLoadingId(id);
    try {
      const list = await service.getById(id);
      setEditing({ id, name: list.name, text: itemsText(list.items) });
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("loadFailed"));
    } finally {
      setLoadingId(null);
    }
  }

  async function save() {
    if (!editing) return;
    const { items, badLine } = parseItems(editing.text);
    if (badLine != null) return showErrorToast(t("badLine", { line: badLine }));
    if (!editing.name.trim() || items.length === 0) return showErrorToast(t("needsNameAndItems"));
    setSaving(true);
    try {
      const payload = { name: editing.name.trim(), items };
      if (editing.id == null) await service.create(payload);
      else await service.update(editing.id, payload);
      showSuccessToast(t("saved"));
      setEditing(null);
      load();
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  function remove(list: LookupListSummary) {
    showConfirmToast({
      title: t("deleteTitle"),
      message: t("deleteBody", { name: list.name }),
      confirmText: tc("delete"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        const toastId = showLoadingToast(tc("deleting"));
        try {
          await service.remove(list.id);
          showLoadingSuccess(toastId, t("deleted"));
          load();
        } catch (e) {
          showLoadingError(toastId, e instanceof Error ? e.message : t("deleteFailed"));
        }
      },
    });
  }

  return (
    <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5 flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-foreground">{t("title")}</h2>
          <p className="text-xs text-muted-foreground">{t("hint")}</p>
        </div>
        {can("create") && !editing && (
          <button
            type="button"
            onClick={() => setEditing({ id: null, name: "", text: "" })}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90"
          >
            <ListPlus className="h-4 w-4" />
            {t("new")}
          </button>
        )}
      </div>

      {editing && (
        <div className="flex flex-col gap-3 rounded-md border border-border p-4">
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            {t("name")}
            <input value={editing.name} maxLength={120} onChange={(e) => setEditing({ ...editing, name: e.target.value })} className={inputCls} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            {t("items")}
            <textarea
              dir="auto"
              rows={8}
              value={editing.text}
              placeholder={t("itemsPlaceholder")}
              onChange={(e) => setEditing({ ...editing, text: e.target.value })}
              className={`${inputCls} font-mono resize-y`}
            />
          </label>
          <p className="text-xs text-muted-foreground">{t("itemsHint")}</p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-50"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {saving ? tc("saving") : tc("save")}
            </button>
            <button
              type="button"
              onClick={() => setEditing(null)}
              disabled={saving}
              className="px-4 py-2 rounded-md border border-border bg-background text-sm text-foreground hover:bg-accent disabled:opacity-50"
            >
              {tc("cancel")}
            </button>
          </div>
        </div>
      )}

      {lists && lists.length === 0 && !editing && <p className="text-sm text-muted-foreground">{t("empty")}</p>}
      {lists && lists.length > 0 && (
        <ul className="flex flex-col divide-y divide-border">
          {lists.map((list) => (
            <li key={list.id} className="flex items-center gap-2 py-2">
              <span className="flex-1 min-w-0 text-sm text-foreground break-words">
                <bdi>{list.name}</bdi> <span className="text-muted-foreground">· {t("count", { count: list.item_count })}</span>
              </span>
              {can("update") && (
                <button
                  type="button"
                  onClick={() => void open(list.id)}
                  disabled={loadingId === list.id}
                  aria-label={t("edit", { name: list.name })}
                  className="p-2 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent disabled:opacity-50"
                >
                  {loadingId === list.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Pencil className="h-4 w-4" />}
                </button>
              )}
              {can("delete") && (
                <button
                  type="button"
                  onClick={() => remove(list)}
                  aria-label={t("delete", { name: list.name })}
                  className="p-2 rounded-md text-muted-foreground hover:text-destructive hover:bg-accent"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
