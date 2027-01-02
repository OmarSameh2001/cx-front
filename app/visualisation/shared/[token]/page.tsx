"use client";

import { use } from "react";

import { ProtectedRoute } from "@/components/protection/authentication";
import { AuthGuard } from "@/components/protection/authorization";
import SharedPage from "@/components/visualisation/dashboard/shared-page";
import { AccountGate } from "@/components/workflow/tasks/account-gate";

export default function VisualisationSharedPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  return (
    <ProtectedRoute>
      <AuthGuard permission="dashboards:read">
        <AccountGate>
          <SharedPage key={token} token={token} />
        </AccountGate>
      </AuthGuard>
    </ProtectedRoute>
  );
}
