import { ProtectedRoute } from "@/components/protection/authentication";
import { AuthGuard } from "@/components/protection/authorization";
import { AccountGate } from "@/components/workflow/tasks/account-gate";
import WorkflowList from "@/components/workflow/list/workflow-list";

// The guard is here, not in a layout, so the page is safe on its own.
export default function WorkflowPage() {
  return (
    <ProtectedRoute>
      <AuthGuard permission="workflows:read">
        <AccountGate>
          <WorkflowList />
        </AccountGate>
      </AuthGuard>
    </ProtectedRoute>
  );
}
