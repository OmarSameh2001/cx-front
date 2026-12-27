"use client";

import { use } from "react";

import { ProtectedRoute } from "@/components/protection/authentication";
import { AuthGuard } from "@/components/protection/authorization";
import DashboardPage from "@/components/visualisation/dashboard/dashboard-page";
import { AccountGate } from "@/components/workflow/tasks/account-gate";

export default function VisualisationDashboardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <ProtectedRoute>
      <AuthGuard permission="dashboards:read">
        {/* the gate starts over for another person, the key for another dashboard */}
        <AccountGate>
          {/* not a number: the API answers it as an id no dashboard has */}
          <DashboardPage key={id} id={Number(id)} />
        </AccountGate>
      </AuthGuard>
    </ProtectedRoute>
  );
}
