"use client";

import { use } from "react";

import { ProtectedRoute } from "@/components/protection/authentication";
import { AuthGuard } from "@/components/protection/authorization";
import ReadyMadePage from "@/components/visualisation/dashboard/ready-made-page";
import { AccountGate } from "@/components/workflow/tasks/account-gate";

export default function VisualisationWorkflowPage({ params }: { params: Promise<{ workflowId: string }> }) {
  const { workflowId } = use(params);
  return (
    <ProtectedRoute>
      <AuthGuard permission="dashboards:read">
        <AccountGate>
          <ReadyMadePage key={workflowId} of="workflow" id={Number(workflowId)} />
        </AccountGate>
      </AuthGuard>
    </ProtectedRoute>
  );
}
