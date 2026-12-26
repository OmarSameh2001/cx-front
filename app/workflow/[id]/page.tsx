"use client";

import { use } from "react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { LoadingLabel } from "@/components/loading/loading-label";
import { ProtectedRoute } from "@/components/protection/authentication";
import { AuthGuard } from "@/components/protection/authorization";
import { useAccountChanged } from "@/components/workflow/canvas/use-account-changed";

function Loading() {
  const t = useTranslations("common");
  return (
    <div className="flex min-h-screen min-w-0 flex-1 items-center justify-center bg-background text-sm text-muted-foreground">
      <LoadingLabel label={t("loading")} />
    </div>
  );
}

// React Flow is loaded with it, and so only on this page
const WorkflowEditor = dynamic(() => import("@/components/workflow/canvas/workflow-editor"), {
  ssr: false,
  loading: Loading,
});

function AccountChanged() {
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

function Editor({ id, userId }: { id: string; userId: number }) {
  // another tab signed someone else in: nothing of what was loaded stays
  if (useAccountChanged(userId)) return <AccountChanged />;
  // not a number: the API answers it as an id no workflow has
  return <WorkflowEditor id={Number(id)} />;
}

export default function WorkflowEditPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { user } = useAuth();
  return (
    <ProtectedRoute>
      <AuthGuard permission="workflows:read">
        {/* everything the editor holds belongs to this person and this workflow */}
        {user && <Editor key={`${user.organisation_id}/${user.id}/${id}`} id={id} userId={user.id} />}
      </AuthGuard>
    </ProtectedRoute>
  );
}
