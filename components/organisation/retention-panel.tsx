"use client";

// How long the organisation keeps responses (T2.10.24): after the period they
// are deleted or anonymised each day. Admin only. Audit entries are kept.

import { useCallback, useEffect, useState } from "react";
import { Loader2, Save } from "lucide-react";
import { useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { LoadingLabel } from "@/components/loading/loading-label";
import type { RetentionAction, RetentionSettings } from "@/dto/retention/retention";
import { RetentionService } from "@/services/retention/retention";
import {
  showConfirmToast,
  showErrorToast,
  showLoadingError,
  showLoadingSuccess,
  showLoadingToast,
} from "@/utils/toaster/toaster";

const service = new RetentionService();

const inputCls =
  "w-full px-3 py-2 rounded-md border border-border bg-background outline-none focus:border-primary text-sm text-foreground disabled:opacity-60";

const MIN_DAYS = 30;
const MAX_DAYS = 36500;

export default function RetentionPanel() {
  const t = useTranslations("organisation.retention");
  const tc = useTranslations("common");
  const { isAdmin, user } = useAuth();
  const allowed = isAdmin || !!user?.is_platform_admin;
  const [saved, setSaved] = useState<RetentionSettings | null>(null);
  const [days, setDays] = useState("");
  const [action, setAction] = useState<RetentionAction>("anonymise");
  const [saving, setSaving] = useState(false);

  const show = useCallback((s: RetentionSettings) => {
    setSaved(s);
    setDays(s.retention_days === null ? "" : String(s.retention_days));
    setAction(s.retention_action);
  }, []);

  useEffect(() => {
    if (!allowed) return;
    service
      .getSettings()
      .then(show)
      .catch((e) => showErrorToast(e instanceof Error ? e.message : t("loadFailed")));
  }, [allowed, show, t]);

  if (!allowed) return null;

  const parsed = days.trim() === "" ? null : Number(days);
  const valid = parsed === null || (Number.isInteger(parsed) && parsed >= MIN_DAYS && parsed <= MAX_DAYS);
  const changed = !!saved && (parsed !== saved.retention_days || action !== saved.retention_action);

  async function save() {
    const toastId = showLoadingToast(tc("saving"));
    setSaving(true);
    try {
      show(await service.saveSettings({ retention_days: parsed, retention_action: action }));
      showLoadingSuccess(toastId, t("saved"));
    } catch (e) {
      showLoadingError(toastId, e instanceof Error ? e.message : t("saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  function submit() {
    if (!valid || !changed) return;
    if (parsed === null) {
      void save();
      return;
    }
    // responses older than the period go at the next daily run
    showConfirmToast({
      title: t("confirmTitle"),
      message: t(action === "delete" ? "confirmDelete" : "confirmAnonymise", { days: parsed }),
      confirmText: tc("save"),
      cancelText: tc("cancel"),
      onConfirm: save,
    });
  }

  return (
    <section
      aria-labelledby="retention-title"
      className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5 flex flex-col gap-3"
    >
      <div>
        <h2 id="retention-title" className="text-base font-semibold text-foreground">
          {t("title")}
        </h2>
        <p className="text-xs text-muted-foreground">{t("hint")}</p>
      </div>

      {saved === null ? (
        <LoadingLabel label={tc("loading")} />
      ) : (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <label className="flex flex-col gap-1 text-xs text-muted-foreground w-48">
            {t("days")}
            <input
              type="number"
              inputMode="numeric"
              min={MIN_DAYS}
              max={MAX_DAYS}
              value={days}
              placeholder={t("forever")}
              onChange={(e) => setDays(e.target.value)}
              disabled={saving}
              aria-invalid={!valid}
              className={inputCls}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground w-48">
            {t("action")}
            <select
              value={action}
              onChange={(e) => setAction(e.target.value as RetentionAction)}
              disabled={saving}
              className={inputCls}
            >
              <option value="anonymise">{t("anonymise")}</option>
              <option value="delete">{t("delete")}</option>
            </select>
          </label>
          <button
            type="submit"
            disabled={saving || !valid || !changed}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-50"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
            {saving ? tc("saving") : tc("save")}
          </button>
        </form>
      )}
      {!valid && <p className="text-xs text-destructive">{t("range", { min: MIN_DAYS, max: MAX_DAYS })}</p>}
      <p className="text-xs text-muted-foreground">{t("auditKept")}</p>
    </section>
  );
}
