import { expect, test, type Page, type Request } from "@playwright/test";

import { API_URL } from "./users";

// E2.8, T2.8.1: the respondent page in Arabic and on phones. The public API
// is answered here, so nothing is written to the database; what the API does
// with these forms is checked by e2e/arabic-grading-curl.sh.

test.use({ storageState: { cookies: [], origins: [] } });

const field = (id: number, type: string, question: string, more: object = {}) => ({
  id, key: `k${id}`, type, question, options: null, order: id, help_text: null, is_required: false, section_id: null,
  visible_if: null, config: null, ...more,
});

const ARABIC_FIELDS = [
  field(1, "single_choice", "كيف كانت زيارتك؟", { options: ["ممتازة", "سيئة"], is_required: true }),
  field(2, "text", "ما الذي أعجبك؟", { help_text: "سطر أو سطران" }),
  field(3, "phone_number", "رقم الهاتف"),
  field(4, "email", "البريد"),
  field(5, "scale", "قيّم الموظف", { options: ["سيئ", "ممتاز"], config: { min: 1, max: 10 } }),
  field(6, "nps", "هل توصي بنا؟"),
  field(7, "rating", "النجوم", { config: { levels: 10 } }),
  field(8, "likert", "رأيك", {
    config: { rows: ["الموظفون متعاونون", "انتظرت طويلا"], columns: ["لا أوافق بشدة", "لا أوافق", "محايد", "أوافق", "أوافق بشدة"] },
  }),
  field(9, "multi_choice", "ما المهم؟", { options: ["السعر", "السرعة"] }),
  field(10, "dropdown", "المدينة", { options: ["القاهرة", "الرياض"] }),
  field(11, "slider", "كم؟", { config: { min: 0, max: 100, step: 1 } }),
  field(12, "date", "متى؟"),
  field(13, "currency", "كم دفعت؟", { config: { currency: "EGP" } }),
];

const form = (more: object = {}) => ({
  id: 1, name: "استبيان رضا العملاء", description: "دقيقتان من وقتك", type: "questionnaire", fields: ARABIC_FIELDS,
  sections: null, theme: null, media: {}, availability: "open", anonymous: false, allow_resume: false, show_progress: true,
  language: "auto", captcha: null, attempt: null, prefill_answers: {}, hidden: {}, subject: null, subject_missing: false,
  invite: null, ...more,
});

interface Served {
  loads: Request[];
  submits: Request[];
}

async function serve(page: Page, body: object, submitted: object = { submission_id: 5 }): Promise<Served> {
  const seen: Served = { loads: [], submits: [] };
  const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
  await page.route(`${API_URL}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (path === "/public/forms/demo") {
      seen.loads.push(request);
      return route.fulfill({ json: body, headers });
    }
    if (path === "/public/forms/demo/submit") {
      seen.submits.push(request);
      return route.fulfill({ status: 201, json: submitted, headers });
    }
    // not signed in
    return route.fulfill({ status: 401, json: { error: "auth.required", message: "Sign in" }, headers });
  });
  return seen;
}

const html = (page: Page) => page.locator("html");
const card = (page: Page, text: string) => page.locator("div.rounded-lg", { has: page.locator("p", { hasText: text }) }).last();
const directionOf = (page: Page, text: string) => card(page, text).evaluate((el) => getComputedStyle(el).direction);
const open = async (page: Page) => {
  await page.goto("/public/form/demo");
  await expect(page.getByRole("heading", { name: /استبيان|survey/i })).toBeVisible();
};

test.describe("a form set to Arabic, in an English browser", () => {
  test("is in Arabic and right to left, its answers too, and the choice isn't kept", async ({ page, context }) => {
    const seen = await serve(page, form({ language: "ar" }));
    await open(page);
    await expect(html(page)).toHaveAttribute("dir", "rtl");
    await expect(html(page)).toHaveAttribute("lang", "ar");
    await expect(page.getByRole("button", { name: "إرسال", exact: true })).toBeVisible();
    await expect(page.getByLabel("البريد الإلكتروني")).toBeVisible();

    // the choice sits to the right of its words
    const option = page.locator("label", { hasText: "ممتازة" });
    const radio = await option.locator("input").boundingBox();
    const whole = await option.boundingBox();
    expect(radio!.x + radio!.width).toBeGreaterThan(whole!.x + whole!.width - 4);

    await page.getByLabel("البريد الإلكتروني").first().fill("a@b.io");
    await page.getByLabel("الاسم الأول").fill("سارة");
    await page.getByLabel(/اسم العائلة|الاسم الأخير/).fill("علي");
    await page.getByRole("radio", { name: "ممتازة" }).check();
    await page.getByRole("button", { name: "إرسال", exact: true }).click();
    await expect.poll(() => seen.submits.length).toBe(1);
    // the API's own messages come back in the form's language
    expect(seen.submits[0].headers()["accept-language"]).toBe("ar");
    expect((await context.cookies()).find((c) => c.name === "NEXT_LOCALE")).toBeUndefined();
  });

  test("the respondent can still read the buttons in English, without losing what they typed", async ({ page, context }) => {
    const seen = await serve(page, form({ language: "ar" }));
    await open(page);
    await page.getByLabel("الاسم الأول").fill("Sara");
    await card(page, "ما الذي أعجبك؟").getByRole("textbox").fill("السرعة");

    await page.getByRole("combobox", { name: "اللغة" }).selectOption("en");
    await expect(page.getByRole("button", { name: "Submit" })).toBeVisible();
    await expect(html(page)).toHaveAttribute("dir", "ltr");
    await expect(page.getByLabel("First name")).toHaveValue("Sara");
    await expect(card(page, "ما الذي أعجبك؟").getByRole("textbox")).toHaveValue("السرعة");
    // the author's Arabic still runs right to left
    expect(await directionOf(page, "كيف كانت زيارتك؟")).toBe("rtl");
    expect(seen.loads).toHaveLength(1); // not loaded again

    await page.getByRole("combobox", { name: "Language" }).selectOption("ar");
    await expect(html(page)).toHaveAttribute("dir", "rtl");
    expect((await context.cookies()).find((c) => c.name === "NEXT_LOCALE")).toBeUndefined();
  });

  test("a closed form says so in Arabic", async ({ page }) => {
    await serve(page, form({ language: "ar", availability: "closed", closes_at: "2026-01-05T10:00:00Z", fields: [] }));
    await page.goto("/public/form/demo");
    await expect(page.getByRole("heading", { name: "استبيان رضا العملاء" })).toBeVisible();
    await expect(html(page)).toHaveAttribute("dir", "rtl");
    // dates keep 0-9, like the app's other numbers
    await expect(page.locator("p", { hasText: "2026" })).toBeVisible();
    await expect(page.getByRole("link", { name: "زيارة صفحتنا الرئيسية" })).toBeVisible();
  });

  test("so does its thank-you page", async ({ page }) => {
    await serve(page, form({ language: "ar", anonymous: true, fields: [ARABIC_FIELDS[1]] }), {
      submission_id: 5, ending: { id: 1, title: "شكرا لك!", message: "رأيك يهمنا", redirect_url: null },
    });
    await open(page);
    await page.getByRole("button", { name: "إرسال", exact: true }).click();
    const title = page.getByRole("heading", { name: "شكرا لك!" });
    await expect(title).toBeVisible();
    expect(await title.evaluate((el) => getComputedStyle(el).direction)).toBe("rtl");
    // the rest of the app keeps the visitor's own language
    await page.getByRole("link", { name: "زيارة صفحتنا الرئيسية" }).click();
    await page.waitForURL(/:3000\/$/);
    await expect(html(page)).toHaveAttribute("dir", "ltr");
    await expect(html(page)).toHaveAttribute("lang", "en");
    await expect(page.getByRole("link", { name: "Login" })).toBeVisible();
  });
});

test.describe("a form set to English, in an Arabic browser", () => {
  test.use({ locale: "ar-EG" });

  test("is in English and left to right", async ({ page }) => {
    await serve(page, form({ language: "en", name: "Survey", fields: [field(1, "text", "What did you like?")] }));
    await open(page);
    await expect(html(page)).toHaveAttribute("dir", "ltr");
    await expect(page.getByRole("button", { name: "Submit" })).toBeVisible();
  });
});

test.describe("a form that follows the respondent", () => {
  const mixed = form({
    name: "Survey",
    fields: [
      field(1, "single_choice", "كيف كانت زيارتك؟", { options: ["ممتازة", "سيئة"] }),
      field(2, "single_choice", "How was it?", { options: ["Good", "Bad"] }),
      field(3, "text", "Anything else?"),
    ],
  });

  test("keeps the page's language, and each question its own direction", async ({ page }) => {
    await serve(page, mixed);
    await open(page);
    await expect(html(page)).toHaveAttribute("dir", "ltr");
    await expect(page.getByRole("button", { name: "Submit" })).toBeVisible();
    expect(await directionOf(page, "كيف كانت زيارتك؟")).toBe("rtl");
    expect(await directionOf(page, "How was it?")).toBe("ltr");

    // a typed answer runs its own way, an empty box the question's
    const box = card(page, "Anything else?").getByRole("textbox");
    const dir = () => box.evaluate((el) => getComputedStyle(el).direction);
    expect(await dir()).toBe("ltr");
    await box.fill("كل شيء ممتاز");
    expect(await dir()).toBe("rtl");
    await box.fill("");
    expect(await dir()).toBe("ltr");
  });

  test("choosing Arabic doesn't load the form again or undo an answer", async ({ page, context }) => {
    const seen = await serve(page, mixed);
    await open(page);
    await page.getByRole("radio", { name: "Good" }).check();
    await page.getByRole("combobox", { name: "Language" }).selectOption("ar");
    await expect(page.getByRole("button", { name: "إرسال", exact: true })).toBeVisible();
    await expect(html(page)).toHaveAttribute("dir", "rtl");
    await expect(page.getByRole("radio", { name: "Good" })).toBeChecked();
    expect(await directionOf(page, "How was it?")).toBe("ltr");
    expect(seen.loads).toHaveLength(1);
    // their own choice is theirs to keep
    expect((await context.cookies()).find((c) => c.name === "NEXT_LOCALE")?.value).toBe("ar");
  });
});

test("phone numbers typed in Arabic digits are sent in 0-9, and read left to right", async ({ page }) => {
  const seen = await serve(page, form({ language: "ar" }));
  await open(page);
  const answer = card(page, "رقم الهاتف").getByRole("textbox");
  await answer.pressSequentially("+٢٠ ١٠٠ ١٢٣ ٤٥٦٧");
  await expect(answer).toHaveValue("+20 100 123 4567");
  expect(await answer.evaluate((el) => getComputedStyle(el).direction)).toBe("ltr");
  await page.getByLabel("البريد الإلكتروني").first().fill("a@b.io");
  await page.getByLabel("الاسم الأول").fill("سارة");
  await page.getByLabel(/اسم العائلة|الاسم الأخير/).fill("علي");
  await page.locator('section input[type="tel"]').fill("٠١٠٠١٢٣٤٥٦٧");
  await page.getByRole("radio", { name: "ممتازة" }).check();
  await page.getByRole("button", { name: "إرسال", exact: true }).click();
  await expect.poll(() => seen.submits.length).toBe(1);
  const sent = seen.submits[0].postDataJSON();
  expect(sent.answers["3"]).toBe("+20 100 123 4567");
  expect(sent.customer.phone).toBe("01001234567");
});

// the sizes of an iPhone SE, an iPhone 15 and a common Android phone
for (const [name, viewport] of [
  ["iPhone SE", { width: 375, height: 667 }],
  ["iPhone 15", { width: 393, height: 852 }],
  ["small Android", { width: 360, height: 740 }],
] as const) {
  for (const language of ["ar", "en"] as const) {
    test.describe(`on a phone (${name}, ${language})`, () => {
      test.use({ viewport, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

      test("nothing runs off the page, boxes don't zoom, and targets fit a finger", async ({ page }, info) => {
        await serve(page, form({ language, allow_resume: true }));
        await open(page);
        await expect(html(page)).toHaveAttribute("dir", language === "ar" ? "rtl" : "ltr");

        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow).toBeLessThanOrEqual(0);

        // iPhones zoom in on inputs under 16px
        const small = await page
          .locator("div.max-w-3xl")
          .evaluate((root) =>
            [...root.querySelectorAll<HTMLElement>("input:not([type=radio]):not([type=checkbox]):not([type=range]), textarea, select")]
              .filter((el) => el.offsetParent && parseFloat(getComputedStyle(el).fontSize) < 16)
              .map((el) => el.outerHTML.slice(0, 120))
          );
        expect(small).toEqual([]);

        // the form has the whole screen: no app sidebar, no way off it halfway
        expect((await page.locator("div.max-w-3xl").boundingBox())!.width).toBe(viewport.width);
        await expect(page.getByRole("link")).toHaveCount(0);

        // what is tapped: the label around a choice, or the box itself
        const tight = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>("form label, form select, form input[type=tel], form input[type=date], section input, button")]
            .filter((el) => el.offsetParent)
            .map((el) => ({ el: el.outerHTML.slice(0, 120), h: Math.round(el.getBoundingClientRect().height) }))
            .filter(({ h }) => h < 40)
        );
        expect(tight).toEqual([]);

        // the wide grid scrolls in its own card
        const grid = card(page, "رأيك").locator("div.overflow-x-auto");
        expect(await grid.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);

        await info.attach("page", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
      });
    });
  }
}
