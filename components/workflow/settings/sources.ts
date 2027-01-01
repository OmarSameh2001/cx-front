import { isGridType, type FormField } from "@/dto/form/form-field";
import { UNIT_TYPES } from "@/dto/unit/unit";
import type { WorkflowDocument, WorkflowNode } from "@/dto/workflow/document";
import type { WorkflowFormFields } from "@/dto/workflow/workflow";
import { optionsOf, valueKind, type ValueKind } from "@/utils/form/conditions";
import { equal } from "@/utils/rules/engine";
import { parseMapping } from "./field-mapping";
import { stepsBefore, triggerOf } from "./graph";
import { rowSources, type Tables } from "./row-values";

// What the rules of one step may read besides the form's answers and hidden
// values. Without texts: the panel puts them in the page's language.

export interface SourceInfo {
  path: string;
  of: "field" | "decision" | "answer" | "row" | "fixed";
  /** a field's name, a step's id, or the path itself */
  name: string;
  /** of "answer": what was asked, and which row of it. Of "row": the column
   * (none: the row itself), and the link column it is read through */
  question?: string;
  row?: string;
  kind: ValueKind;
  /** the values it can have, for the kinds "choice" and "multi" */
  values?: string[];
}

// a response starts a workflow once it is sent; an exam may be graded after its time ran out
export const SUBMISSION_STATUSES = ["submitted", "late", "expired"] as const;

const FIXED: SourceInfo[] = [
  { path: "submission.score", kind: "number" },
  { path: "submission.status", kind: "choice", values: [...SUBMISSION_STATUSES] },
  { path: "submission.attempt_number", kind: "number" },
  { path: "requester.unit", kind: "unit" },
  { path: "requester.role", kind: "role" },
  // only "answered": whether it is about an employee, never who
  { path: "subject.id", kind: "file" },
  { path: "subject.unit", kind: "unit" },
  { path: "unit.id", kind: "unit" },
  { path: "unit.type", kind: "choice", values: [...UNIT_TYPES] },
].map((s) => ({ ...s, of: "fixed", name: s.path }) as SourceInfo);

/** The form's questions as the form builder's rule editor takes them. */
export function questionsOf(form: WorkflowFormFields | null): FormField[] {
  return (form?.questions ?? []).map((q, order) => ({
    id: q.key, key: q.key, question: q.question, type: q.type, options: q.options ?? undefined, config: q.config,
    order, is_required: false, score_weight: 0,
  }));
}

/** What is known of the trigger's form: null while it is that of the form chosen before. */
export function currentForm(document: WorkflowDocument, form: WorkflowFormFields | null): WorkflowFormFields | null {
  return form !== null && form.form_id === triggerOf(document)?.config.form_id ? form : null;
}

/** Questions that give a whole date: one asked without its year can't be counted from. */
export const dateQuestions = (questions: FormField[]) =>
  questions.filter((q) => q.type === "date" && q.config?.include_year !== false);

const NUMBER_OPS = new Set([
  "+", "-", "*", "/", "%", "abs", "round", "min", "max", "sum", "avg", "length", "days_between", "working_days_between",
]);
const YES_NO_OPS = new Set(["and", "or", "not", "==", "!=", "<", "<=", ">", ">=", "in", "any_of", "all_of", "empty"]);

/** How a mapped field's value is compared. */
export function mappedKind(rule: unknown, questions: FormField[]): Pick<SourceInfo, "kind" | "values"> {
  const mapping = parseMapping(rule as never);
  switch (mapping.kind) {
    case "score":
    case "working_days":
    case "days":
      return { kind: "number" };
    case "hidden":
      return { kind: "hidden" };
    case "fixed":
      return { kind: typeof mapping.value === "number" ? "number" : typeof mapping.value === "boolean" ? "boolean" : "text" };
    case "question": {
      const question = questions.find((q) => q.key === mapping.key);
      if (!question) return { kind: "text" };
      // a whole grid is only answered or not: its rows are asked about one by one
      if (isGridType(question.type) && mapping.row === undefined) return { kind: "file" };
      const kind = valueKind(question, mapping.row) ?? "text";
      return kind === "choice" || kind === "multi" ? { kind, values: optionsOf(question, mapping.row) } : { kind };
    }
    default: {
      const op = typeof rule === "object" && rule !== null ? Object.keys(rule)[0] : "";
      return { kind: NUMBER_OPS.has(op) ? "number" : YES_NO_OPS.has(op) ? "boolean" : "text" };
    }
  }
}

/** What a step can have come to, as later rules read it. */
function outcomesOf(node: WorkflowNode): string[] {
  switch (node.type) {
    case "task":
    case "form":
      return ["done"];
    case "approval":
      // one that is sent back isn't decided: the workflow starts over
      return node.config.on_reject === "return" ? ["approved"] : ["approved", "rejected"];
    case "sub_workflow":
      return ["completed", "approved", "rejected"];
    default:
      return [];
  }
}

/** The forms of the form steps, by form id. */
export type StepForms = Record<number, WorkflowFormFields>;

/** The answers to the form of a form step: a grid row by row, as rules ask about it. */
function answersOf(node: WorkflowNode, forms: StepForms, asked = questionsOf): SourceInfo[] {
  const form = node.type === "form" && node.config.form_id !== null ? forms[node.config.form_id] : undefined;
  return asked(form ?? null).flatMap((q): SourceInfo[] => {
    const path = `forms.${node.id}.${q.key}`;
    const rows = isGridType(q.type) ? (q.config?.rows ?? []) : [undefined];
    return rows.flatMap((row, i) => {
      const at = row === undefined ? undefined : i;
      const kind = valueKind(q, at);
      if (kind === null) return [];
      return [{
        path: at === undefined ? path : `${path}.${at}`, of: "answer" as const, name: node.id, question: q.question, row, kind,
        ...(kind === "choice" || kind === "multi" ? { values: optionsOf(q, at) } : {}),
      }];
    });
  });
}

/** What the rules of `node` may read: the trigger's fields first, then the
 * decisions of the steps before it, the forms filled in there and the rows of
 * its table steps, then what every response has. */
export function sourcesFor(
  document: WorkflowDocument, node: WorkflowNode, questions: FormField[], forms: StepForms, tables: Tables,
): SourceInfo[] {
  // nothing is worked out or decided when the trigger looks at a response
  if (node.type === "trigger") return FIXED;
  const before = stepsBefore(document, node.id);
  const fields = Object.entries(triggerOf(document)?.config.fields ?? {}).map(
    ([name, rule]): SourceInfo => ({ path: `fields.${name}`, of: "field", name, ...mappedKind(rule, questions) }),
  );
  const decisions = document.nodes.flatMap((n): SourceInfo[] => {
    const values = before.has(n.id) ? outcomesOf(n) : [];
    if (values.length === 0) return [];
    return [{ path: `decisions.${n.id}.outcome`, of: "decision", name: n.id, kind: "choice", values }];
  });
  const answers = document.nodes.flatMap((n) => (before.has(n.id) ? answersOf(n, forms) : []));
  return [...fields, ...decisions, ...answers, ...rowSources(document, node, tables), ...FIXED];
}

/** The dates a step may wait for: answers, mapped fields and row columns that hold a whole one. */
export function datesFor(
  document: WorkflowDocument, node: WorkflowNode, questions: FormField[], forms: StepForms, tables: Tables,
): { path: string; question?: FormField; source?: SourceInfo }[] {
  const whole = dateQuestions(questions);
  const before = stepsBefore(document, node.id);
  const isWhole = (rule: unknown) => whole.some((q) => equal(rule, { var: `q.${q.key}` }));
  const fields = Object.entries(triggerOf(document)?.config.fields ?? {}).filter(([, rule]) => isWhole(rule));
  return [
    ...whole.map((question) => ({ path: `q.${question.key}`, question })),
    ...fields.map(([name]) => {
      const path = `fields.${name}`;
      return { path, source: { path, of: "field", name, kind: "date" } as SourceInfo };
    }),
    ...document.nodes
      .flatMap((n) => (before.has(n.id) ? answersOf(n, forms, (form) => dateQuestions(questionsOf(form))) : []))
      .map((source) => ({ path: source.path, source })),
    ...rowSources(document, node, tables).filter((s) => s.kind === "date").map((source) => ({ path: source.path, source })),
  ];
}
