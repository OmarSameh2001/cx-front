"use client";

import { use } from "react";

import { ProtectedRoute } from "@/components/protection/authentication";
import { AuthGuard } from "@/components/protection/authorization";
import SnapshotPage from "@/components/visualisation/dashboard/snapshot-page";
import { AccountGate } from "@/components/workflow/tasks/account-gate";

export default function VisualisationSnapshotPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <ProtectedRoute>
      <AuthGuard permission="dashboards:read">
        <AccountGate>
          <SnapshotPage key={id} id={Number(id)} />
        </AccountGate>
      </AuthGuard>
    </ProtectedRoute>
  );
}
