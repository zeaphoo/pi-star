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
    await page.locator(".dataset-viewer .dataset-rdg:visible").waitFor();
    await page.locator(".dataset-rdg:visible").getByText("Ada", { exact: true }).waitFor();
    const search = page.locator(".dataset-search:visible");
    await search.fill("Bob");
    await page.locator(".dataset-rdg:visible").getByText("Bob", { exact: true }).waitFor();
    await page.waitForFunction(() => !document.querySelector(".dataset-rdg")?.textContent?.includes("Ada"));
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
    await page.locator(".dataset-viewer .dataset-rdg:visible").waitFor();
    await page.locator(".dataset-rdg:visible").getByText("Ada", { exact: true }).waitFor();

    // JSON5: structure tree, then an array node opens its table view.
    await page.getByRole("tab", { name: "Code", exact: true }).click();
    const configRow = page.locator("[data-file-path]").filter({ hasText: "config.json5" }).first();
    await configRow.waitFor();
    await configRow.click();
    await page.locator(".dataset-tree:visible").waitFor();
    // JSON Hero-style inspector shows the selected node beside the tree.
    await page.locator(".dataset-detail:visible").waitFor();
    // Column view opens the selected container's children in the next column.
    await page.getByRole("tab", { name: "Columns", exact: true }).click();
    await page.locator(".dataset-columns:visible").waitFor();
    const itemsColumnRow = page.locator(".dataset-column-row").filter({ hasText: "items" }).first();
    await itemsColumnRow.click();
    await page.locator(".dataset-column").nth(1).waitFor();
    // Back in the tree, the array node's table action opens its rows.
    await page.getByRole("tab", { name: "Structure", exact: true }).click();
    await page.locator(".dataset-tree:visible").waitFor();
    const itemsRow = page.locator(".dataset-tree-row").filter({ hasText: "items" }).first();
    await itemsRow.hover();
    await itemsRow.locator(".dataset-tree-table").click();
    await page.locator(".dataset-rdg:visible").getByText("one", { exact: true }).waitFor();
    await page.screenshot({ path: join(artifacts, "dataset-json5.png"), animations: "disabled" });
    // Source view shows the raw file with line numbers.
    await page.getByRole("tab", { name: "Source", exact: true }).click();
    await page.locator(".dataset-source:visible").waitFor();
    await page.locator(".dataset-source:visible").getByText("items", { exact: false }).first().waitFor();

    // JSONL: malformed lines are marked while valid rows stay readable.
    const eventsRow = page.locator("[data-file-path]").filter({ hasText: "events.jsonl" }).first();
    await eventsRow.waitFor();
    await eventsRow.click();
    await page.locator(".dataset-errors:visible").waitFor();
    assert.match(await page.locator(".dataset-errors:visible").textContent(), /Line 2/);
    await page.locator(".dataset-rdg:visible").getByText("a", { exact: true }).waitFor();
    console.log("PASS: data files open in the file viewer and the preview workspace");
  } finally {
    await context.close();
  }
}
