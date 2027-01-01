import { ProtectedRoute } from "@/components/protection/authentication";
import { DataTablesGuard } from "@/components/data-tables/guard";
import TableList from "@/components/data-tables/table-list";
import { AccountGate } from "@/components/workflow/tasks/account-gate";

// The guard is here, not in a layout, so the page is safe on its own.
export default function DataPage() {
  return (
    <ProtectedRoute>
      <DataTablesGuard>
        <AccountGate>
          <TableList />
        </AccountGate>
      </DataTablesGuard>
    </ProtectedRoute>
  );
}
