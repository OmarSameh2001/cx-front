"use client";

import { use } from "react";

import { ProtectedRoute } from "@/components/protection/authentication";
import { AuthGuard } from "@/components/protection/authorization";
import ReadyMadePage from "@/components/visualisation/dashboard/ready-made-page";
import { AccountGate } from "@/components/workflow/tasks/account-gate";

export default function VisualisationFormPage({ params }: { params: Promise<{ formId: string }> }) {
  const { formId } = use(params);
  return (
    <ProtectedRoute>
      <AuthGuard permission="dashboards:read">
        <AccountGate>
          <ReadyMadePage key={formId} of="form" id={Number(formId)} />
        </AccountGate>
      </AuthGuard>
    </ProtectedRoute>
  );
}
