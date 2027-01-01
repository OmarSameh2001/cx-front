import { ProtectedRoute } from "@/components/protection/authentication";
import { AuthGuard } from "@/components/protection/authorization";
import { AccountGate } from "@/components/workflow/tasks/account-gate";
import RunsList from "@/components/workflow/runs/runs-list";

// The guard is here, not in a layout, so the page is safe on its own.
export default function WorkflowRunsPage() {
  return (
    <ProtectedRoute>
      <AuthGuard permission="workflows:read">
        <AccountGate>
          <RunsList />
        </AccountGate>
      </AuthGuard>
    </ProtectedRoute>
  );
}
