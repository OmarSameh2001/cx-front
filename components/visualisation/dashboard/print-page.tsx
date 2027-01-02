"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import { LoadingLabel } from "@/components/loading/loading-label";
import type { DashboardRead } from "@/dto/visualisation/dashboard";
import { DashboardService } from "@/services/visualisation/dashboards";
import { DashboardBody } from "./dashboard-body";

const service = new DashboardService();

/** A dashboard with its filters and no buttons. `data-print` tells the worker when it may look. */
export default function PrintPage({ id }: { id: number }) {
  const t = useTranslations("visualisation.dashboard");
  const tc = useTranslations("common");
  const [read, setRead] = useState<DashboardRead | "failed" | null>(null);

  useEffect(() => {
    let cancelled = false;
    service
      .getById(id)
      .then((found) => !cancelled && setRead(found))
      .catch(() => !cancelled && setRead("failed"));
    return () => {
      cancelled = true;
    };
  }, [id]);

  if (read === "failed") return <p data-print="failed" role="alert" className="p-6 text-sm text-destructive">{t("loadFailed")}</p>;
  if (!read) return <p className="p-6 text-sm text-muted-foreground"><LoadingLabel label={tc("loading")} /></p>;
  return (
    <div data-print="ready" className="flex min-w-0 flex-1 flex-col gap-4 self-start bg-background p-6">
      <header>
        <h1 className="text-xl font-semibold break-words text-foreground"><bdi>{read.name}</bdi></h1>
        {read.description && <p className="text-sm break-words whitespace-pre-line text-muted-foreground"><bdi>{read.description}</bdi></p>}
      </header>
      <DashboardBody definition={read.definition} still empty={<p>{t("empty")}</p>} />
    </div>
  );
}
