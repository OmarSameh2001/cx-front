"use client";

// Kiosk tablets at branches (T2.10.18): each answers one form for one branch.
// Staff add one here, then make a pairing code and type it on the tablet at
// /kiosk. A new code unpairs the tablet paired before.

import { useCallback, useEffect, useState } from "react";
import { KeyRound, Loader2, MonitorSmartphone, Pause, Play, Trash2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import type { Kiosk, KioskPairingCode } from "@/dto/kiosk/kiosk";
import type { LookupResult, UnitLookupResult } from "@/dto/lookup/lookup";
import { formatLocale } from "@/i18n/dynamic";
import { KioskService } from "@/services/kiosk/kiosks";
import { LookupService } from "@/services/lookup/lookup";
import {
  showConfirmToast,
  showErrorToast,
  showLoadingError,
  showLoadingSuccess,
  showLoadingToast,
  showSuccessToast,
} from "@/utils/toaster/toaster";

const service = new KioskService();
const lookups = new LookupService();

const inputCls =
  "w-full px-3 py-2 rounded-md border border-border bg-background outline-none focus:border-primary text-sm text-foreground disabled:opacity-60";

export default function KiosksPanel() {
  const t = useTranslations("organisation.kiosks");
  const tc = useTranslations("common");
  const locale = useLocale();
  const { permissions, isAdmin } = useAuth();
  const can = (action: string) => isAdmin || !!permissions[`kiosks:${action}`];
  const [kiosks, setKiosks] = useState<Kiosk[] | null>(null);
  const [adding, setAdding] = useState<{ name: string; form_id: string; unit_id: string } | null>(null);
  const [forms, setForms] = useState<LookupResult[]>([]);
  const [branches, setBranches] = useState<UnitLookupResult[]>([]);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [code, setCode] = useState<{ id: number; pairing: KioskPairingCode } | null>(null);

  const load = useCallback(() => {
    service
      .list()
      .then(setKiosks)
      .catch((e) => showErrorToast(e instanceof Error ? e.message : t("loadFailed")));
  }, [t]);
  useEffect(() => {
    if (can("read")) load();
    // the permissions don't change while the page is open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  if (!can("read")) return null;

  async function startAdding() {
    setAdding({ name: "", form_id: "", unit_id: "" });
    try {
      const [f, b] = await Promise.all([lookups.forms(undefined, 100), lookups.units(undefined, 100, "branch")]);
      setForms(f);
      setBranches(b);
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("loadFailed"));
    }
  }

  async function save() {
    if (!adding) return;
    if (!adding.name.trim() || !adding.form_id || !adding.unit_id) return showErrorToast(t("needsAll"));
    setSaving(true);
    try {
      await service.create({ name: adding.name.trim(), form_id: Number(adding.form_id), unit_id: Number(adding.unit_id) });
      showSuccessToast(t("added"));
      setAdding(null);
      load();
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function pair(kiosk: Kiosk) {
    setBusyId(kiosk.id);
    try {
      setCode({ id: kiosk.id, pairing: await service.startPairing(kiosk.id) });
      load();
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("saveFailed"));
    } finally {
      setBusyId(null);
    }
  }

  function askToPair(kiosk: Kiosk) {
    if (!kiosk.paired) return void pair(kiosk);
    showConfirmToast({
      title: t("repairTitle"),
      message: t("repairBody", { name: kiosk.name }),
      confirmText: t("pair"),
      cancelText: tc("cancel"),
      onConfirm: () => void pair(kiosk),
    });
  }

  async function toggle(kiosk: Kiosk) {
    setBusyId(kiosk.id);
    try {
      await service.update(kiosk.id, { is_active: !kiosk.is_active });
      load();
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("saveFailed"));
    } finally {
      setBusyId(null);
    }
  }

  function remove(kiosk: Kiosk) {
    showConfirmToast({
      title: t("deleteTitle"),
      message: t("deleteBody", { name: kiosk.name }),
      confirmText: tc("delete"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        const toastId = showLoadingToast(tc("deleting"));
        try {
          await service.remove(kiosk.id);
          showLoadingSuccess(toastId, t("deleted"));
          load();
        } catch (e) {
          showLoadingError(toastId, e instanceof Error ? e.message : t("deleteFailed"));
        }
      },
    });
  }

  const when = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString(formatLocale(locale), { dateStyle: "medium", timeStyle: "short" }) : "";

  return (
    <section
      aria-labelledby="kiosks-title"
      className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5 flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="kiosks-title" className="text-base font-semibold text-foreground">
            {t("title")}
          </h2>
          <p className="text-xs text-muted-foreground">{t("hint")}</p>
        </div>
        {can("create") && !adding && (
          <button
            type="button"
            onClick={() => void startAdding()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90"
          >
            <MonitorSmartphone className="h-4 w-4" aria-hidden="true" />
            {t("new")}
          </button>
        )}
      </div>

      {adding && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-md border border-border p-4">
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            {t("name")}
            <input value={adding.name} maxLength={120} onChange={(e) => setAdding({ ...adding, name: e.target.value })} className={inputCls} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            {t("form")}
            <select value={adding.form_id} onChange={(e) => setAdding({ ...adding, form_id: e.target.value })} className={inputCls}>
              <option value="">{t("pick")}</option>
              {forms.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            {t("branch")}
            <select value={adding.unit_id} onChange={(e) => setAdding({ ...adding, unit_id: e.target.value })} className={inputCls}>
              <option value="">{t("pick")}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <div className="flex gap-2 sm:col-span-3">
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
              onClick={() => setAdding(null)}
              disabled={saving}
              className="px-4 py-2 rounded-md border border-border bg-background text-sm text-foreground hover:bg-accent disabled:opacity-50"
            >
              {tc("cancel")}
            </button>
          </div>
        </div>
      )}

      {kiosks && kiosks.length === 0 && !adding && <p className="text-sm text-muted-foreground">{t("empty")}</p>}
      {kiosks && kiosks.length > 0 && (
        <ul className="flex flex-col divide-y divide-border">
          {kiosks.map((k) => (
            <li key={k.id} className="flex flex-col gap-2 py-3" data-testid="kiosk">
              <div className="flex flex-wrap items-center gap-2">
                <span className="flex-1 min-w-0 text-sm text-foreground break-words">
                  <bdi className="font-medium">{k.name}</bdi>{" "}
                  <span className="text-muted-foreground">
                    · <bdi>{k.form_name}</bdi> · <bdi>{k.unit_name}</bdi>
                  </span>
                </span>
                <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
                  {!k.is_active ? t("paused") : k.paired ? t("pairedSince", { date: when(k.paired_at) }) : t("notPaired")}
                </span>
                {can("update") && (
                  <>
                    <button
                      type="button"
                      onClick={() => askToPair(k)}
                      disabled={busyId === k.id}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border bg-background text-xs text-foreground hover:bg-accent disabled:opacity-50"
                    >
                      {busyId === k.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />}
                      {t("pair")}
                    </button>
                    <button
                      type="button"
                      onClick={() => void toggle(k)}
                      disabled={busyId === k.id}
                      aria-label={k.is_active ? t("pause", { name: k.name }) : t("resume", { name: k.name })}
                      className="p-2 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent disabled:opacity-50"
                    >
                      {k.is_active ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                    </button>
                  </>
                )}
                {can("delete") && (
                  <button
                    type="button"
                    onClick={() => remove(k)}
                    aria-label={t("delete", { name: k.name })}
                    className="p-2 rounded-md text-muted-foreground hover:text-destructive hover:bg-accent"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
              {code?.id === k.id && (
                <p className="text-sm text-foreground" role="status">
                  {t("codeHint", { date: when(code.pairing.expires_at) })}{" "}
                  <span dir="ltr" data-testid="kiosk-code" className="font-mono text-lg tracking-widest">
                    {code.pairing.code}
                  </span>
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
