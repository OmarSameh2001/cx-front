"use client";

import { ArrowRight, EyeOff } from "lucide-react";
import type { AuditChange } from "@/dto/audit/audit";

// Changed fields that hold ids of other records, per kind of record, so
// their names can be shown (the API sends the names with each page).
const REFS: Record<string, Record<string, string>> = {
  employee: { role_id: "role", unit_id: "unit", manager_id: "employee", assigned_units: "unit" },
  unit: { parent_unit_id: "unit" },
  form: { assigned_to_units: "unit" },
};

const FIELD_LABELS: Record<string, string> = {
  role_id: "Role",
  unit_id: "Unit",
  parent_unit_id: "Parent unit",
  manager_id: "Manager",
  assigned_units: "Assigned units",
  assigned_to_units: "Assigned units",
  is_active: "Active",
  is_archived: "Archived",
  is_platform_admin: "Platform admin",
  is_system: "System role",
  submitter_type: "Who can answer",
  logo_file_id: "Logo",
  right_answer: "Correct answer",
  score_weight: "Weight",
};

function humanize(part: string): string {
  if (FIELD_LABELS[part]) return FIELD_LABELS[part];
  const words = part.replace(/_id$/, "").replace(/_/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// "settings.max_attempts" -> "Settings › Max attempts";
// "k3f9.right_answer" (a question key) -> the question, when known
export function fieldLabel(field: string, questions?: Record<string, string>): string {
  return field
    .split(".")
    .map((part) => questions?.[part] ?? humanize(part))
    .join(" › ");
}

function formatValue(value: unknown, refKind: string | undefined, names: Record<string, Record<string, string>>): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (refKind && (typeof value === "number" || typeof value === "string")) {
    return names[refKind]?.[String(value)] ?? `#${value}`;
  }
  if (Array.isArray(value)) return value.map((v) => formatValue(v, refKind, names)).join(", ") || "—";
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if ("too_large" in record) return "(too large to show)";
    return JSON.stringify(value);
  }
  return String(value);
}

export function ChangeList({
  changes,
  entityType,
  names,
  questions,
}: {
  changes: AuditChange[];
  entityType: string | null;
  names: Record<string, Record<string, string>>;
  questions?: Record<string, string>;
}) {
  if (changes.length === 0) return null;
  const refs = REFS[entityType ?? ""] ?? {};

  return (
    <ul className="space-y-1.5 text-sm">
      {changes.map((change) => {
        const refKind = refs[change.field.split(".")[0]];
        return (
          <li key={change.field} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="font-medium text-foreground">{fieldLabel(change.field, questions)}:</span>
            {change.kind === "hidden" && (
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <EyeOff size={14} /> changed (value not shown)
              </span>
            )}
            {change.kind === "value" && (
              <span className="inline-flex flex-wrap items-center gap-1.5 min-w-0">
                <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground line-through break-all">
                  {formatValue(change.old, refKind, names)}
                </span>
                <ArrowRight size={14} className="text-muted-foreground shrink-0" />
                <span className="rounded bg-accent px-1.5 py-0.5 text-accent-foreground break-all">
                  {formatValue(change.new, refKind, names)}
                </span>
              </span>
            )}
            {change.kind === "set" && (
              <span className="inline-flex flex-wrap items-center gap-1.5">
                {change.added.map((item) => (
                  <span key={`+${String(item)}`} className="rounded border border-success/40 bg-success/10 px-1.5 py-0.5 text-foreground">
                    + {formatValue(item, refKind, names)}
                  </span>
                ))}
                {change.removed.map((item) => (
                  <span key={`-${String(item)}`} className="rounded border border-destructive/40 bg-destructive/10 px-1.5 py-0.5 text-foreground line-through">
                    − {formatValue(item, refKind, names)}
                  </span>
                ))}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
