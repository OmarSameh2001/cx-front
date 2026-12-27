import { expect, test } from "@playwright/test";

import { readsPath } from "../components/workflow/settings/paths";
import { compileSet, parseSet } from "../utils/form/conditions";
import { equal, type Rule } from "../utils/rules/engine";

// E3.9: the two rules of the workflow templates (cx-api modules/workflows/
// templates.py) must be ones the rule editor can show as rows, not as a custom
// rule. Needs no server: the editor's own parse and compile run in Node.

const WORKING_DAYS = { var: "fields.working_days" };
const SHORT_LEAVE: Rule = { and: [{ and: [{ ">=": [WORKING_DAYS, 1] }, { "<=": [WORKING_DAYS, 3] }] }] };
const LOW_SCORE_ABOUT_AN_EMPLOYEE: Rule = {
  and: [{ and: [{ "<": [{ var: "submission.score" }, 60] }, { not: { empty: { var: "subject.id" } } }] }],
};

test.describe("template rules", () => {
  for (const [name, rule] of [["1 to 3 working days", SHORT_LEAVE], ["low score, about an employee", LOW_SCORE_ABOUT_AN_EMPLOYEE]] as const) {
    test(`${name} is editable as rows and compiles back to itself`, () => {
      const set = parseSet(rule, readsPath);
      expect(set, "not a custom rule").not.toBeNull();
      expect(equal(compileSet(set!), rule)).toBe(true);
    });
  }

  test("the subject's employee reads as answered / not answered, with no value", () => {
    const set = parseSet(LOW_SCORE_ABOUT_AN_EMPLOYEE, readsPath)!;
    expect(set.groups[0].conditions[1]).toEqual({ source: { kind: "path", path: "subject.id" }, op: "answered" });
  });

  test("a rule on the employee is custom where the editor can't read the path", () => {
    expect(parseSet(LOW_SCORE_ABOUT_AN_EMPLOYEE, () => false)).toBeNull();
  });
});
