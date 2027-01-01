"use client";

// The way one run took (T4.4.4): drawn on the canvas, to look at, and listed.

import { useEffect, useState } from "react";
import Link from "next/link";
import { ReactFlowProvider } from "@xyflow/react";
import { ArrowLeft, EyeOff } from "lucide-react";
import { useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { LoadingLabel } from "@/components/loading/loading-label";
import { Canvas, NO_SELECTION } from "@/components/workflow/canvas/canvas";
import { usePlainPortLabel } from "@/components/workflow/canvas/texts";
import { useWhen } from "@/components/workflow/tasks/task-text";
import type { WorkflowDocument } from "@/dto/workflow/document";
import type { RunPath as Path } from "@/dto/workflow/instance";
import { WorkflowRunService } from "@/services/workflow/runs";
import { stepNames } from "@/utils/workflow/document-edit";
import { pathOf } from "@/utils/workflow/flow-map";
import { RunActions, useRunActions } from "./run-actions";
import { RunStatusBadge } from "./run-status";

const service = new WorkflowRunService();
const nothing = () => {};

export default function RunPath({ id }: { id: number }) {
  const t = useTranslations("workflows.runs");
  const tc = useTranslations("common");
  const { isAdmin, permissions } = useAuth();
  const canAct = isAdmin || !!permissions["workflows:publish"];
  const [reload, setReload] = useState(0);
  const [path, setPath] = useState<Path | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const { busy, retry, askToCancel } = useRunActions(() => setReload((n) => n + 1));

  useEffect(() => {
    let cancelled = false;
    service
      .path(id)
      .then((found) => {
        if (cancelled) return;
        setPath(found);
        setFailed(null);
      })
      .catch((e) => {
        if (cancelled) return;
        // refused now: nothing of it stays on screen
        setPath(null);
        setFailed(e instanceof Error ? e.message : "");
      });
    return () => {
      cancelled = true;
    };
  }, [id, reload]);

  return (
    <div className="flex min-h-screen min-w-0 flex-1 flex-col gap-4 bg-background p-4 sm:p-6">
      <Link href="/workflow/runs" className="inline-flex items-center gap-2 self-start text-sm text-muted-foreground transition-colors hover:text-foreground">
        <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
        {t("path.back")}
      </Link>
      {failed !== null ? (
        <div role="alert" className="flex flex-col items-center gap-3 py-8 text-sm">
          <p className="text-destructive">{failed || t("path.failed")}</p>
          <button
            type="button"
            onClick={() => setReload((n) => n + 1)}
            className="rounded-md border border-border bg-background px-4 py-2 text-sm text-foreground hover:bg-accent"
          >
            {tc("retry")}
          </button>
        </div>
      ) : path === null ? (
        <p className="py-8 text-center text-sm text-muted-foreground"><LoadingLabel label={tc("loading")} /></p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0">
              <h1 className="break-words text-xl font-semibold text-foreground">{t("path.title", { id: String(path.id) })}</h1>
              <p className="break-words text-sm text-muted-foreground">
                <Link href={`/workflow/${path.workflow_id}`} className="hover:underline"><bdi>{path.workflow_name}</bdi></Link>
                {" · "}{t("run", { id: String(path.id), version: path.version })}
              </p>
            </div>
            <RunStatusBadge status={path.status} />
            {canAct && (
              <div className="ms-auto flex flex-wrap gap-2">
                <RunActions run={path} busy={busy} onRetry={retry} onCancel={askToCancel} />
              </div>
            )}
          </div>
          {path.hidden ? (
            <p role="status" className="flex items-center gap-2 rounded-lg border border-border bg-card p-5 text-sm text-foreground">
              <EyeOff className="h-4 w-4 shrink-0" aria-hidden="true" />
              {t("path.hidden")}
            </p>
          ) : (
            <Drawing path={path} />
          )}
        </>
      )}
    </div>
  );
}

function Drawing({ path }: { path: Path }) {
  const t = useTranslations("workflows.runs.path");
  const tp = useTranslations("workflowCanvas.path");
  const tn = useTranslations("workflows.nodeType");
  const portLabel = usePlainPortLabel();
  const when = useWhen();
  // without settings: the canvas is told so, and reads none
  const document = {
    schema: "workflow/1.0",
    nodes: path.document.nodes.map((n) => ({ ...n, config: {} })),
    edges: path.document.edges.map((e) => ({ ...e, max_passes: null })),
  } as unknown as WorkflowDocument;
  const names = stepNames(document, tn);
  const here = path.error_node_id
    ? ({ node: path.error_node_id, state: "failed" } as const)
    : path.current_node_id
      ? ({ node: path.current_node_id, state: path.status === "waiting" ? "waiting" : "running" } as const)
      : null;

  return (
    <>
      <div className="flex h-[60dvh] min-h-80 flex-col overflow-hidden rounded-lg border border-border">
        <ReactFlowProvider>
          <Canvas
            document={document}
            names={names}
            selection={NO_SELECTION}
            onSelect={nothing}
            nodeIssues={{}}
            edgeIssues={{}}
            readOnly
            plain
            path={pathOf(document, path.visited, here)}
            onMove={nothing}
            onConnect={nothing}
            onDelete={nothing}
            onDrop={nothing}
          />
        </ReactFlowProvider>
      </div>
      <section aria-labelledby="steps-title" className="rounded-lg border border-border bg-card p-4 text-card-foreground">
        <h2 id="steps-title" className="mb-2 text-sm font-semibold text-foreground">{t("steps")}</h2>
        {path.visited.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("none")}</p>
        ) : (
          <ol className="flex flex-col gap-1">
            {path.visited.map((v) => (
              <li key={v.n} className="flex flex-wrap gap-x-2 text-sm">
                <span className="font-medium text-foreground">{v.n}. <bdi>{names[v.node_id]}</bdi></span>
                {v.port !== null && portLabel(v.port) !== null && <span className="text-muted-foreground">{portLabel(v.port)}</span>}
                {here?.node === v.node_id && v.port === null && <span className="font-medium text-foreground">{tp(here.state)}</span>}
                {v.at && <span className="text-muted-foreground">{when(v.at)}</span>}
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}
