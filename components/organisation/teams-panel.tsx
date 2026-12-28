"use client";

// The organisation's own Microsoft Teams webhook (T3.6.7): messages sent on
// the Teams channel go to this organisation's channel only. Admin only. The
// address is stored encrypted and never shown again, only its last characters.

import { useCallback, useEffect, useState } from "react";
import { Loader2, RotateCw, Save, Send, Trash2, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { LoadingLabel } from "@/components/loading/loading-label";
import type { TeamsSettings } from "@/dto/teams/teams";
import { TeamsService } from "@/services/teams/teams";
import {
  showConfirmToast,
  showErrorToast,
  showLoadingError,
  showLoadingSuccess,
  showLoadingToast,
  showSuccessToast,
  showWarningToast,
} from "@/utils/toaster/toaster";

const service = new TeamsService();

const inputCls =
  "w-full px-3 py-2 rounded-md border border-border bg-background outline-none focus:border-primary text-sm text-foreground disabled:opacity-60";
const buttonCls =
  "inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-sm font-medium disabled:opacity-50";

export default function TeamsPanel() {
  const t = useTranslations("organisation.teams");
  const tc = useTranslations("common");
  const { isAdmin, user } = useAuth();
  const allowed = isAdmin || !!user?.is_platform_admin;
  const [settings, setSettings] = useState<TeamsSettings | null>(null);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState<"save" | "test" | "clear" | null>(null);
  const [failed, setFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const load = useCallback(
    () =>
      service
        .getSettings()
        .then(setSettings)
        .catch((e) => {
          setFailed(true);
          showErrorToast(e instanceof Error ? e.message : t("loadFailed"));
        }),
    [t],
  );

  useEffect(() => {
    if (allowed) void load();
  }, [allowed, load]);

  if (!allowed) return null;

  async function retry() {
    setRetrying(true);
    await load();
    setRetrying(false);
  }

  async function save() {
    const toastId = showLoadingToast(tc("saving"));
    setBusy("save");
    try {
      const saved = await service.setWebhook(url.trim());
      setSettings((s) => ({ ...s, ...saved }));
      setUrl("");
      showLoadingSuccess(toastId, t("saved"));
    } catch (e) {
      showLoadingError(toastId, e instanceof Error ? e.message : t("saveFailed"));
    } finally {
      setBusy(null);
    }
  }

  async function test() {
    setBusy("test");
    try {
      const result = await service.test();
      if (result.ok && settings?.channel_on === false) showWarningToast(t("testOkOff"));
      else if (result.ok) showSuccessToast(t("testOk"));
      else showErrorToast(t(result.error === "unreachable" ? "testUnreachable" : "testRejected"));
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("testFailed"));
    } finally {
      setBusy(null);
    }
  }

  function clear() {
    showConfirmToast({
      title: t("clearTitle"),
      message: t("clearBody"),
      confirmText: tc("remove"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        const toastId = showLoadingToast(tc("deleting"));
        setBusy("clear");
        try {
          const cleared = await service.clearWebhook();
          setSettings((s) => ({ ...s, ...cleared }));
          showLoadingSuccess(toastId, t("cleared"));
        } catch (e) {
          showLoadingError(toastId, e instanceof Error ? e.message : t("clearFailed"));
        } finally {
          setBusy(null);
        }
      },
    });
  }

  return (
    <section
      aria-labelledby="teams-title"
      className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5 flex flex-col gap-3"
    >
      <div>
        <h2 id="teams-title" className="text-base font-semibold text-foreground">
          {t("title")}
        </h2>
        <p className="text-xs text-muted-foreground">{t("hint")}</p>
      </div>

      {settings === null && failed ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-destructive">{t("loadFailed")}</p>
          <button
            type="button"
            onClick={() => void retry()}
            disabled={retrying}
            className={`${buttonCls} border border-border bg-background text-foreground hover:bg-accent`}
          >
            {retrying ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RotateCw className="h-4 w-4" aria-hidden="true" />}
            {tc("retry")}
          </button>
        </div>
      ) : settings === null ? (
        <LoadingLabel label={tc("loading")} />
      ) : (
        <>
          <p className="text-sm text-foreground">
            {settings.configured ? t("current", { masked: settings.webhook_masked ?? "" }) : t("none")}
          </p>
          {/* a test posts to the webhook itself: it works even with the channel off */}
          {settings.channel_on === false && (
            <p role="note" className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-foreground">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {t("channelOff")}
            </p>
          )}
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (url.trim() && !busy) void save();
            }}
          >
            <label className="flex flex-col gap-1 text-xs text-muted-foreground flex-1 min-w-full sm:min-w-64">
              {settings.configured ? t("replace") : t("webhook")}
              <input
                type="url"
                dir="ltr"
                autoComplete="off"
                value={url}
                placeholder="https://....environment.api.powerplatform.com/..."
                onChange={(e) => setUrl(e.target.value)}
                disabled={busy !== null}
                className={inputCls}
              />
            </label>
            <button
              type="submit"
              disabled={busy !== null || !url.trim()}
              className={`${buttonCls} bg-primary text-primary-foreground hover:bg-primary/90`}
            >
              {busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
              {busy === "save" ? tc("saving") : tc("save")}
            </button>
            {settings.configured && (
              <>
                <button
                  type="button"
                  onClick={() => void test()}
                  disabled={busy !== null}
                  className={`${buttonCls} border border-border bg-background text-foreground hover:bg-accent`}
                >
                  {busy === "test" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
                  {busy === "test" ? t("testing") : t("test")}
                </button>
                <button
                  type="button"
                  onClick={clear}
                  disabled={busy !== null}
                  className={`${buttonCls} border border-border bg-background text-destructive hover:bg-accent`}
                >
                  {busy === "clear" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
                  {tc("remove")}
                </button>
              </>
            )}
          </form>
          <p className="text-xs text-muted-foreground break-words">{t("secretHint")}</p>
        </>
      )}
    </section>
  );
}
