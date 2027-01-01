import type { WorkflowDocument, WorkflowNode } from "@/dto/workflow/document";
import type { WorkflowFormFields, WorkflowIssue, WorkflowReferences } from "@/dto/workflow/workflow";
import type { Tables } from "./row-values";
import type { StepForms } from "./sources";

// Between the canvas (components/workflow/canvas) and the settings panel of
// the chosen node (./node-settings.tsx): the canvas holds the document, and
// the panel hands back the node as it should be.
export interface NodeSettingsProps {
  node: WorkflowNode;
  /** The whole draft: rules may read the trigger's fields and earlier decisions. */
  document: WorkflowDocument;
  /** A whole new node of the same id and type; name and config may differ. */
  onChange: (node: WorkflowNode) => void;
  /** This node's own issues; `field` says which setting each is about. */
  issues: WorkflowIssue[];
  /** The field an issue was clicked for: scroll to it and focus it. `at`
   * changes on each click, so the same one can be asked for again. */
  focus?: { field: string | null; at: number } | null;
  /** Names of the ids already in the draft; add what is picked with onReferences. */
  references: WorkflowReferences;
  onReferences: (kind: keyof WorkflowReferences, id: number, name: string) => void;
  /** What the trigger's form asks; null while loading, or without a form. */
  formFields: WorkflowFormFields | null;
  /** What the forms of the form steps ask, by form id. */
  stepForms: StepForms;
  /** The data tables of the table steps and of their links; one still being read is missing. */
  tables: Tables;
  /** The workflow being edited, which can't start itself. */
  workflowId: number;
  readOnly: boolean;
}
