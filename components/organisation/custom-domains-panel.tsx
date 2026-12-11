"use client";

// The organisation's own domains for its public form links (T2.10.17):
// forms.acme.com instead of the app's address. The admin adds one, creates the
// DNS record shown, and checks it; once verified, links can use it.

import { useCallback, useEffect, useState } from "react";
import { Globe, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import type { CustomDomain } from "@/dto/domain/custom-domain";
import { CustomDomainService } from "@/services/domain/custom-domains";
import {
  showConfirmToast,
  showErrorToast,
  showLoadingError,
  showLoadingSuccess,
  showLoadingToast,
  showSuccessToast,
} from "@/utils/toaster/toaster";

const service = new CustomDomainService();

const inputCls =
  "w-full px-3 py-2 rounded-md border border-border bg-background outline-none focus:border-primary text-sm text-foreground disabled:opacity-60";

export default function CustomDomainsPanel() {
  const t = useTranslations("organisation.customDomains");
  const tc = useTranslations("common");
  const { isAdmin } = useAuth();
  const [domains, setDomains] = useState<CustomDomain[] | null>(null);
  const [hostname, setHostname] = useState("");
  const [adding, setAdding] = useState(false);
  const [checkingId, setCheckingId] = useState<number | null>(null);

  const load = useCallback(() => {
    service
      .list()
      .then(setDomains)
      .catch((e) => showErrorToast(e instanceof Error ? e.message : t("loadFailed")));
  }, [t]);
  useEffect(() => {
    if (isAdmin) load();
  }, [isAdmin, load]);

  if (!isAdmin) return null;

  async function add() {
    if (!hostname.trim()) return;
    setAdding(true);
    try {
      await service.add(hostname.trim());
      showSuccessToast(t("added"));
      setHostname("");
      load();
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("addFailed"));
    } finally {
      setAdding(false);
    }
  }

  async function check(domain: CustomDomain) {
    setCheckingId(domain.id);
    try {
      const fresh = await service.check(domain.id);
      setDomains((all) => all?.map((d) => (d.id === fresh.id ? fresh : d)) ?? null);
      if (fresh.status === "verified") showSuccessToast(t("verifiedNow", { hostname: fresh.hostname }));
      else showErrorToast(t("notYet", { hostname: fresh.hostname }));
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("checkFailed"));
    } finally {
      setCheckingId(null);
    }
  }

  function remove(domain: CustomDomain) {
    showConfirmToast({
      title: t("deleteTitle"),
      message: t("deleteBody", { hostname: domain.hostname }),
      confirmText: tc("delete"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        const toastId = showLoadingToast(tc("deleting"));
        try {
          await service.remove(domain.id);
          showLoadingSuccess(toastId, t("deleted"));
          load();
        } catch (e) {
          showLoadingError(toastId, e instanceof Error ? e.message : t("deleteFailed"));
        }
      },
    });
  }

  return (
    <section
      aria-labelledby="custom-domains-title"
      className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5 flex flex-col gap-3"
    >
      <div>
        <h2 id="custom-domains-title" className="text-base font-semibold text-foreground">
          {t("title")}
        </h2>
        <p className="text-xs text-muted-foreground break-words">{t("hint")}</p>
      </div>

      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <label className="flex flex-col gap-1 text-xs text-muted-foreground flex-1 min-w-full sm:min-w-48">
          {t("hostname")}
          <input
            dir="ltr"
            value={hostname}
            maxLength={253}
            placeholder="forms.example.com"
            onChange={(e) => setHostname(e.target.value)}
            disabled={adding}
            className={inputCls}
          />
        </label>
        <button
          type="submit"
          disabled={adding || !hostname.trim()}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-50"
        >
          {adding ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Globe className="h-4 w-4" aria-hidden="true" />}
          {adding ? t("adding") : t("add")}
        </button>
      </form>

      {domains && domains.length === 0 && <p className="text-sm text-muted-foreground">{t("empty")}</p>}
      {domains && domains.length > 0 && (
        <ul className="flex flex-col divide-y divide-border">
          {domains.map((domain) => (
            <li key={domain.id} className="flex flex-col gap-2 py-3" data-testid="custom-domain">
              <div className="flex items-center gap-2">
                <span dir="ltr" className="flex-1 min-w-0 text-sm font-medium text-foreground break-all">
                  {domain.hostname}
                </span>
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-xs ${
                    domain.status === "verified" ? "border-primary text-primary" : "border-border text-muted-foreground"
                  }`}
                >
                  {domain.status === "verified" ? t("verified") : t("pending")}
                </span>
                {domain.status === "pending" && (
                  <button
                    type="button"
                    onClick={() => void check(domain)}
                    disabled={checkingId === domain.id}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border bg-background text-xs text-foreground hover:bg-accent disabled:opacity-50"
                  >
                    {checkingId === domain.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {checkingId === domain.id ? t("checking") : t("check")}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => remove(domain)}
                  aria-label={t("delete", { hostname: domain.hostname })}
                  className="p-2 rounded-md text-muted-foreground hover:text-destructive hover:bg-accent"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
              {domain.status === "pending" && domain.records.length > 0 && (
                <div className="flex flex-col gap-1">
                  <p className="text-xs text-muted-foreground">{t("recordsHint")}</p>
                  <div className="overflow-x-auto">
                    <table dir="ltr" className="min-w-full text-xs text-foreground">
                      <thead>
                        <tr className="text-muted-foreground">
                          <th className="text-start font-medium pe-4 py-1">{t("recordType")}</th>
                          <th className="text-start font-medium pe-4 py-1">{t("recordName")}</th>
                          <th className="text-start font-medium py-1">{t("recordValue")}</th>
                        </tr>
                      </thead>
                      <tbody className="font-mono">
                        {domain.records.map((r, i) => (
                          <tr key={i}>
                            <td className="pe-4 py-1 whitespace-nowrap">{r.type}</td>
                            <td className="pe-4 py-1 whitespace-nowrap">{r.name}</td>
                            <td className="py-1 break-all">{r.value}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
