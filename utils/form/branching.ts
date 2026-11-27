import type { FormSection, SectionTarget } from "@/dto/form/form";
import { isDisplayType, isGridType } from "@/dto/form/form-field";

// Helpers shared by the form builder and the fillers: required answers,
// section targets and their labels. Which questions are shown and where the
// path goes is utils/form/logic.ts (E2.3), which mirrors the backend.

type Branching = Record<string, SectionTarget>;

// Minimal shapes so both FormRead and the public form fit.
export interface BranchTarget {
  value: SectionTarget;
  label: string;
}

/** An option being edited: its rule is still stored under `from`. */
export interface OptionRename {
  from: string;
  to: string;
}

// Rules are keyed by answer text, so an option named "constructor" or
// "__proto__" must never reach Object.prototype: read and write own keys only.
export function ruleFor(branching: Branching | null | undefined, key: string): SectionTarget | undefined {
  return branching && Object.hasOwn(branching, key) ? branching[key] : undefined;
}

/** Copy of `branching` with the rule for `key` set, or removed when target is null. */
export function setBranchRule(
  branching: Branching | null | undefined,
  key: string,
  target: SectionTarget | null
): Branching | undefined {
  const entries = Object.entries(branching ?? {}).filter(([k]) => k !== key);
  if (target != null) entries.push([key, target]);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

// The backend's canonical section order: by `order`, then by id.
import { orderedSections } from "./logic";
export { orderedSections };

// Same rule as the backend's _is_empty.
export function isAnswerMissing(value: unknown): boolean {
  return (
    value == null ||
    value === "" ||
    (Array.isArray(value) && value.length === 0) ||
    (typeof value === "object" && !Array.isArray(value) && Object.keys(value as object).length === 0)
  );
}

// Same rule as the backend's is_incomplete: a grid needs every row.
export function isIncomplete(
  field: { type: string; config?: { rows?: string[] } | null },
  value: unknown
): boolean {
  if (isAnswerMissing(value)) return true;
  if (isGridType(field.type)) {
    const answers = value as Record<string, unknown>;
    return (field.config?.rows ?? []).some((row) => isAnswerMissing(answers[row]));
  }
  return false;
}

export function firstMissingRequired<
  F extends { id: number; type: string; is_required: boolean; config?: { rows?: string[] } | null },
>(fields: F[], answers: Record<string, unknown>): F | null {
  return (
    fields.find(
      (f) => f.is_required && !isDisplayType(f.type) && isIncomplete(f, answers[String(f.id)])
    ) ?? null
  );
}

// ── Builder helpers ───────────────────────────────────────────────────────────

// <select> values: "" for no rule, "end", or the section id.
export function encodeTarget(target: SectionTarget | null | undefined): string {
  return target == null ? "" : String(target);
}

export function decodeTarget(value: string): SectionTarget | null {
  if (value === "") return null;
  if (value === "end") return "end";
  return Number(value);
}

/** The words these helpers show; pages pass them in the page's language. */
export type BranchLabels = {
  section: (number: number, title: string) => string;
  end: string;
  yes: string;
  no: string;
};

export const ENGLISH_BRANCH_LABELS: BranchLabels = {
  section: (number, title) => `Section ${number}${title ? `: ${title}` : ""}`,
  end: "End form",
  yes: "Yes",
  no: "No",
};

export function sectionLabel(section: { title: string }, index: number, labels: BranchLabels = ENGLISH_BRANCH_LABELS): string {
  return labels.section(index + 1, section.title.trim());
}

/** Valid jump targets from a section: every later section, then "End form". */
export function sectionBranchTargets(
  sections: FormSection[],
  sectionId: number,
  labels: BranchLabels = ENGLISH_BRANCH_LABELS
): BranchTarget[] {
  const ordered = orderedSections(sections);
  const i = ordered.findIndex((s) => s.id === sectionId);
  const later = ordered
    .map((s, idx) => ({ value: s.id as SectionTarget, label: sectionLabel(s, idx, labels) }))
    .slice(i + 1);
  return [...later, { value: "end", label: labels.end }];
}

/**
 * Moves a rule from an option's old text to its new text. Called once the
 * edit is finished (on blur), not per keystroke, so text that briefly matches
 * another option can't capture that option's rule.
 */
export function renameBranchKey(
  branching: Branching | undefined,
  from: string,
  to: string,
  nextOptions: string[]
): Branching | undefined {
  const target = ruleFor(branching, from);
  // no rule, or another option still carries the old text and keeps it
  if (target === undefined || nextOptions.includes(from)) return branching;
  let next = setBranchRule(branching, from, null);
  // an emptied option has no answer to branch on; a duplicate keeps its own rule
  if (to.trim() !== "" && ruleFor(next, to) === undefined) next = setBranchRule(next, to, target);
  return next;
}

/** Drops the rule of a removed option. */
export function dropBranchKey(
  branching: Branching | undefined,
  key: string,
  nextOptions: string[]
): Branching | undefined {
  if (ruleFor(branching, key) === undefined || nextOptions.includes(key)) return branching;
  return setBranchRule(branching, key, null);
}
