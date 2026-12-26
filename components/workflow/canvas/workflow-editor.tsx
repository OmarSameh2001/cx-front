"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { ReactFlowProvider } from "@xyflow/react";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { LoadingLabel } from "@/components/loading/loading-label";
import { Builder } from "./builder";
import { button } from "./styles";
import { useLeaveGuard } from "./use-leave-guard";
import { useWorkflowDraft, type Gone } from "./use-workflow-draft";

/** A full page saying why there is nothing to see, and the way back. */
function Message({ title, body, children }: { title: string; body: string; children?: ReactNode }) {
  const t = useTranslations("workflowCanvas.header");
  return (
    <div className="flex min-h-screen min-w-0 flex-1 flex-col items-center justify-center gap-4 bg-background px-4 text-center">
      <h1 className="text-xl font-semibold text-foreground">{title}</h1>
      <p className="max-w-sm text-sm text-muted-foreground">{body}</p>
      <div className="flex flex-wrap justify-center gap-2">
        <Link href="/workflow" className={button}>
          <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
          {t("back")}
        </Link>
        {children}
      </div>
    </div>
  );
}

/**
 * The workflow builder (T3.7.2, T3.7.4). Render it with a key of the person
 * and the workflow: everything it holds belongs to those two. Once the API
 * says there is no such workflow, or not for this person, all of it goes.
 */
export default function WorkflowEditor({ id }: { id: number }) {
  const t = useTranslations("workflowCanvas.gone");
  const [gone, setGone] = useState<Gone | null>(null);
  if (gone) return <Message title={t(`${gone}Title`)} body={t(`${gone}Body`)} />;
  return <Loaded id={id} onGone={setGone} />;
}

function Loaded({ id, onGone }: { id: number; onGone: (why: Gone) => void }) {
  const t = useTranslations("workflowCanvas");
  const tc = useTranslations("common");
  const { user, permissions, isAdmin } = useAuth();
  const canEdit = isAdmin || !!permissions["workflows:update"];
  const canPublish = isAdmin || !!permissions["workflows:publish"];
  const state = useWorkflowDraft({ id, userId: user?.id, canEdit, onGone });
  useLeaveGuard(canEdit && state.load.state === "ready" && state.history.dirty, state.discard);

  if (state.load.state === "failed") {
    return (
      <Message title={t("load.failed")} body={state.load.message}>
        <button type="button" className={button} onClick={state.reload}>
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          {tc("retry")}
        </button>
      </Message>
    );
  }
  if (state.load.state === "loading" || !state.workflow) {
    return (
      <div className="flex min-h-screen min-w-0 flex-1 items-center justify-center bg-background text-sm text-muted-foreground">
        <LoadingLabel label={tc("loading")} />
      </div>
    );
  }
  return (
    <ReactFlowProvider>
      <Builder state={state} workflow={state.workflow} canEdit={canEdit} canPublish={canPublish} onGone={state.gone} />
    </ReactFlowProvider>
  );
}
