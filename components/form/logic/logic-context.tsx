"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { FormSection, HiddenFieldDef } from "@/dto/form/form";
import { isDisplayType, type FormField } from "@/dto/form/form-field";
import { rankedFields } from "@/utils/form/conditions";

// What the logic editors (E2.3) need to know about the whole form: the
// questions a rule may read, how to name them, and the hidden fields.
interface LogicScopeValue {
  /** Conditions and routes are for questionnaires only. */
  enabled: boolean;
  sections: FormSection[];
  fields: FormField[];
  hiddenFields: HiddenFieldDef[];
  /** "Q3. How was your visit?": questions numbered in the order rules read them. */
  numberOf: (field: FormField) => number;
}

const LogicContext = createContext<LogicScopeValue>({
  enabled: false,
  sections: [],
  fields: [],
  hiddenFields: [],
  numberOf: () => 0,
});

export function LogicScope({
  enabled,
  sections,
  fields,
  hiddenFields,
  children,
}: {
  enabled: boolean;
  sections: FormSection[];
  fields: FormField[];
  hiddenFields: HiddenFieldDef[];
  children: ReactNode;
}) {
  const value = useMemo(() => {
    const numbers = new Map<string, number>();
    let n = 0;
    for (const f of rankedFields(sections, fields)) if (!isDisplayType(f.type)) numbers.set(f.id, ++n);
    return { enabled, sections, fields, hiddenFields, numberOf: (f: FormField) => numbers.get(f.id) ?? 0 };
  }, [enabled, sections, fields, hiddenFields]);
  return <LogicContext.Provider value={value}>{children}</LogicContext.Provider>;
}

export function useLogicScope(): LogicScopeValue {
  return useContext(LogicContext);
}
