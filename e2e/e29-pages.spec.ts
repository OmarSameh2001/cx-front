import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import arBuilder from "../messages/ar/builder.json";
import enBuilder from "../messages/en/builder.json";
import {
  ADMIN, AGENT, FormShelf, complaints, emailFor, expectNoSidewaysScroll, ok, sampleAnswers, sampleFields, signedInAs, speak,
  visitor, type Lang, type MadeForm,
} from "./forms-e29";

// E2.9: every page of M0 to M2, in both languages, on a desktop and on a
// phone. Each one opens without complaints in the browser's console, shows no
// untranslated keys, runs the right way, and never scrolls sideways.

test.describe.configure({ mode: "default" });
test.setTimeout(180_000);
test.use({ actionTimeout: 15_000 });

const BUILDER = { en: enBuilder, ar: arBuilder };

let admin: APIRequestContext;
let shelf: FormShelf;
let form: MadeForm;
let exam: MadeForm;
let response: number;
let customer: number;
let mine: number;

test.beforeAll(async () => {
  admin = await signedInAs(ADMIN);
  shelf = new FormShelf(admin);
  form = await shelf.make({
    submitter_type: ["customer", "employee"],
    settings: {
      hidden_fields: [{ key: "branch", label: "Branch" }],
      subject: { employee: "optional", unit: "optional" },
      endings: [{ id: 1, title: "Thank you" }],
    },
    scoring: { enabled: true, pass_mark: 50, bands: [{ label: "Good", min_score: 50 }] },
    sections: [
      { id: 1, title: "First", order: 0 },
      { id: 2, title: "Second", order: 1, routes: [] },
    ],
    fields: sampleFields("en").map((f, i) => ({ ...f, section_id: i < 8 ? 1 : 2, is_required: false, score_weight: 1 })),
  });
  exam = await shelf.make({
    type: "exam", submitter_type: ["employee"], settings: { time_limit_minutes: 30, max_attempts: 5 },
    fields: [
      { question: "Two and two?", type: "single_choice", options: ["3", "4"], right_answer: "4", score_weight: 1, order: 0 },
      { question: "Explain", type: "long_text", score_weight: 1, order: 1 },
    ],
  });
  const anyone = await visitor();
  response = (
    await ok(
      await anyone.post(`/public/forms/${form.token}/submit`, {
        data: {
          customer: { email: emailFor("pages"), first_name: "Page", last_name: "Visitor", phone: "01001234567" },
          answers: sampleAnswers("en", form),
        },
      }),
      201
    )
  ).submission_id;
  await anyone.dispose();
  customer = (await ok(await admin.get(`/submissions/${response}`))).customer_id;
  await ok(await admin.post(`/forms/${form.id}/customer-assignments`, { data: { customer_ids: [customer] } }), 201);

  const agent = await signedInAs(AGENT);
  mine = (await ok(await agent.post("/submissions/start", { data: { form_id: exam.id } }), 201)).id;
  await ok(
    await agent.post(`/submissions/${mine}/submit`, {
      data: { answers: { [exam.f("Two and two?")]: "4", [exam.f("Explain")]: "Because" } },
    })
  );
  await agent.dispose();
});

test.afterAll(async () => {
  test.setTimeout(120_000);
  await shelf?.clear();
  await admin?.dispose();
});

// message keys that reached the page ("submissions.columns.form"); a web
// address such as the domains panel's example forms.yourcompany.com isn't one
const CATEGORIES =
  "common|auth|validation|navigation|home|dashboard|forms|builder|submissions|exam|employees|organisation|roles|profile|publicForm|notifications|audit|files|table|results|customers|imports";
const RAW_KEY = new RegExp(`\\b(?![\\w.]+\\.(?:com|net|org|io)\\b)(${CATEGORIES})\\.[a-z][a-zA-Z_]+(\\.[a-zA-Z_]+)*\\b`);

async function visit(page: Page, lang: Lang, path: string, quiet: string[]): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await expect(page.locator("html"), path).toHaveAttribute("lang", lang);
  await expect(page.locator("html"), path).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
  // loaded, not stuck
  await expect(page.getByText(lang === "ar" ? "جارٍ التحميل..." : "Loading...", { exact: true }), path).toHaveCount(0);
  expect(await page.locator("body").innerText(), path).not.toMatch(RAW_KEY);
  await expectNoSidewaysScroll(page, `${path} on a desktop (${lang})`);
  for (const width of [375, 320]) {
    await page.setViewportSize({ width, height: 740 });
    await page.waitForTimeout(150);
    await expectNoSidewaysScroll(page, `${path} at ${width}px (${lang})`);
  }
  expect(quiet.splice(0), path).toEqual([]);
}

type Entry = [name: string, path: () => string];

const ADMIN_PAGES: Entry[] = [
  ["home", () => "/"],
  ["forms", () => "/form"],
  ["new form", () => "/form/create"],
  ["form", () => `/form/${form.id}`],
  ["exam form", () => `/form/${exam.id}`],
  ["results", () => `/form/${form.id}/results`],
  ["submissions", () => `/form/${form.id}/submissions`],
  ["response", () => `/submissions/${response}`],
  ["exam response", () => `/submissions/${mine}`],
  ["customers", () => "/customers"],
  ["customer", () => `/customers/${customer}`],
  ["employees", () => "/employees"],
  ["organisation", () => "/organisation"],
  ["roles", () => "/roles"],
  ["audit", () => "/audit"],
  ["notifications", () => "/notifications"],
  ["profile", () => "/profile"],
];
const AGENT_PAGES: Entry[] = [
  ["my forms", () => "/dashboard"],
  ["my responses", () => "/submissions/mine"],
  ["my exam's response", () => `/submissions/${mine}`],
  ["answering", () => `/exam/${exam.id}`],
];
const VISITOR_PAGES: Entry[] = [
  ["sign-in", () => "/login"],
  ["public form", () => `/public/form/${form.token}`],
  ["unknown link", () => "/public/form/no-such-form"],
  ["unknown page", () => "/no-such-page"],
];

for (const lang of ["en", "ar"] as const) {
  test.describe(`organisation admin, in ${lang}`, () => {
    test.use({ storageState: ADMIN });
    for (const [name, path] of ADMIN_PAGES) {
      test(`${name} page`, async ({ page }) => {
        await speak(page, lang);
        await visit(page, lang, path(), complaints(page));
      });
    }

    test("every panel of the form's page, opened", async ({ page }) => {
      const b = BUILDER[lang];
      await speak(page, lang);
      const quiet = complaints(page);
      await page.goto(`/form/${form.id}`);
      for (const title of [b.appearance, b.behaviour.title, b.scoringEditor.title, b.prefill.title, b.customers.title]) {
        await page.getByRole("button", { name: new RegExp(`^${title}`) }).first().click();
      }
      await page.waitForLoadState("networkidle");
      expect(await page.locator("body").innerText()).not.toMatch(RAW_KEY);
      for (const width of [1280, 375, 320]) {
        await page.setViewportSize({ width, height: 740 });
        await page.waitForTimeout(150);
        await expectNoSidewaysScroll(page, `the opened panels at ${width}px (${lang})`);
      }
      expect(quiet).toEqual([]);
    });
  });

  test.describe(`employee, in ${lang}`, () => {
    test.use({ storageState: AGENT });
    for (const [name, path] of AGENT_PAGES) {
      test(`${name} page`, async ({ page }) => {
        await speak(page, lang);
        page.on("dialog", (d) => void d.accept());
        await visit(page, lang, path(), complaints(page));
      });
    }
  });

  test.describe(`visitor, in ${lang}`, () => {
    test.use({ storageState: { cookies: [], origins: [] } });
    for (const [name, path] of VISITOR_PAGES) {
      test(`${name} page`, async ({ page }) => {
        await speak(page, lang);
        await visit(page, lang, path(), complaints(page));
      });
    }
  });
}
