import type { FormBehaviour, FormScoring, FormSection, FormType, SubmitterType } from "@/dto/form/form";
import type { FormField } from "@/dto/form/form-field";
import type { FormTheme } from "@/dto/form/question-config";
import type { LookupResult } from "@/dto/lookup/lookup";

// Everything the form builder edits (T2.10.11): one step of undo, what the
// edit page saves by itself, and what the new-form page keeps in the browser.
export interface EditorState {
  name: string;
  description: string;
  submitterType: SubmitterType[];
  formType: FormType;
  timeLimit: string;
  maxAttempts: string;
  resultsRevealed: boolean;
  theme: FormTheme | null;
  behaviour: FormBehaviour;
  scoring: FormScoring;
  selectedUnits: LookupResult[];
  fields: FormField[];
  sections: FormSection[];
}

/** Two states save the same when this is: field ids aside, which a save hands out. */
export const editorKey = (s: EditorState): string =>
  JSON.stringify({
    ...s,
    selectedUnits: s.selectedUnits.map((u) => u.id),
    fields: s.fields.map((f) => ({ ...f, id: undefined, serverId: undefined })),
  });

/** Where the new-form page keeps an unsaved form, per person. */
export const newFormBackupKey = (userId: number | null | undefined): string => `cx.builder.new-form.${userId ?? "anyone"}`;
