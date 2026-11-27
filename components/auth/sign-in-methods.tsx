"use client";
import { Link2, Loader2, Unlink } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { LinkedIdentity, SSO_LINK_ERRORS, SSOProvider } from "@/dto/auth/sso";
import { AuthService } from "@/services/auth/auth";
import { HttpError } from "@/services/http";
import { showConfirmToast, showErrorToast, showLoadingError, showLoadingSuccess, showLoadingToast, showSuccessToast } from "@/utils/toaster/toaster";
import { ProviderIcon } from "./sso-buttons";

const authService = new AuthService();

// The profile's "Sign-in methods": the Google / Microsoft accounts linked to
// this employee. Linking asks for the password again, then sends the
// browser to the provider and back to /profile.
export function SignInMethods() {
  const t = useTranslations("profile.signIn");
  const tc = useTranslations("common");
  const format = useFormatter();
  const [providers, setProviders] = useState<SSOProvider[]>([]);
  const [identities, setIdentities] = useState<LinkedIdentity[]>([]);
  const [loading, setLoading] = useState(true);
  const [linking, setLinking] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    Promise.all([authService.ssoProviders(), authService.identities()])
      .then(([p, mine]) => {
        if (cancelled) return;
        setProviders(p.providers);
        setIdentities(mine);
      })
      .catch(() => !cancelled && showErrorToast(t("loadFailed")))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [t]);

  // back from the provider: ?sso_linked=google or ?sso_error=...
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const linked = params.get("sso_linked");
    const error = params.get("sso_error");
    if (!linked && !error) return;
    if (linked) showSuccessToast(t("linkedToast", { provider: linked.charAt(0).toUpperCase() + linked.slice(1) }));
    if (error) {
      const known = (SSO_LINK_ERRORS as readonly string[]).includes(error) ? error : "link_failed";
      showErrorToast(t(`error.${known as (typeof SSO_LINK_ERRORS)[number]}`));
    }
    window.history.replaceState(null, "", window.location.pathname);
  }, [t]);

  async function startLink(provider: SSOProvider) {
    setBusy(true);
    try {
      const { url } = await authService.linkStart(provider.name, password);
      window.location.assign(url);
    } catch (err) {
      showErrorToast(err instanceof HttpError ? err.message : tc("unknownError"));
      setBusy(false);
    }
  }

  function confirmRemove(identity: LinkedIdentity) {
    showConfirmToast({
      title: t("removeTitle", { provider: identity.label }),
      message: t("removeBody", { provider: identity.label }),
      confirmText: t("remove"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        const toastId = showLoadingToast(tc("working"));
        try {
          await authService.unlink(identity.id);
          showLoadingSuccess(toastId, t("removed", { provider: identity.label }));
          setIdentities((all) => all.filter((i) => i.id !== identity.id));
        } catch (err) {
          showLoadingError(toastId, err instanceof HttpError ? err.message : tc("unknownError"));
        }
      },
    });
  }

  const date = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium" });
  // providers switched on, plus any linked account of one that since was switched off
  const rows = [
    ...providers,
    ...identities.filter((i) => !providers.some((p) => p.name === i.provider)).map((i) => ({ name: i.provider, label: i.label })),
  ];

  return (
    <section aria-labelledby="sign-in-methods" className="mt-5 rounded-xl border border-border bg-card text-card-foreground shadow-sm">
      <header className="px-4 sm:px-6 py-4 border-b border-border">
        <h2 id="sign-in-methods" className="text-base sm:text-lg font-semibold">{t("title")}</h2>
        <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">{t("subtitle")}</p>
      </header>
      <div className="px-4 sm:px-6 py-4">
        {loading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> {tc("loading")}
          </p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("none")}</p>
        ) : (
          <ul className="divide-y divide-border">
            {rows.map((provider) => {
              const identity = identities.find((i) => i.provider === provider.name);
              return (
                <li key={provider.name} data-provider={provider.name} className="py-3 flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <ProviderIcon name={provider.name} />
                      <div className="min-w-0">
                        <p className="text-sm font-medium">{provider.label}</p>
                        <p className="text-xs text-muted-foreground break-all">
                          {identity
                            ? identity.email
                              ? t("linkedAs", { email: identity.email })
                              : t("linked")
                            : t("notLinked")}
                          {identity && (
                            <>
                              {" · "}
                              {identity.last_used_at ? t("lastUsed", { date: date(identity.last_used_at) }) : t("neverUsed")}
                            </>
                          )}
                        </p>
                      </div>
                    </div>
                    {identity ? (
                      <button
                        type="button"
                        onClick={() => confirmRemove(identity)}
                        className="inline-flex items-center gap-1 rounded-md border border-border px-3 py-1.5 text-sm text-destructive hover:bg-destructive/10"
                      >
                        <Unlink className="h-4 w-4" aria-hidden="true" /> {t("remove")}
                      </button>
                    ) : providers.some((p) => p.name === provider.name) && linking !== provider.name ? (
                      <button
                        type="button"
                        onClick={() => { setLinking(provider.name); setPassword(""); }}
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-secondary px-3 py-1.5 text-sm text-secondary-foreground hover:bg-accent"
                      >
                        <Link2 className="h-4 w-4" aria-hidden="true" /> {t("link")}
                      </button>
                    ) : null}
                  </div>
                  {!identity && linking === provider.name && (
                    <form
                      onSubmit={(e) => { e.preventDefault(); startLink(provider); }}
                      className="flex flex-col sm:flex-row sm:items-end gap-2 rounded-md border border-border p-3"
                    >
                      <label className="flex-1 text-xs text-muted-foreground">
                        {t("passwordPrompt", { provider: provider.label })}
                        <input
                          type="password"
                          autoComplete="current-password"
                          aria-label={t("password")}
                          required
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          className="mt-1 w-full px-3 py-2 rounded-md border border-input bg-background text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                        />
                      </label>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setLinking(null)}
                          disabled={busy}
                          className="flex-1 sm:flex-none px-3 py-2 rounded-md border border-border bg-secondary text-secondary-foreground text-sm transition-colors hover:bg-accent disabled:opacity-50"
                        >
                          {tc("cancel")}
                        </button>
                        <button
                          type="submit"
                          disabled={busy || !password}
                          className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1 px-3 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium transition-colors hover:bg-primary/90 disabled:opacity-50"
                        >
                          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                          {t("continue")}
                        </button>
                      </div>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
