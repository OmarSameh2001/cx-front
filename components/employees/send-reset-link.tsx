"use client";
import { Loader2, Mail } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { PermissionGate } from "@/components/protection/authorization";
import { HttpError } from "@/services/http";
import { PasswordService } from "@/services/password/password";
import { showErrorToast, showSuccessToast } from "@/utils/toaster/toaster";

const passwordService = new PasswordService();

// On the employee edit screen: emails the employee a link to choose their own
// password, so nobody has to share one. Only for people who may edit them.
export function SendResetLink({ employeeId, email }: { employeeId: number; email: string }) {
  const t = useTranslations("employees.resetLink");
  const [busy, setBusy] = useState(false);

  async function send() {
    if (busy) return;
    setBusy(true);
    try {
      await passwordService.sendResetLink(employeeId);
      showSuccessToast(t("sent", { email }));
    } catch (err) {
      showErrorToast(err instanceof HttpError ? err.message : t("failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <PermissionGate permission="employees:update">
      <div className="rounded-lg border border-border bg-card p-3 text-card-foreground">
        <p className="text-xs text-muted-foreground">{t("hint")}</p>
        <button
          type="button"
          onClick={send}
          disabled={busy}
          aria-busy={busy}
          className="mt-2 inline-flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm font-medium text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Mail size={16} aria-hidden="true" />}
          {busy ? t("sending") : t("button")}
        </button>
      </div>
    </PermissionGate>
  );
}
