import { expect, test } from "@playwright/test";

import { USERS } from "./users";

// Arabic and right-to-left (E1.10): the language switch, the page turning
// around, the choice surviving a reload, the browser's language on a first
// visit, and the API answering in the page's language.

test("the login page switches to Arabic and right-to-left, and stays so", async ({ page }) => {
  await page.goto("/login");
  await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
  await expect(page.getByText("Welcome to Customer Experience")).toBeVisible();

  await page.getByRole("combobox", { name: "Language" }).first().selectOption("ar");
  await expect(page.locator("html")).toHaveAttribute("lang", "ar");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByText("مرحبًا بك في تجربة العملاء")).toBeVisible();
  await expect(page.getByLabel("البريد الإلكتروني")).toBeVisible();
  await expect(page.getByRole("button", { name: "تسجيل الدخول" })).toBeVisible();

  // a cookie keeps it: the server renders the next page in Arabic
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByText("مرحبًا بك في تجربة العملاء")).toBeVisible();

  await page.getByRole("combobox", { name: "اللغة" }).first().selectOption("en");
  await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
  await expect(page.getByText("Welcome to Customer Experience")).toBeVisible();
});

test.describe("a first visit from an Arabic browser", () => {
  test.use({ locale: "ar-EG" });

  test("is shown in Arabic without choosing", async ({ page }) => {
    await page.goto("/login");
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(page.getByText("مرحبًا بك في تجربة العملاء")).toBeVisible();
  });
});

test("validation messages are translated", async ({ page, context }) => {
  await context.addCookies([{ name: "NEXT_LOCALE", value: "ar", url: "http://localhost:3000" }]);
  await page.goto("/login");
  await page.getByRole("button", { name: "تسجيل الدخول" }).click();
  await expect(page.getByText("البريد الإلكتروني مطلوب.")).toBeVisible();
  await expect(page.getByText("كلمة المرور مطلوبة.")).toBeVisible();
});

test.describe("signed in", () => {
  test.use({ storageState: USERS.orgAdmin.storage });

  test("the app is in Arabic: menu, pages and the API's own errors", async ({ page, context }) => {
    await context.addCookies([{ name: "NEXT_LOCALE", value: "ar", url: "http://localhost:3000" }]);
    await page.goto("/dashboard");
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(page.getByRole("link", { name: "النماذج المسندة" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "نماذجي" })).toBeVisible();

    // every API call says which language it wants...
    const call = page.waitForRequest((r) => r.url().includes("/forms/999999"));
    await page.goto("/form/999999");
    expect((await call).headers()["accept-language"]).toBe("ar");
    // ...and the API's error comes back in it
    await expect(page.getByText("النموذج غير موجود").first()).toBeVisible();
  });

  test("tables, dates and the audit log are translated", async ({ page, context }) => {
    await context.addCookies([{ name: "NEXT_LOCALE", value: "ar", url: "http://localhost:3000" }]);
    await page.goto("/employees");
    await expect(page.getByRole("heading", { name: "الموظفون" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "البريد الإلكتروني" })).toBeVisible();
    await page.goto("/audit");
    await expect(page.getByRole("heading", { name: "سجل التدقيق" })).toBeVisible();
    await expect(page.getByRole("cell", { name: /تسجيل دخول/ }).first()).toBeVisible();
  });

  test("switching the language while signed in saves it on the account", async ({ page }) => {
    await page.goto("/dashboard");
    // the account is shared with other tests: answer the save here instead
    // of changing it (the API side is covered by e2e/sso-i18n-curl.sh)
    let saved: unknown = null;
    await page.route("**/auth/me/preferences", async (route) => {
      saved = route.request().postDataJSON();
      await route.fulfill({ json: { locale: "ar" } });
    });
    await page.getByRole("combobox", { name: "Language" }).selectOption("ar");
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect.poll(() => saved).toEqual({ locale: "ar" });
    await expect(page.getByRole("heading", { name: "نماذجي" })).toBeVisible();
  });
});

test.describe("the public form", () => {
  test("answers in the respondent's language", async ({ page, context }) => {
    await context.addCookies([{ name: "NEXT_LOCALE", value: "ar", url: "http://localhost:3000" }]);
    await page.goto("/public/form/not-a-real-token");
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(page.getByRole("heading", { name: "هذا النموذج غير متاح" })).toBeVisible();
  });
});
