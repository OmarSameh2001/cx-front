import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, test } from "@playwright/test";
import ts from "typescript";

import { answerValue, walk, type LogicField } from "../utils/form/logic";
import {
  compileSet,
  parseSet,
  sanitizeLogic,
  withRoutes,
  type ConditionSet,
} from "../utils/form/conditions";
import type { FormField } from "../dto/form/form-field";
import type { FormSection } from "../dto/form/form";

// E2.3: the browser's form logic against the shared examples, the same file
// the API's tests run (cx-api/tests/test_form_logic.py). A failure here
// means the browser could show, hide or page differently from what the
// server accepts. Needs no server: the cases run in Node, then again inside
// Chromium.

const FORMS_DIR = process.env.E2E_FORMS_DIR ?? path.resolve(__dirname, "../../cx-api/modules/forms");
const ENGINE_TS = path.resolve(__dirname, "../utils/rules/engine.ts");
const LOGIC_TS = path.resolve(__dirname, "../utils/form/logic.ts");

type ValueCase = { name: string; field: Partial<LogicField>; raw: unknown; value: unknown };
type PathCase = {
  name: string;
  form: { type?: string; sections?: unknown[]; fields: Partial<LogicField>[] };
  answers: Record<string, unknown>;
  hidden?: Record<string, unknown>;
  respondent?: Record<string, unknown>;
  sections: number[] | null;
  shown: number[];
  required?: number[];
};
const shared = JSON.parse(readFileSync(path.join(FORMS_DIR, "logic_cases.json"), "utf8"));
const values: ValueCase[] = shared.values;
const paths: PathCase[] = shared.paths;

function fieldOf(data: Partial<LogicField>): LogicField {
  return {
    key: data.id != null ? `k${data.id}` : null,
    type: "single_choice",
    order: 0,
    section_id: null,
    visible_if: null,
    branching: null,
    config: null,
    ...data,
  } as LogicField;
}

/** JSON equality where 3 matches 3.0 but true never matches 1 (as in the Python test). */
function same(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && expected.every((e, i) => same(actual[i], e));
  }
  if (expected !== null && typeof expected === "object") {
    if (actual === null || typeof actual !== "object" || Array.isArray(actual)) return false;
    const a = actual as Record<string, unknown>;
    const e = expected as Record<string, unknown>;
    const keys = Object.keys(e);
    return Object.keys(a).length === keys.length && keys.every((k) => Object.hasOwn(a, k) && same(a[k], e[k]));
  }
  return actual === expected;
}

type Outcome = { value?: unknown; sections?: number[] | null; shown?: number[]; required?: number[] };

function check(valueOutcomes: Outcome[], pathOutcomes: Outcome[]) {
  const failures = [
    ...values.flatMap((c, i) =>
      same(valueOutcomes[i].value, c.value) ? [] : [`${c.name}: got ${JSON.stringify(valueOutcomes[i].value)}`],
    ),
    ...paths.flatMap((c, i) => {
      const got = pathOutcomes[i];
      const sorted = (ids: number[]) => [...ids].sort((a, b) => a - b);
      const ok =
        same(got.sections, c.sections) &&
        same(sorted(got.shown!), sorted(c.shown)) &&
        (c.required === undefined || same(sorted(got.required!), sorted(c.required)));
      return ok ? [] : [`${c.name}: got ${JSON.stringify(got)}, wanted ${JSON.stringify({ sections: c.sections, shown: c.shown })}`];
    }),
  ];
  expect(failures, `${failures.length} cases differ`).toEqual([]);
}

test("the shared file has cases, uniquely named", () => {
  expect(values.length).toBeGreaterThan(30);
  expect(paths.length).toBeGreaterThan(30);
  const names = [...values, ...paths].map((c) => c.name);
  expect(new Set(names).size).toBe(names.length);
});

test("every shared case passes in Node", () => {
  check(
    values.map((c) => ({ value: answerValue(fieldOf(c.field), c.raw) })),
    paths.map((c) => {
      const p = walk(
        { type: c.form.type, sections: c.form.sections as never, fields: c.form.fields.map(fieldOf) },
        c.answers,
        c.hidden ?? null,
        c.respondent ?? null,
      );
      return { sections: p.sections, shown: [...p.shown], required: [...p.required] };
    }),
  );
});

test("every shared case passes inside the browser", async ({ page }) => {
  // the logic as the browser runs it: the TypeScript compiled to plain JS,
  // loaded into an empty page with the engine it imports
  const compile = (file: string) =>
    ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
  await page.setContent("<!doctype html><title>logic</title>");
  await page.addScriptTag({ content: `window.RuleEngine = (function (exports) {\n${compile(ENGINE_TS)}\nreturn exports;\n})({});` });
  await page.addScriptTag({
    content: `window.FormLogic = (function (exports, require) {\n${compile(LOGIC_TS)}\nreturn exports;\n})({}, function () { return window.RuleEngine; });`,
  });

  const outcomes: string = await page.evaluate((input: string) => {
    type Logic = typeof import("../utils/form/logic");
    type Any = Record<string, never>;
    const logic = (window as unknown as { FormLogic: Logic }).FormLogic;
    const { values, paths } = JSON.parse(input) as { values: Any[]; paths: Any[] };
    const defaults = { type: "single_choice", order: 0, section_id: null, visible_if: null, branching: null, config: null };
    const fieldOf = (d: Record<string, unknown>) => ({ ...defaults, key: d.id != null ? `k${d.id}` : null, ...d }) as never;
    return JSON.stringify([
      values.map((c) => ({ value: logic.answerValue(fieldOf(c.field), c.raw) ?? null })),
      paths.map((c) => {
        const form = c.form as { type?: string; sections?: never; fields: Record<string, unknown>[] };
        const p = logic.walk(
          { type: form.type, sections: form.sections, fields: form.fields.map(fieldOf) },
          c.answers,
          c.hidden ?? null,
          (c.respondent as never) ?? null,
        );
        return { sections: p.sections, shown: [...p.shown], required: [...p.required] };
      }),
    ]);
  }, JSON.stringify({ values, paths }));
  const [valueOutcomes, pathOutcomes] = JSON.parse(outcomes) as [Outcome[], Outcome[]];
  check(valueOutcomes, pathOutcomes);
});

// ── the condition builder ───────────────────────────────────────────────────

const SETS: ConditionSet[] = [
  { join: "and", groups: [{ join: "and", conditions: [{ source: { kind: "q", key: "a" }, op: "eq", value: "Yes" }]}] },
  {
    join: "or",
    groups: [
      {
        join: "and",
        conditions: [
          { source: { kind: "q", key: "a" }, op: "between", value: [7, 9] },
          { source: { kind: "q", key: "b" }, op: "contains", value: "Refund" },
          { source: { kind: "q", key: "c" }, op: "not_contains", value: "x" },
        ],
      },
      {
        join: "or",
        conditions: [
          { source: { kind: "q", key: "d" }, op: "any_of", value: ["A", "B"] },
          { source: { kind: "q", key: "d" }, op: "none_of", value: ["C"] },
          { source: { kind: "q", key: "e" }, op: "all_of", value: ["x", "y"] },
          { source: { kind: "q", key: "f", row: 2 }, op: "neq", value: "Agree" },
          { source: { kind: "hidden", name: "channel" }, op: "eq", value: "branch" },
          { source: { kind: "q", key: "g" }, op: "yes" },
          { source: { kind: "q", key: "g" }, op: "no" },
          { source: { kind: "q", key: "h" }, op: "answered" },
          { source: { kind: "q", key: "h" }, op: "not_answered" },
          { source: { kind: "q", key: "i" }, op: "lt", value: "2026-01-01" },
          { source: { kind: "q", key: "i" }, op: "gte", value: 3 },
        ],
      },
    ],
  },
];

test("the condition builder reads back every rule it writes", () => {
  for (const set of SETS) {
    const rule = compileSet(set);
    expect(parseSet(rule), JSON.stringify(rule)).toEqual(set);
  }
});

test("rules the builder didn't write stay custom", () => {
  for (const rule of [
    { "==": [{ var: "q.a" }, 1] }, // no groups
    { and: [{ "==": [{ var: "q.a" }, 1] }] }, // one level only
    { and: [{ or: [{ "+": [1, 2] }] }] }, // an operator the builder doesn't write
    { and: [{ or: [{ "==": [{ var: { if: [true, "q.a", "q.b"] } }, 1] }] }] }, // computed path
    { and: [{ or: [{ "==": [1, { var: "q.a" }] }] }] }, // reversed
  ]) {
    expect(parseSet(rule), JSON.stringify(rule)).toBeNull();
  }
  expect(compileSet({ join: "and", groups: [{ join: "or", conditions: [] }] })).toBeNull();
});

function builderField(over: Partial<FormField> & { id: string; key: string }): FormField {
  return { question: over.id, type: "text", order: 0, is_required: false, score_weight: 0, section_id: null, ...over };
}

test("old branching opens as its section's routes", () => {
  const sections: FormSection[] = [
    { id: 1, title: "One", order: 0, score_weight: 1 },
    { id: 2, title: "Two", order: 1, score_weight: 1 },
  ];
  const fields = [builderField({ id: "x", key: "kx", type: "boolean", section_id: 1, branching: { true: "end" } })];
  const out = withRoutes(sections, fields);
  expect(out.sections[0].routes).toEqual([{ when: { "==": [{ var: "q.kx" }, true] }, to: "end" }]);
  expect(out.sections[1].routes).toBeUndefined();
  expect(out.fields[0].branching).toBeUndefined();
});

test("rules that no longer fit the form are dropped before saving", () => {
  const sections: FormSection[] = [
    { id: 1, title: "One", order: 0, score_weight: 1, routes: [{ when: { var: "q.b" }, to: 2 }] },
    { id: 2, title: "Two", order: 1, score_weight: 1, routes: [{ when: { var: "q.a" }, to: 1 }] },
  ];
  const fields = [
    builderField({ id: "a", key: "a", section_id: 1, order: 0 }),
    builderField({ id: "b", key: "b", section_id: 2, order: 0, visible_if: { var: "q.a" } }),
    builderField({ id: "c", key: "c", section_id: 1, order: 1, visible_if: { var: "q.b" } }), // reads later
    builderField({ id: "d", key: "d", section_id: 2, order: 1, visible_if: { var: "hidden.gone" } }),
  ];
  const out = sanitizeLogic(sections, fields, new Set());
  expect(out.changed).toBe(true);
  expect(out.fields.map((f) => f.visible_if ?? null)).toEqual([null, { var: "q.a" }, null, null]);
  // section 1 reads a later question; section 2 goes backwards
  expect(out.sections.map((s) => s.routes ?? null)).toEqual([null, null]);
  // exams keep the rules that fit, as questionnaires do (T2.10.23)
  const kept = sanitizeLogic(sections, fields.slice(0, 2), new Set());
  expect(kept.fields[1].visible_if).toEqual({ var: "q.a" });
});
