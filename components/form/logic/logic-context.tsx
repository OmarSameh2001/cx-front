"use client";

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { LookupResult } from "@/dto/lookup/lookup";
import { LookupService } from "@/services/lookup/lookup";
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
  /** The organisation's units and roles, for rules that read the respondent's (T2.11.13). */
  units: LookupResult[];
  roles: LookupResult[];
}

const lookups = new LookupService();

const LogicContext = createContext<LogicScopeValue>({
  enabled: false,
  sections: [],
  fields: [],
  hiddenFields: [],
  numberOf: () => 0,
  units: [],
  roles: [],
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
  // the choices a unit or role condition offers; the lists the person may see
  const [units, setUnits] = useState<LookupResult[]>([]);
  const [roles, setRoles] = useState<LookupResult[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    lookups.units(undefined, 100).then((r) => !cancelled && setUnits(r)).catch(() => undefined);
    lookups.roles(undefined, 100).then((r) => !cancelled && setRoles(r)).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  const value = useMemo(() => {
    const numbers = new Map<string, number>();
    let n = 0;
    for (const f of rankedFields(sections, fields)) if (!isDisplayType(f.type)) numbers.set(f.id, ++n);
    return { enabled, sections, fields, hiddenFields, numberOf: (f: FormField) => numbers.get(f.id) ?? 0, units, roles };
  }, [enabled, sections, fields, hiddenFields, units, roles]);
  return <LogicContext.Provider value={value}>{children}</LogicContext.Provider>;
}

export function useLogicScope(): LogicScopeValue {
  return useContext(LogicContext);
}
