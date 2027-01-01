"use client";

import { createContext, useContext } from "react";
import type { RuleScope } from "@/components/form/logic/condition-editor";
import type { FormField } from "@/dto/form/form-field";
import type { WorkflowDocument, WorkflowNode } from "@/dto/workflow/document";
import type { WorkflowReferences } from "@/dto/workflow/workflow";
import type { Tables } from "./row-values";
import type { StepForms } from "./sources";

// What every part of the panel needs of the node it is for.
interface SettingsValue {
  document: WorkflowDocument;
  node: WorkflowNode;
  readOnly: boolean;
  /** Starts every element id of this panel: two may be on the page at once. */
  prefix: string;
  /** The issues to show at each anchor (issues.ts). */
  placed: Map<string, string[]>;
  /** An id's name; a plain "not available (#12)" when there is none. */
  nameOf: (kind: keyof WorkflowReferences, id: number) => string;
  onReferences: (kind: keyof WorkflowReferences, id: number, name: string) => void;
  /** The trigger's form, once one is chosen and its questions have arrived. */
  questions: FormField[];
  hiddenFields: { key: string; label?: string | null }[];
  /** What the forms of the form steps ask, by form id. */
  stepForms: StepForms;
  /** The data tables of the table steps, and those their links name, by id. */
  tables: Tables;
  formState: "known" | "none" | "unknown";
  ruleScope: RuleScope;
}

const SettingsContext = createContext<SettingsValue | null>(null);
export const SettingsProvider = SettingsContext.Provider;

export function useSettings(): SettingsValue {
  const value = useContext(SettingsContext);
  if (!value) throw new Error("useSettings needs the settings panel around it");
  return value;
}
