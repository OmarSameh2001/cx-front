"use client";

import { useEffect, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { useAuth } from "@/app/_providers/auth-provider";
import { useAccountChanged } from "@/components/workflow/canvas/use-account-changed";

/** Shown instead of the page when another person signed in from another tab. */
export function AccountChangedNotice() {
  const t = useTranslations("workflowCanvas.gone");
  return (
    <div className="flex min-h-screen min-w-0 flex-1 flex-col items-center justify-center gap-4 bg-background px-4 text-center">
      <h1 className="text-xl font-semibold text-foreground">{t("accountTitle")}</h1>
      <p className="max-w-sm text-sm text-muted-foreground">{t("accountBody")}</p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="cursor-pointer rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
      >
        {t("accountReload")}
      </button>
    </div>
  );
}

function Watch({ userId, children }: { userId: number; children: ReactNode }) {
  // the children are unmounted: nothing of what they held stays on screen
  return useAccountChanged(userId) ? <AccountChangedNotice /> : <>{children}</>;
}

/**
 * For a page that holds its own state: tells it, once the person is known,
 * when someone else signed in from another tab. Render it only for a person
 * known to be signed in, so nothing is compared with a guess.
 */
export function AccountWatch({ userId, onChange }: { userId: number; onChange: (changed: boolean) => void }) {
  const changed = useAccountChanged(userId);
  useEffect(() => onChange(changed), [changed, onChange]);
  return null;
}

/** Takes everything off the screen when the signed-in person changes elsewhere. */
export function AccountGate({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  if (!user) return <>{children}</>;
  return <Watch key={`${user.organisation_id}/${user.id}`} userId={user.id}>{children}</Watch>;
}
