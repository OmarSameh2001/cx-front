import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { ADMIN, AGENT, FormShelf, signedInAs, speak, type Lang, type MadeForm } from "./forms-e29";

// E2.10, T2.10.15: the main screens against WCAG 2.2 A and AA, in English and
// Arabic, with axe. Serious and critical problems fail the test; the rest are
// written to the report for a person to look at.

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

const RULES = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const CONTRAST: string[] = [];

async function audit(page: Page, where: string): Promise<void> {
  // a page that is still loading has nothing to check: it has content, and
  // nothing on it says it's loading
  await page.waitForLoadState("load");
  await expect(page.locator("button, a, input").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/^(Loading|جارٍ التحميل)/)).toHaveCount(0, { timeout: 30_000 });
  const result = await new AxeBuilder({ page }).withTags(RULES).analyze();
  // contrast comes from the theme colours in app/globals.css, which change
  // only with the user's OK: it is reported (CONTRAST), not failed
  for (const v of result.violations.filter((x) => x.id === "color-contrast")) {
    for (const n of v.nodes) CONTRAST.push(`${where}: ${n.target.join(" ")} :: ${n.any[0]?.message ?? ""}`);
  }
  const blocking = result.violations.filter(
    (v) => v.id !== "color-contrast" && (v.impact === "serious" || v.impact === "critical")
  );
  const others = result.violations.filter((v) => v.id !== "color-contrast" && !blocking.includes(v));
  if (others.length) {
    test.info().annotations.push({
      type: "accessibility",
      description: `${where}: ${others.map((v) => `${v.id} (${v.impact}, ${v.nodes.length})`).join(", ")}`,
    });
  }
  expect(
    blocking.map((v) => `${v.id} [${v.impact}] ${v.help}: ${v.nodes.slice(0, 4).map((n) => n.target.join(" ")).join(" | ")}`),
    where
  ).toEqual([]);
}

let admin: APIRequestContext;
let shelf: FormShelf;
let form: MadeForm;
let stepped: MadeForm;

const FIELDS = [
  { question: "Welcome", type: "heading", help_text: "A few questions", order: 0 },
  { question: "How was it?", type: "scale", options: ["Bad", "Good"], is_required: true, order: 1 },
  { question: "Stars", type: "rating", order: 2 },
  { question: "Recommend us?", type: "nps", order: 3 },
  { question: "Pick one", type: "single_choice", options: ["A", "B"], config: { allow_other: true }, order: 4 },
  { question: "Pick some", type: "multi_choice", options: ["A", "B", "C"], order: 5 },
  { question: "Grid", type: "choice_grid", config: { rows: ["Food", "Price"], columns: ["Bad", "Good"] }, order: 6 },
  { question: "Slide", type: "slider", order: 7 },
  { question: "Rank", type: "ranking", options: ["Price", "Speed", "Staff"], order: 8 },
  { question: "When?", type: "date", config: { include_year: false }, order: 9 },
  { question: "How long?", type: "time", config: { mode: "duration" }, order: 10 },
  { question: "Tell us more", type: "long_text", order: 11 },
];

test.beforeAll(async () => {
  admin = await signedInAs(ADMIN);
  shelf = new FormShelf(admin);
  form = await shelf.make({ name: `E2E a11y ${Date.now()}`, submitter_type: ["customer", "employee"], fields: FIELDS });
  stepped = await shelf.make({
    name: `E2E a11y steps ${Date.now()}`,
    settings: { layout: "one_per_screen" },
    fields: FIELDS.slice(0, 4),
  });
});

test.afterAll(async () => {
  await shelf?.clear();
  await admin?.dispose();
  if (CONTRAST.length) {
    console.log(`colour contrast below WCAG AA (theme colours, for the user to decide), ${CONTRAST.length} place(s):`);
    for (const line of [...new Set(CONTRAST)].slice(0, 80)) console.log(`  ${line}`);
  }
});

for (const lang of ["en", "ar"] as Lang[]) {
  test.describe(`in ${lang}`, () => {
    test.describe("signed out", () => {
      test.use({ storageState: { cookies: [], origins: [] } });

      test("sign-in and the public form", async ({ page }) => {
        await speak(page, lang);
        await page.goto("/login");
        await audit(page, `${lang} sign-in`);
        await page.goto(`/public/form/${form.token}`);
        await audit(page, `${lang} public form`);
        await page.goto(`/public/form/${stepped.token}`);
        await audit(page, `${lang} public form, one question per screen`);
      });
    });

    test.describe("an admin", () => {
      test.use({ storageState: ADMIN });

      test("forms, the builder, responses and results", async ({ page }) => {
        await speak(page, lang);
        for (const [path, where] of [
          ["/form", "forms list"],
          ["/form/create", "new form"],
          [`/form/${form.id}`, "builder"],
          [`/form/${form.id}/submissions`, "responses"],
          [`/form/${form.id}/results`, "results"],
        ]) {
          await page.goto(path);
          await audit(page, `${lang} ${where}`);
        }
      });
    });

    test.describe("an employee", () => {
      test.use({ storageState: AGENT });

      test("their forms and the form they answer", async ({ page }) => {
        await speak(page, lang);
        await page.goto("/submissions/mine");
        await audit(page, `${lang} my forms`);
        await page.goto(`/exam/${form.id}`);
        await audit(page, `${lang} answering a form`);
      });
    });
  });
}
