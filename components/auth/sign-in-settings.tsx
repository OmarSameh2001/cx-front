"use client";
import { Loader2, ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { SignInSettings, SignInSettingsResponse } from "@/dto/auth/sso";
import { AuthService } from "@/services/auth/auth";
import { HttpError } from "@/services/http";
import { showErrorToast, showSuccessToast } from "@/utils/toaster/toaster";
import { ProviderIcon } from "./sso-buttons";

const authService = new AuthService();

const lines = (text: string) => text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);

// The organisation's rules for signing in with Google, Microsoft... (for
// organisation admins; the API refuses everyone else).
export function SignInSettingsPanel() {
  const t = useTranslations("organisation.signIn");
  const tc = useTranslations("common");
  const [data, setData] = useState<SignInSettingsResponse | null>(null);
  const [domains, setDomains] = useState("");
  const [tenants, setTenants] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    authService
      .signInSettings()
      .then((d) => {
        setData(d);
        setDomains(d.allowed_email_domains.join("\n"));
        setTenants(d.trusted_microsoft_tenants.join("\n"));
      })
      .catch(() => showErrorToast(t("loadFailed")));
  }, [t]);

  if (!data) {
    return null;
  }

  const enabled = (name: string) => data.providers[name]?.enabled ?? true;
  function setProvider(name: string, on: boolean) {
    setData((d) => (d ? { ...d, providers: { ...d.providers, [name]: { enabled: on } } } : d));
  }

  async function save() {
    if (!data) return;
    setSaving(true);
    const body: SignInSettings = {
      providers: data.providers,
      allow_personal_accounts: data.allow_personal_accounts,
      link_by_email: data.link_by_email,
      allowed_email_domains: lines(domains),
      trusted_microsoft_tenants: lines(tenants),
    };
    try {
      const saved = await authService.updateSignInSettings(body);
      setData(saved);
      setDomains(saved.allowed_email_domains.join("\n"));
      setTenants(saved.trusted_microsoft_tenants.join("\n"));
      showSuccessToast(t("saved"));
    } catch (err) {
      showErrorToast(err instanceof HttpError ? err.message : t("saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  const check = "h-4 w-4 shrink-0 rounded border-input accent-primary";
  const area =
    "mt-1 w-full px-3 py-2 rounded-md border border-input bg-background text-foreground text-sm font-mono focus:outline-none focus:ring-2 focus:ring-ring";

  return (
    <section aria-labelledby="sign-in-settings" className="rounded-xl border border-border bg-card text-card-foreground shadow-sm">
      <header className="px-5 py-4 border-b border-border flex items-start gap-2">
        <ShieldCheck className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
        <div>
          <h2 id="sign-in-settings" className="font-semibold">{t("title")}</h2>
          <p className="text-sm text-muted-foreground mt-0.5">{t("subtitle")}</p>
        </div>
      </header>
      <div className="px-5 py-4 grid gap-4">
        <fieldset className="grid gap-2">
          <legend className="text-sm font-medium mb-1">{t("providers")}</legend>
          {data.available_providers.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("noProviders")}</p>
          ) : (
            data.available_providers.map((p) => (
              <label key={p.name} className="flex items-center gap-2 text-sm">
                <input type="checkbox" className={check} checked={enabled(p.name)} onChange={(e) => setProvider(p.name, e.target.checked)} />
                <ProviderIcon name={p.name} />
                {t("providerOn", { provider: p.label })}
              </label>
            ))
          )}
        </fieldset>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className={`${check} mt-0.5`} checked={data.allow_personal_accounts}
            onChange={(e) => setData({ ...data, allow_personal_accounts: e.target.checked })} />
          {t("personal")}
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className={`${check} mt-0.5`} checked={data.link_by_email}
            onChange={(e) => setData({ ...data, link_by_email: e.target.checked })} />
          {t("linkByEmail")}
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="text-sm font-medium">
            {t("domains")}
            <textarea rows={3} dir="ltr" value={domains} onChange={(e) => setDomains(e.target.value)} className={area} />
            <span className="block text-xs font-normal text-muted-foreground mt-1">{t("domainsHint")}</span>
          </label>
          <label className="text-sm font-medium">
            {t("tenants")}
            <textarea rows={3} dir="ltr" value={tenants} onChange={(e) => setTenants(e.target.value)} className={area} />
            <span className="block text-xs font-normal text-muted-foreground mt-1">{t("tenantsHint")}</span>
          </label>
        </div>
        <div className="flex justify-end">
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="inline-flex items-center gap-1 px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium transition-colors hover:bg-primary/90 disabled:opacity-50"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {saving ? tc("saving") : t("save")}
          </button>
        </div>
      </div>
    </section>
  );
}
