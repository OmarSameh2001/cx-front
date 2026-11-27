"use client";

import type { FormField } from "@/dto/form/form-field";
import type { OptionRename } from "@/utils/form/branching";
import SingleChoice from "../single/single-choice";

interface Props {
  field: FormField;
  onChange: (patch: Partial<FormField>) => void;
  /** Options are frozen (form has responses). */
  locked?: boolean;
  /** Reports the option being renamed, so the correct answers can still be shown mid-edit. */
  onRenaming?: (rename: OptionRename | null) => void;
}

// Multiple choice edits its options like single choice, with checkboxes.
// It never branches, so the branching updates SingleChoice makes are no-ops.
export default function MultiChoice({ field, onChange, locked, onRenaming }: Props) {
  return (
    <SingleChoice field={field} onChange={onChange} locked={locked} onRenaming={onRenaming} marker="square" pictures />
  );
}
