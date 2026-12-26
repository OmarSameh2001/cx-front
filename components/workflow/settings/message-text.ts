import type { RuleFields } from "@/dto/workflow/document";
import type { Rule } from "@/utils/rules/engine";

// The title and body of a notification. The rule format can't join texts, so
// each is either a text as written or one value put in as it is.

export type MessageText =
  | { kind: "text"; text: string }
  | { kind: "value"; path: string }
  // any other rule, kept as it is
  | { kind: "custom"; rule: Rule };

export function parseText(rule: Rule | undefined): MessageText {
  if (rule === undefined || rule === null) return { kind: "text", text: "" };
  if (typeof rule === "string") return { kind: "text", text: rule };
  if (typeof rule === "object" && !Array.isArray(rule) && Object.keys(rule).length === 1 && typeof rule.var === "string") {
    return { kind: "value", path: rule.var };
  }
  return { kind: "custom", rule };
}

/** undefined: nothing yet, so the message lacks it and the check says so. */
export function compileText(text: MessageText): Rule | undefined {
  if (text.kind === "custom") return text.rule;
  if (text.kind === "value") return { var: text.path };
  return text.text === "" ? undefined : text.text;
}

export function withParam(params: RuleFields, name: string, rule: Rule | undefined): RuleFields {
  const next = { ...params };
  if (rule === undefined) delete next[name];
  else next[name] = rule;
  return next;
}
