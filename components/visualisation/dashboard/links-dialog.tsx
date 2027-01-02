"use client";

import { useCallback, useState } from "react";
import { Copy, Link2, Loader2, Trash2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { field, iconButton, primaryButton } from "@/components/workflow/canvas/styles";
import { formatLocale } from "@/i18n/dynamic";
import type { DashboardLink } from "@/dto/visualisation/dashboard";
import { DashboardService } from "@/services/visualisation/dashboards";
import { showConfirmToast, showErrorToast, showLoadingError, showLoadingSuccess, showLoadingToast, showSuccessToast } from "@/utils/toaster/toaster";
import { DialogFrame } from "./dialog-frame";
import { useOpened } from "./use-opened";

const service = new DashboardService();
const DAYS = [1, 7, 30, 90];

/** Links that open the dashboard for colleagues until they expire (T4.9.3). */
export function LinksDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const t = useTranslations("visualisation.links");
  const tc = useTranslations("common");
  const locale = formatLocale(useLocale());
  const { opened, retry } = useOpened(useCallback(() => service.links(id), [id]));
  const [days, setDays] = useState(7);
  // what was made or taken back since they were read
  const [added, setAdded] = useState<DashboardLink[]>([]);
  const [removed, setRemoved] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);

  async function copy(link: DashboardLink) {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/visualisation/shared/${link.token}`);
      showSuccessToast(t("copied"));
    } catch {
      showErrorToast(t("copyFailed"));
    }
  }
  async function create() {
    setBusy(true);
    try {
      const link = await service.createLink(id, days);
      setAdded((now) => [link, ...now]);
      await copy(link);
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : tc("unknownError"));
    } finally {
      setBusy(false);
    }
  }
  async function remove(link: DashboardLink) {
    setBusy(true);
    const toastId = showLoadingToast(tc("deleting"));
    try {
      await service.revokeLink(id, link.id);
      setRemoved((now) => [...now, link.id]);
      showLoadingSuccess(toastId, t("revoked"));
    } catch (e) {
      showLoadingError(toastId, e instanceof Error ? e.message : tc("unknownError"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <DialogFrame title={t("title")} hint={t("hint")} busy={busy} opened={opened} retry={retry} onClose={onClose}>
      {(stored) => {
        const links = [...added, ...stored].filter((l) => !removed.includes(l.id));
        return (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <select value={days} onChange={(e) => setDays(Number(e.target.value))} disabled={busy} aria-label={t("lasts")} className={`${field} w-auto! cursor-pointer`}>
                {DAYS.map((n) => <option key={n} value={n}>{t("days", { count: n })}</option>)}
              </select>
              <button type="button" className={primaryButton} disabled={busy} onClick={() => void create()}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Link2 className="h-4 w-4" aria-hidden="true" />}
                {t("create")}
              </button>
            </div>
            {links.length === 0 && <p className="text-sm text-muted-foreground">{t("none")}</p>}
            <ul className="flex flex-col gap-2">
              {links.map((link) => {
                const until = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(link.expires_at));
                return (
                  <li key={link.id} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 text-sm text-foreground">{link.works ? t("until", { at: until }) : t("stopped")}</span>
                    <button type="button" className={iconButton} disabled={busy || !link.works} onClick={() => void copy(link)} aria-label={t("copy", { at: until })} title={t("copy", { at: until })}>
                      <Copy className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button" className={`${iconButton} hover:text-destructive`} disabled={busy} aria-label={t("revoke", { at: until })} title={t("revoke", { at: until })}
                      onClick={() => showConfirmToast({ title: t("revokeTitle"), message: t("revokeBody"), confirmText: t("revokeIt"), cancelText: tc("cancel"), onConfirm: () => void remove(link) })}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        );
      }}
    </DialogFrame>
  );
}
