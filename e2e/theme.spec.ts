import { expect, test, type Page } from "@playwright/test";

import { USERS } from "./users";

// The app's light/dark switch wins over the computer's setting: with the
// computer in dark mode and the app set to light, dialogs are light (and the
// other way round). `dark:` classes used to follow the computer instead.

test.use({ storageState: USERS.orgAdmin.storage });

async function openEditRole(page: Page, appTheme: "light" | "dark") {
  // next-themes keeps the choice in localStorage under "theme"
  await page.addInitScript((theme) => localStorage.setItem("theme", theme), appTheme);
  await page.goto("/roles");
  await page.locator("tbody tr").first().getByTitle("Edit").click();
  const dialog = page.locator("div.fixed").filter({ has: page.getByRole("heading", { name: "Edit Role" }) });
  await expect(dialog.getByText("Loading...")).toHaveCount(0);
  return dialog.locator("div.rounded-xl").first();
}

async function brightness(el: ReturnType<Page["locator"]>) {
  const rgb = await el.evaluate((node) => getComputedStyle(node).backgroundColor);
  const [r, g, b] = rgb.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number);
  return (r + g + b) / 3;
}

test.describe("computer in dark mode", () => {
  test.use({ colorScheme: "dark" });

  test("the app set to light shows a light Edit Role dialog", async ({ page }) => {
    const panel = await openEditRole(page, "light");
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    expect(await brightness(panel)).toBeGreaterThan(200);
  });
});

test.describe("computer in light mode", () => {
  test.use({ colorScheme: "light" });

  test("the app set to dark shows a dark Edit Role dialog", async ({ page }) => {
    const panel = await openEditRole(page, "dark");
    await expect(page.locator("html")).toHaveClass(/dark/);
    expect(await brightness(panel)).toBeLessThan(80);
  });
});
