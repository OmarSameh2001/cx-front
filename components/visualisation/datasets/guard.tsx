"use client";

import type { ReactNode } from "react";

import { useAuth } from "@/app/_providers/auth-provider";
import { AccessDenied } from "@/components/auth/access-denied";

/** Either permission lets a person in, as the API has it; which datasets, it decides. */
export function DatasetsGuard({ children }: { children: ReactNode }) {
  const { permissions, isAdmin, loading } = useAuth();
  if (loading) return null;
  if (!isAdmin && !permissions["datasets:read"] && !permissions["datasets:update"]) return <AccessDenied />;
  return <>{children}</>;
}
