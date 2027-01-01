"use client";

import { useEffect, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";

import type { BrokenWidget } from "@/dto/visualisation/dashboard";
import { DashboardService } from "@/services/visualisation/dashboards";

const service = new DashboardService();

/** Names the charts, and what each asks for that its source no longer has (T4.6.7). */
export function BrokenList({ items, withDashboard = false }: { items: BrokenWidget[]; withDashboard?: boolean }) {
  const t = useTranslations("visualisation.broken");
  return (
    <ul className="list-disc ps-5">
      {items.map((w) => {
        const name = w.title || t("untitled");
        const missing = w.missing.map((m) => m.label || t("unnamed")).join(t("comma"));
        return (
          <li key={`${w.dashboard_id}:${w.widget_id}`}>
            {withDashboard && `${w.dashboard}: `}
            {missing ? t("missing", { name, source: w.source_name, fields: missing }) : t("changed", { name, source: w.source_name })}
          </li>
        );
      })}
    </ul>
  );
}

/** Over a dashboard. Silent when it can't be asked: each chart says what is wrong with it. */
export function BrokenNotice({ dashboardId, etag }: { dashboardId: number; etag: string }) {
  const t = useTranslations("visualisation.broken");
  const [found, setFound] = useState<{ etag: string; items: BrokenWidget[] } | null>(null);
  useEffect(() => {
    let cancelled = false;
    service
      .broken(dashboardId)
      .then((items) => !cancelled && setFound({ etag, items }))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [dashboardId, etag]);

  if (found?.etag !== etag || found.items.length === 0) return null;
  return (
    <div role="alert" className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-foreground">
      <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0">
        <p className="font-medium">{t("title")}</p>
        <BrokenList items={found.items} />
      </div>
    </div>
  );
}
