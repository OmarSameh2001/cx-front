"use client";

import type { ReactNode } from "react";

import { useAuth } from "@/app/_providers/auth-provider";
import { AccessDenied } from "@/components/auth/access-denied";

/** Either permission lets a person in, as the API has it; which tables, it decides. */
export function DataTablesGuard({ children }: { children: ReactNode }) {
  const { permissions, isAdmin, loading } = useAuth();
  if (loading) return null;
  if (!isAdmin && !permissions["data_tables:read"] && !permissions["data_tables:update"]) return <AccessDenied />;
  return <>{children}</>;
}
