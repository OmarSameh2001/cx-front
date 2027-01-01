import { ProtectedRoute } from "@/components/protection/authentication";
import DatasetList from "@/components/visualisation/datasets/dataset-list";
import { DatasetsGuard } from "@/components/visualisation/datasets/guard";
import { AccountGate } from "@/components/workflow/tasks/account-gate";

export default function DatasetsPage() {
  return (
    <ProtectedRoute>
      <DatasetsGuard>
        <AccountGate>
          <DatasetList />
        </AccountGate>
      </DatasetsGuard>
    </ProtectedRoute>
  );
}
