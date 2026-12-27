import { ProtectedRoute } from "@/components/protection/authentication";
import { AuthGuard } from "@/components/protection/authorization";
import DashboardList from "@/components/visualisation/list/dashboard-list";
import { AccountGate } from "@/components/workflow/tasks/account-gate";

// The guard is here, not in a layout, so the page is safe on its own.
export default function VisualisationPage() {
  return (
    <ProtectedRoute>
      <AuthGuard permission="dashboards:read">
        <AccountGate>
          <DashboardList />
        </AccountGate>
      </AuthGuard>
    </ProtectedRoute>
  );
}
