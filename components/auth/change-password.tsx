"use client";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { HttpError } from "@/services/http";
import { PasswordService } from "@/services/password/password";
import { AuthValidator } from "@/utils/validator/auth";
import { showErrorToast, showSuccessToast } from "@/utils/toaster/toaster";

const passwordService = new PasswordService();

const INPUT =
  "w-full px-3 py-2 rounded-md border border-input bg-background text-foreground text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:border-ring";

// The profile's "Password": the signed-in employee changes their own. This
// session goes on; their other devices are signed out.
export function ChangePassword() {
  const t = useTranslations("profile.password");
  const tv = useTranslations("validation");
  const tc = useTranslations("common");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    const invalid = AuthValidator.password(next);
    if (invalid) return setError(tv(invalid));
    if (next !== confirm) return setError(t("mismatch"));
    setBusy(true);
    try {
      await passwordService.change(current, next);
      showSuccessToast(t("changed"));
      setCurrent("");
      setNext("");
      setConfirm("");
    } catch (err) {
      const message =
        err instanceof HttpError
          ? err.status === 429
            ? t("tooMany")
            : err.message
          : tc("unknownError");
      setError(message);
      showErrorToast(message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-5 rounded-xl border border-border bg-card text-card-foreground shadow-sm">
      <header className="px-4 sm:px-6 py-4 border-b border-border">
        <h2 className="text-base sm:text-lg font-semibold">{t("title")}</h2>
        <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">{t("subtitle")}</p>
      </header>
      <form onSubmit={submit} noValidate className="px-4 sm:px-6 py-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="sm:col-span-2">
          <label htmlFor="current-password" className="block text-xs font-medium uppercase tracking-wide text-muted-foreground mb-1">
            {t("current")}
          </label>
          <input
            id="current-password"
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            className={INPUT}
          />
        </div>
        <div>
          <label htmlFor="profile-new-password" className="block text-xs font-medium uppercase tracking-wide text-muted-foreground mb-1">
            {t("new")}
          </label>
          <input
            id="profile-new-password"
            type="password"
            autoComplete="new-password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            className={INPUT}
          />
        </div>
        <div>
          <label htmlFor="profile-confirm-password" className="block text-xs font-medium uppercase tracking-wide text-muted-foreground mb-1">
            {t("confirm")}
          </label>
          <input
            id="profile-confirm-password"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            className={INPUT}
          />
        </div>
        {error && (
          <p role="alert" className="sm:col-span-2 text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="sm:col-span-2 flex justify-end">
          <button
            type="submit"
            disabled={busy || !current || !next || !confirm}
            aria-busy={busy}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}
            {busy ? t("saving") : t("submit")}
          </button>
        </div>
      </form>
    </section>
  );
}
