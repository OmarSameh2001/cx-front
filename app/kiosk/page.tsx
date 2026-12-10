"use client";

// A kiosk tablet (T2.10.18, T2.10.19). Unpaired, it asks for the code staff
// made on the Organisation page. Paired, it shows its form to whoever walks
// up, starts again after each response or when left half-answered, and keeps
// answers on the tablet while offline, sending each one once when it can.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CloudOff, Loader2, MonitorSmartphone } from "lucide-react";
import { useTranslations } from "next-intl";

import { FormLanguageProvider } from "@/components/form/answer/form-language";
import { PublicFormView, type KioskMode } from "@/components/form/answer/public-form-view";
import type { KioskInfo, KioskSubmitRequest } from "@/dto/kiosk/kiosk";
import type { PublicSubmitRequest } from "@/dto/public/public";
import { HttpError } from "@/services/http";
import { KioskDeviceService } from "@/services/kiosk/kiosks";
import { kioskStore, newClientId, sendLater } from "@/utils/kiosk/kiosk-store";
import { LoadingLabel } from "@/components/loading/loading-label";
import { showErrorToast } from "@/utils/toaster/toaster";

const device = new KioskDeviceService();
const SYNC_EVERY_MS = 20_000;

export default function KioskPage() {
  const t = useTranslations("publicForm.kiosk");
  const tc = useTranslations("common");
  // read in the browser only: the server renders "loading"
  const [token, setToken] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage exists only after mount
    setToken(kioskStore.token());
    // the page and its files stay on the tablet for when it is offline
    if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/kiosk-sw.js", { scope: "/kiosk" }).catch(() => {});
  }, []);

  if (token === undefined) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-muted-foreground">
        <LoadingLabel label={tc("loading")} />
      </div>
    );
  }
  if (!token) return <Pairing onPaired={setToken} />;
  return (
    <FormLanguageProvider>
      <KioskRunner
        token={token}
        onUnpaired={() => {
          kioskStore.forget();
          setToken(null);
          showErrorToast(t("unpaired"));
        }}
      />
    </FormLanguageProvider>
  );
}

function Pairing({ onPaired }: { onPaired: (token: string) => void }) {
  const t = useTranslations("publicForm.kiosk");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  async function pair() {
    setBusy(true);
    try {
      const { device_token } = await device.pair(code);
      kioskStore.setToken(device_token);
      onPaired(device_token);
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("pairFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-muted/40 flex items-center justify-center px-4">
      <form
        className="w-full max-w-sm rounded-lg bg-card text-card-foreground border border-border p-6 flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void pair();
        }}
      >
        <div className="flex items-center gap-2">
          <MonitorSmartphone className="h-5 w-5 text-primary" aria-hidden="true" />
          <h1 className="text-lg font-semibold text-foreground">{t("pairTitle")}</h1>
        </div>
        <p className="text-sm text-muted-foreground">{t("pairHint")}</p>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          {t("code")}
          <input
            dir="ltr"
            value={code}
            autoComplete="off"
            autoCapitalize="characters"
            maxLength={16}
            onChange={(e) => setCode(e.target.value)}
            disabled={busy}
            className="w-full px-3 py-3 rounded-md border border-border bg-background outline-none focus:border-primary text-xl tracking-widest font-mono text-foreground"
          />
        </label>
        <button
          type="submit"
          disabled={busy || code.trim().length < 6}
          className="inline-flex items-center justify-center gap-1.5 px-4 py-3 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-50"
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {busy ? t("pairing") : t("pair")}
        </button>
      </form>
    </div>
  );
}

function KioskRunner({ token, onUnpaired }: { token: string; onUnpaired: () => void }) {
  const t = useTranslations("publicForm.kiosk");
  const [info, setInfo] = useState<KioskInfo | null>(() => kioskStore.form()?.kiosk ?? null);
  const [round, setRound] = useState(0);
  const [waiting, setWaiting] = useState(() => kioskStore.queue().length);
  const [dropped, setDropped] = useState(() => kioskStore.dropped());
  const [online, setOnline] = useState(() => navigator.onLine);
  const unpaired = useRef(onUnpaired);
  const resetMs = useRef(8_000);
  useEffect(() => {
    unpaired.current = onUnpaired;
    resetMs.current = (info?.reset_seconds ?? 8) * 1000;
  });

  const refreshCounts = useCallback(() => {
    setWaiting(kioskStore.queue().length);
    setDropped(kioskStore.dropped());
  }, []);

  // send what was kept offline, oldest first, each under its own id
  const syncing = useRef(false);
  const sync = useCallback(async () => {
    if (syncing.current) return;
    syncing.current = true;
    try {
      for (const item of kioskStore.queue()) {
        try {
          await device.submit(token, item);
          kioskStore.remove(item.client_id);
        } catch (e) {
          const status = e instanceof HttpError ? e.status : 0;
          if (status === 401) {
            unpaired.current();
            break;
          }
          if (sendLater(status)) break;
          // refused for good (the form closed, a question changed): not sent again
          kioskStore.remove(item.client_id);
          kioskStore.addDropped();
        }
      }
    } finally {
      syncing.current = false;
      refreshCounts();
    }
  }, [token, refreshCounts]);

  useEffect(() => {
    const goOnline = () => {
      setOnline(true);
      void sync();
    };
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    const timer = window.setInterval(() => void sync(), SYNC_EVERY_MS);
    void sync();
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
      window.clearInterval(timer);
    };
  }, [sync]);

  // a half-answered form left alone is cleared for the next person
  const touched = useRef(0);
  useEffect(() => {
    const touch = () => {
      touched.current = Date.now();
    };
    const events = ["pointerdown", "keydown", "input"] as const;
    events.forEach((e) => window.addEventListener(e, touch, { passive: true }));
    const timer = window.setInterval(() => {
      const idle = (info?.idle_seconds ?? 90) * 1000;
      if (touched.current && Date.now() - touched.current > idle) {
        touched.current = 0;
        setRound((r) => r + 1);
        window.scrollTo({ top: 0 });
      }
    }, 5_000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, touch));
      window.clearInterval(timer);
    };
  }, [info?.idle_seconds]);

  const mode: KioskMode = useMemo(
    () => ({
      load: async () => {
        try {
          const loaded = await device.load(token);
          kioskStore.setForm(loaded);
          setInfo(loaded.kiosk);
          return loaded.form;
        } catch (e) {
          const status = e instanceof HttpError ? e.status : 0;
          if (status === 401) unpaired.current();
          // offline: the last form this tablet loaded
          const kept = kioskStore.form();
          if (sendLater(status) && kept) return kept.form;
          throw e;
        }
      },
      submit: async (payload: PublicSubmitRequest) => {
        const item: KioskSubmitRequest = { ...payload, client_id: newClientId(), answered_at: new Date().toISOString() };
        try {
          const res = await device.submit(token, item);
          return { submission_id: res.submission_id, ending: res.ending ?? null };
        } catch (e) {
          const status = e instanceof HttpError ? e.status : 0;
          // kept on the tablet and sent when the connection is back
          if (sendLater(status) || status === 401) {
            kioskStore.enqueue(item);
            refreshCounts();
            if (status === 401) unpaired.current();
            return null;
          }
          throw e;
        }
      },
      onDone: () => {
        touched.current = 0;
        window.setTimeout(() => {
          setRound((r) => r + 1);
          window.scrollTo({ top: 0 });
        }, resetMs.current);
      },
    }),
    [token, refreshCounts]
  );

  const formToken = info?.form_token ?? kioskStore.form()?.kiosk.form_token ?? "";

  return (
    <div className="min-h-screen flex flex-col">
      <div
        data-testid="kiosk-bar"
        className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 border-b border-border bg-card text-xs text-muted-foreground"
      >
        {info && (
          <span className="font-medium text-foreground">
            <bdi>{info.name}</bdi> · <bdi>{info.branch_name}</bdi>
          </span>
        )}
        {!online && (
          <span className="inline-flex items-center gap-1 text-destructive">
            <CloudOff className="h-3.5 w-3.5" aria-hidden="true" />
            {t("offline")}
          </span>
        )}
        {waiting > 0 && <span role="status">{t("waiting", { count: waiting })}</span>}
        {dropped > 0 && <span>{t("dropped", { count: dropped })}</span>}
      </div>
      {/* a new key starts the form afresh for the next person */}
      <PublicFormView key={`${round}:${formToken}`} token={formToken} kiosk={mode} />
    </div>
  );
}
