"use client";
import { useSearchParams } from "next/navigation";
import { AuthGuard } from "@/components/protection/authorization";

/** Answering a form needs forms:read, but not one that a workflow task asks
 * for (?answer) or returned (?task): being asked is enough, and the API checks
 * whose task it is before it gives anything of the form. */
export function ExamGuard({ children }: { children: React.ReactNode }) {
    const search = useSearchParams();
    if (search.get("answer") || search.get("task")) return <>{children}</>;
    return <AuthGuard permission="forms:read">{children}</AuthGuard>;
}
