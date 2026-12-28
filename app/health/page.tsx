import { ProtectedRoute } from "@/components/protection/authentication";
import { AccountGate } from "@/components/workflow/tasks/account-gate";
import HealthPage from "@/components/health/health-page";

// Who may see it is asked inside (a platform admin has no permission of that
// name), and by the API at every reading.
export default function Page() {
  return (
    <ProtectedRoute>
      <AccountGate>
        <HealthPage />
      </AccountGate>
    </ProtectedRoute>
  );
}
