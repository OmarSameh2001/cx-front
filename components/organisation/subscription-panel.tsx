"use client";

// The signed-in organisation's subscription: its plan, what the plan includes
// and the last day. Read-only; only a platform admin changes it.

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { LoadingLabel } from "@/components/loading/loading-label";
import { formatDay } from "@/components/subscription/subscription-banner";
import type { OrganisationRead } from "@/dto/organisation/organisation";
import { OrganisationService } from "@/services/organisation/organisation";
import { showErrorToast } from "@/utils/toaster/toaster";

const service = new OrganisationService();

export default function SubscriptionPanel() {
  const t = useTranslations("organisation.subscription");
  const locale = useLocale();
  const { user } = useAuth();
  const [org, setOrg] = useState<OrganisationRead | null>(null);
  const orgId = user?.organisation_id;

  useEffect(() => {
    if (!orgId) return;
    service
      .getById(orgId)
      .then(setOrg)
      .catch((e) => showErrorToast(e instanceof Error ? e.message : t("loadFailed")));
  }, [orgId, t]);

  if (!orgId) return null;
  if (!org) {
    return (
      <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5">
        <LoadingLabel label={t("loading")} />
      </section>
    );
  }
  const status = org.subscription;
  const state = !status?.end ? t("statusNoEnd") : status.expired ? t("statusExpired") : t("statusActive");
  return (
    <section data-testid="subscription-panel" className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5 flex flex-col gap-2">
      <h2 className="text-base font-semibold text-foreground">{t("title")}</h2>
      <dl className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">{t("plan")}</dt>
          <dd className="text-foreground"><bdi>{org.subscription_plan?.name ?? t("noPlan")}</bdi></dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t("lastDay")}</dt>
          <dd className="text-foreground">{status?.end ? formatDay(status.end, locale) : t("noEnd")}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t("status")}</dt>
          <dd data-testid="subscription-status" className={status?.expired ? "text-destructive font-medium" : "text-foreground"}>{state}</dd>
        </div>
      </dl>
      {org.subscription_plan?.benefits && (
        <p className="text-sm text-muted-foreground whitespace-pre-line break-words"><bdi>{org.subscription_plan.benefits}</bdi></p>
      )}
      <p className="text-xs text-muted-foreground">{t("platformOnly")}</p>
    </section>
  );
}
