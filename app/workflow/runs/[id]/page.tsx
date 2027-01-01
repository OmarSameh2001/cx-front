"use client";

import { use } from "react";
import dynamic from "next/dynamic";

import { ProtectedRoute } from "@/components/protection/authentication";
import { AuthGuard } from "@/components/protection/authorization";
import { AccountGate } from "@/components/workflow/tasks/account-gate";

// React Flow is loaded with it, and so only on this page
const RunPath = dynamic(() => import("@/components/workflow/runs/run-path"), { ssr: false });

export default function WorkflowRunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <ProtectedRoute>
      <AuthGuard permission="workflows:read">
        <AccountGate>
          {/* not a number: the API answers it as an id no run has */}
          <RunPath key={id} id={Number(id)} />
        </AccountGate>
      </AuthGuard>
    </ProtectedRoute>
  );
}
