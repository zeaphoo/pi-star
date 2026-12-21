import assert from "node:assert/strict";
import { join } from "node:path";

export async function checkDatasetPreview({ browser, base, sessionId, artifacts }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  try {
    await page.goto(`${base}/?session=${sessionId}`, { waitUntil: "domcontentloaded" });
    await page.locator("[data-entry-id='answer']").first().waitFor();

    // File browser: CSV opens as the shared data viewer by default.
    await page.getByRole("tab", { name: "Code", exact: true }).click();
    const ordersRow = page.locator("[data-file-path]").filter({ hasText: "orders.csv" }).first();
    await ordersRow.waitFor();
    await ordersRow.click();
    await page.locator(".dataset-viewer .dataset-grid:visible").waitFor();
    await page.locator(".dataset-grid:visible tbody").getByText("Ada", { exact: true }).waitFor();
    const search = page.locator(".dataset-search:visible");
    await search.fill("Bob");
    await page.locator(".dataset-grid:visible tbody").getByText("Bob", { exact: true }).waitFor();
    await page.waitForFunction(() => !document.querySelector(".dataset-grid tbody")?.textContent?.includes("Ada"));
    await search.fill("");
    await page.screenshot({ path: join(artifacts, "dataset-csv.png"), animations: "disabled" });

    // Preview workspace: the dataset tab shares the same viewer.
    await page.getByRole("tab", { name: "Preview", exact: true }).click();
    const dataCard = page.locator(".preview-empty-card").filter({ hasText: "Data file" });
    await dataCard.click();
    await page.locator(".dataset-picker").waitFor();
    const pick = page.locator(".sqlite-file").filter({ hasText: "orders.csv" }).first();
    await pick.waitFor();
    await pick.click();
    await page.locator(".dataset-viewer .dataset-grid:visible").waitFor();
    await page.locator(".dataset-grid:visible tbody").getByText("Ada", { exact: true }).waitFor();

    // JSON5: structure tree, then an array node opens its table view.
    await page.getByRole("tab", { name: "Code", exact: true }).click();
    const configRow = page.locator("[data-file-path]").filter({ hasText: "config.json5" }).first();
    await configRow.waitFor();
    await configRow.click();
    await page.locator(".dataset-tree:visible").waitFor();
    const tableButton = page.locator(".dataset-tree-table:visible").first();
    await tableButton.waitFor();
    await tableButton.click();
    await page.locator(".dataset-grid:visible tbody").getByText("one", { exact: true }).waitFor();
    await page.screenshot({ path: join(artifacts, "dataset-json5.png"), animations: "disabled" });

    // JSONL: malformed lines are marked while valid rows stay readable.
    const eventsRow = page.locator("[data-file-path]").filter({ hasText: "events.jsonl" }).first();
    await eventsRow.waitFor();
    await eventsRow.click();
    await page.locator(".dataset-errors:visible").waitFor();
    assert.match(await page.locator(".dataset-errors:visible").textContent(), /Line 2/);
    await page.locator(".dataset-grid:visible tbody").getByText("a", { exact: true }).waitFor();
    console.log("PASS: data files open in the file viewer and the preview workspace");
  } finally {
    await context.close();
  }
}
