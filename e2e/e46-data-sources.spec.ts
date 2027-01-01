import { test } from "@playwright/test";

import arVisualisation from "../messages/ar/visualisation.json";
import enVisualisation from "../messages/en/visualisation.json";
import { expectNoSidewaysScroll } from "./forms-e29";
import { expect, TEXT, widget, World } from "./workflows-e37";

// E4.6 in the browser: a file becomes a dataset, a chart is made of it, and a
// column that goes is named on the dataset and on the dashboard. The API's
// answers and who may see what are in e2e/data-sources-curl.sh. All in
// throwaway organisations (the isolation fixture, tag e46).

test.describe.configure({ mode: "default" });
test.setTimeout(2 * 60_000);

const V = enVisualisation;
const D = V.datasets;
const COMMON = TEXT.en.common;
const csv = (header: string) => ({
  name: "sales.csv", mimeType: "text/csv", buffer: Buffer.from(`${header};Total\nCairo;1\nCairo;3\nMuscat;10\n`),
});

let world: World;
test.beforeAll(async ({ browser }) => {
  world = await World.open(browser, "e46");
});
test.afterAll(async () => {
  await world?.remove();
});

test("a file becomes a dataset, then a chart, and a lost column is named", async () => {
  const page = await world.page(world.admin, "/visualisation/datasets");
  await expect(page.getByText(D.empty)).toBeVisible();
  await page.getByRole("button", { name: D.new }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(D.name, { exact: true }).fill("Shop sales");
  await dialog.locator("input[type=file]").setInputFiles(csv("City"));
  await dialog.getByRole("button", { name: COMMON.save, exact: true }).click();
  const row = page.getByRole("row").filter({ hasText: "Shop sales" });
  await expect(row).toContainText("City, Total");
  await expect(row.getByRole("cell", { name: "3", exact: true })).toBeVisible();

  const made = await world.admin.api.post("/dashboards", { data: { name: "Outside" } });
  const { id } = await made.json();
  await page.goto(`/visualisation/${id}`);
  await page.getByRole("button", { name: COMMON.edit, exact: true }).click();
  await page.getByRole("button", { name: V.dashboard.addChart }).click();
  const editor = page.getByRole("dialog");
  await editor.locator("select").first().selectOption({ label: "Shop sales" });
  await editor.locator("label").filter({ hasText: V.editor.chartTitle }).locator("input").fill("By city");
  await editor.locator("label").filter({ hasText: V.editor.groupBy }).locator("select").selectOption({ label: "City" });
  await editor.getByRole("button", { name: V.editor.add, exact: true }).click();
  await expect(widget(page, "By city").getByRole("img", { name: new RegExp(`^${V.chart.types.bar}: By city`) })).toBeVisible();
  await page.getByRole("button", { name: COMMON.save, exact: true }).click();
  await expect(page.getByText(V.dashboard.saved)).toBeVisible();

  await page.goto("/visualisation/datasets");
  await page.getByRole("button", { name: D.source.replace("{name}", "Shop sales") }).click();
  await page.getByRole("dialog").locator("input[type=file]").setInputFiles(csv("Town"));
  await page.getByRole("dialog").getByRole("button", { name: COMMON.save, exact: true }).click();
  const lost = "By city: Shop sales no longer has City";
  await expect(page.getByText(`Outside: ${lost}`)).toBeVisible();
  await page.goto(`/visualisation/${id}`);
  await expect(page.getByRole("alert").filter({ hasText: lost })).toBeVisible();
});

test("the screen in Arabic, on a phone", async () => {
  const page = await world.page(world.admin, "/visualisation/datasets");
  await page.context().addCookies([{ name: "NEXT_LOCALE", value: "ar", url: "http://localhost:3000" }]);
  await page.setViewportSize({ width: 375, height: 740 });
  await page.reload();
  await expect(page.getByRole("heading", { name: arVisualisation.datasets.title, level: 1 })).toBeVisible();
  await expectNoSidewaysScroll(page, "datasets in Arabic");
});
