import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, test } from "@playwright/test";
import ts from "typescript";

import { ARITY, OPERATORS, RuleError, evaluateRule, validateRule } from "../utils/rules/engine";

// E1.7: the browser's rule evaluator against the shared examples, the same
// file the API's tests run (cx-api/tests/test_rule_engine.py). A failure here
// means the browser and the server could disagree on a rule.
// Needs no server: the cases run in Node, then again inside Chromium.

const RULES_DIR = process.env.E2E_RULES_DIR ?? path.resolve(__dirname, "../../cx-api/common/services/rules");
const ENGINE_TS = path.resolve(__dirname, "../utils/rules/engine.ts");

type Case = { name: string; rule: unknown; data?: unknown; result?: unknown; error?: boolean };
const cases: Case[] = JSON.parse(readFileSync(path.join(RULES_DIR, "cases.json"), "utf8")).cases;
const schema = JSON.parse(readFileSync(path.join(RULES_DIR, "rule.schema.json"), "utf8"));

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

type Outcome = { name: string; error: boolean; result?: unknown };

function check(outcomes: Outcome[]) {
  const failures = cases.flatMap((c, i) => {
    const got = outcomes[i];
    if (c.error) return got.error ? [] : [`${c.name}: no error, got ${JSON.stringify(got.result)}`];
    if (got.error) return [`${c.name}: unexpected error`];
    return same(got.result, c.result) ? [] : [`${c.name}: got ${JSON.stringify(got.result)}, wanted ${JSON.stringify(c.result)}`];
  });
  expect(failures, `${failures.length} of ${cases.length} cases differ`).toEqual([]);
}

test("the shared file has cases, uniquely named", () => {
  expect(cases.length).toBeGreaterThan(100);
  // those of the calendar (E3.6) too, which the browser runs below
  const working = cases.filter((c) => JSON.stringify(c.rule).includes("working_days_between"));
  expect(working.length).toBeGreaterThanOrEqual(30);
  expect(new Set(cases.map((c) => c.name)).size).toBe(cases.length);
});

test("every shared case passes in Node", () => {
  check(
    cases.map((c) => {
      try {
        return { name: c.name, error: false, result: evaluateRule(c.rule, c.data ?? null) };
      } catch (err) {
        expect(err, c.name).toBeInstanceOf(RuleError);
        return { name: c.name, error: true };
      }
    }),
  );
});

test("malformed rules fail validation as well as evaluation", () => {
  for (const c of cases.filter((x) => x.error)) {
    expect(() => validateRule(c.rule), c.name).toThrow(RuleError);
  }
});

test("the schema lists exactly the engine's operators and argument counts", () => {
  const operation = schema.$defs.operation;
  expect([...operation.propertyNames.enum].sort()).toEqual([...OPERATORS].sort());
  expect(Object.keys(operation.properties).sort()).toEqual([...OPERATORS].sort());
  for (const op of OPERATORS) {
    expect(operation.properties[op]["x-arity"], op).toEqual([...ARITY[op]]);
  }
});

test("every shared case passes inside the browser", async ({ page }) => {
  // the engine as the browser runs it: the TypeScript compiled to plain JS
  // (no Node APIs, no bundler), loaded into an empty page
  const js = ts.transpileModule(readFileSync(ENGINE_TS, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017 },
  }).outputText;
  await page.setContent("<!doctype html><title>rules</title>");
  await page.addScriptTag({ content: `window.RuleEngine = (function (exports) {\n${js}\nreturn exports;\n})({});` });

  const outcomes = await page.evaluate((all: Case[]) => {
    const engine = (window as unknown as { RuleEngine: typeof import("../utils/rules/engine") }).RuleEngine;
    return all.map((c) => {
      try {
        // through JSON, as the result would reach the API
        return { name: c.name, error: false, result: JSON.parse(JSON.stringify(engine.evaluateRule(c.rule, c.data ?? null))) };
      } catch (err) {
        return { name: c.name, error: err instanceof engine.RuleError };
      }
    });
  }, cases);
  check(outcomes);
});
