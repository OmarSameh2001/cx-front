"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw, Save } from "lucide-react";
import { useTranslations } from "next-intl";

import { LoadingLabel } from "@/components/loading/loading-label";
import { PermissionGate } from "@/components/protection/authorization";
import { button, primaryButton } from "@/components/workflow/canvas/styles";
import type { ReadyMade } from "@/dto/visualisation/dashboard";
import { HttpError } from "@/services/http";
import { DashboardService } from "@/services/visualisation/dashboards";
import { DashboardDialog, NAME_MAX } from "../list/dashboard-dialog";
import { DashboardBody } from "./dashboard-body";
import { BackToList, PageMessage } from "./page-message";

const service = new DashboardService();

type Failure = { why: "notFound" | "forbidden" } | { why: "failed"; message: string };

/**
 * The dashboard every form (T3.8.12) and workflow (T4.7.7) has without anybody making it. Nothing
 * is stored until it is saved as a dashboard of its own.
 */
export default function ReadyMadePage({ of, id }: { of: "form" | "workflow"; id: number }) {
  const t = useTranslations("visualisation.readyMade");
  const td = useTranslations("visualisation.dashboard");
  const tc = useTranslations("common");
  const router = useRouter();
  const [times, setTimes] = useState(0);
  const [made, setMade] = useState<ReadyMade | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (of === "form" ? service.readyMade(id) : service.readyMadeWorkflow(id))
      .then((read) => !cancelled && setMade(read))
      .catch((e) => {
        if (cancelled) return;
        const status = e instanceof HttpError ? e.status : 0;
        if (status === 404 || status === 422) setFailure({ why: "notFound" });
        else if (status === 403) setFailure({ why: "forbidden" });
        else setFailure({ why: "failed", message: e instanceof Error ? e.message : "" });
      });
    return () => {
      cancelled = true;
    };
  }, [of, id, times]);

  if (failure?.why === "failed") {
    return (
      <PageMessage title={td("loadFailed")} body={failure.message}>
        <button
          type="button"
          className={button}
          onClick={() => {
            setFailure(null);
            setTimes((n) => n + 1);
          }}
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          {tc("retry")}
        </button>
      </PageMessage>
    );
  }
  if (failure) return <PageMessage title={t(of === "form" ? `${failure.why}Title` : "workflowTitle")} body={t(of === "form" ? `${failure.why}Body` : "workflowBody")} />;
  if (!made) {
    return (
      <div className="flex min-h-screen min-w-0 flex-1 items-center justify-center text-sm text-muted-foreground">
        <LoadingLabel label={tc("loading")} />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen min-w-0 flex-1 flex-col gap-4 p-4 sm:p-6">
      <BackToList />
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-72">
          <h1 className="text-xl font-semibold break-words text-foreground">
            <bdi>{made.name}</bdi>
          </h1>
          <p className="text-sm text-muted-foreground">{t(of === "form" ? "subtitle" : "workflowSubtitle")}</p>
        </div>
        <PermissionGate permission="dashboards:update">
          <button type="button" className={`${primaryButton} print:hidden`} onClick={() => setSaving(true)}>
            <Save className="h-4 w-4" aria-hidden="true" />
            {t("saveAs")}
          </button>
        </PermissionGate>
      </header>
      <DashboardBody definition={made.definition} empty={<p>{td("empty")}</p>} />
      {saving && (
        <DashboardDialog
          title={t("saveAs")}
          submit={tc("save")}
          submitting={tc("saving")}
          name={made.name.slice(0, NAME_MAX)}
          onClose={() => setSaving(false)}
          onSubmit={async (name, description) => {
            const created = await service.create({ name, description, definition: made.definition });
            router.push(`/visualisation/${created.id}`);
          }}
        />
      )}
    </div>
  );
}
