"use client";

import { use } from "react";

import { useAuth } from "@/app/_providers/auth-provider";
import { DataTablesGuard } from "@/components/data-tables/guard";
import TableView from "@/components/data-tables/table-view";
import { ProtectedRoute } from "@/components/protection/authentication";
import { AccountGate } from "@/components/workflow/tasks/account-gate";

export default function DataTablePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { user } = useAuth();
  return (
    <ProtectedRoute>
      <DataTablesGuard>
        <AccountGate>
          {/* everything the page holds belongs to this person and this table */}
          <TableView key={`${user?.organisation_id}/${user?.id}/${id}`} id={/^\d+$/.test(id) ? Number(id) : null} />
        </AccountGate>
      </DataTablesGuard>
    </ProtectedRoute>
  );
}
