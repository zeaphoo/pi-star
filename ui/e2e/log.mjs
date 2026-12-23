import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function writeFixture(project) {
  mkdirSync(join(project, "logs", "nested"), { recursive: true });
  mkdirSync(join(project, "src"), { recursive: true });
  mkdirSync(join(project, "dist"), { recursive: true });
  mkdirSync(join(project, "node_modules", "pkg"), { recursive: true });
  writeFileSync(join(project, "src", "app.ts"), "export const demo = true;\n");
  writeFileSync(join(project, "logs", "nested", "deep.log"), "INFO deep log\n");
  writeFileSync(join(project, "dist", "ignored.log"), "INFO ignored build\n");
  writeFileSync(join(project, "node_modules", "pkg", "debug.log"), "INFO ignored dependency\n");
  writeFileSync(join(project, "package.json"), JSON.stringify({
    scripts: { "log-task": "printf 'task-one\\n'; sleep 2; printf 'task-two\\n'" },
  }, null, 2));
  const lines = [
    "2026-01-01T10:00:00Z INFO server started",
    "2026-01-01T10:00:01Z WARN cache slow",
    "2026-01-01T10:00:02Z ERROR database failed",
    "check http://localhost:5173/demo and src/app.ts:1 for details",
    "plain summary line",
    ...Array.from({ length: 80 }, (_, index) => `INFO filler line ${index}`),
  ];
  writeFileSync(join(project, "logs", "app.log"), `${lines.join("\n")}\n`);
  // Binary detection is a server read check; discovery may list it, opening must fail.
  writeFileSync(join(project, "binary.log"), Buffer.from([0, 1, 2, 3, 4]));
}

export async function checkLogPreview({ browser, base, sessionId, project, artifacts }) {
  writeFixture(project);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  let filePolls = 0;
  page.on("request", (request) => {
    if (request.url().includes("/api/logs/file")) filePolls += 1;
  });
  try {
    const start = await fetch(`${base}/api/tasks/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: project, task: "log-task", background: true }),
    });
    const started = await start.json().catch(() => null);
    assert.ok(start.ok, `starting the log task failed: ${JSON.stringify(started)}`);
    await page.goto(`${base}/?session=${sessionId}`, { waitUntil: "domcontentloaded" });
    await page.locator("[data-entry-id='answer']").first().waitFor();
    await page.getByRole("tab", { name: "Preview", exact: true }).click();

    // Empty state opens a blank log tab with the source picker.
    const logCard = page.locator(".preview-empty-card").filter({ hasText: "Log viewer" });
    if (await logCard.count()) {
      await logCard.click();
    } else {
      await page.getByRole("button", { name: "New preview tab", exact: true }).click();
      await page.getByRole("menuitem", { name: "Log viewer", exact: true }).click();
    }
    await page.locator(".log-picker").waitFor();
    const filesText = await page.locator(".log-picker").innerText();
    assert.ok(filesText.includes("logs/app.log"), filesText);
    assert.ok(!filesText.includes("dist/ignored.log"), "build output must not be listed");
    assert.ok(!filesText.includes("node_modules/pkg/debug.log"), "dependency logs must not be listed");
    assert.ok(filesText.includes("log-task"), filesText);
    const appFileButton = page.locator(".log-source-file").filter({ hasText: "logs/app.log" }).first();
    await appFileButton.click();
    await page.locator(".log-view").waitFor();
    await page.locator(".log-line").filter({ hasText: "ERROR database failed" }).waitFor();
    const beforeRead = readFileSync(join(project, "logs", "app.log"), "utf8");

    // Search and level filters combine; matches are highlighted.
    await page.locator(".log-search").fill("database");
    await page.locator(".log-match").filter({ hasText: "database" }).first().waitFor();
    assert.equal(await page.locator(".log-line").count(), 1);
    await page.getByRole("button", { name: "Clear search", exact: true }).click();
    await page.locator(".log-level-select").selectOption("error");
    await page.waitForFunction(() => document.querySelectorAll(".log-line").length === 1);
    await page.locator(".log-level-select").selectOption("all");
    await page.locator(".log-scope").filter({ hasText: "max 2000 retained" }).waitFor();

    // A path:line link opens the Code view on that file; returning keeps the log.
    await page.getByRole("button", { name: "Open src/app.ts at line 1", exact: true }).click();
    await page.locator(".code-workspace").waitFor({ state: "visible" });
    await page.getByRole("tab", { name: "Preview", exact: true }).click();
    await page.locator(".log-view").waitFor({ state: "visible" });

    // Follow appends new lines automatically.
    appendFileSync(join(project, "logs", "app.log"), "INFO appended after open\n");
    await page.locator(".log-line").filter({ hasText: "INFO appended after open" }).waitFor({ timeout: 15_000 });

    // Scrolling up pauses polling and shows the resume action.
    await page.locator(".log-body").evaluate((element) => {
      element.scrollTop = 0;
      element.dispatchEvent(new Event("scroll"));
    });
    await page.locator(".log-banner").filter({ hasText: "Paused while reading earlier lines." }).waitFor();
    await page.getByRole("button", { name: "Resume following", exact: true }).click();
    await page.waitForFunction(() => {
      const body = document.querySelector(".log-body");
      return body && body.scrollHeight - body.scrollTop - body.clientHeight <= 30;
    });

    // Clearing the frontend view keeps the cursor and follows the next line.
    await page.getByRole("button", { name: "Clear view", exact: true }).click();
    await page.locator(".log-empty").filter({ hasText: "No log lines yet." }).waitFor();
    appendFileSync(join(project, "logs", "app.log"), "INFO after clear\n");
    await page.locator(".log-line").filter({ hasText: "INFO after clear" }).waitFor({ timeout: 15_000 });

    // Browsing/filtering/clearing never changed the file; only our appends did.
    const afterRead = readFileSync(join(project, "logs", "app.log"), "utf8");
    assert.equal(afterRead, `${beforeRead}INFO appended after open\nINFO after clear\n`);

    // Hiding the preview stops log polling.
    const pollsAtHide = filePolls;
    await page.getByRole("tab", { name: "Chat", exact: true }).click();
    await page.waitForTimeout(3_000);
    assert.ok(filePolls <= pollsAtHide + 1, `log polling continued while hidden (${pollsAtHide} -> ${filePolls})`);
    await page.getByRole("tab", { name: "Preview", exact: true }).click();
    await page.locator(".log-view").waitFor({ state: "visible" });

    // Log content is never written to localStorage.
    const cached = await page.evaluate(() => localStorage.getItem("pi-star:preview-workspaces:v1") ?? "");
    assert.ok(!cached.includes("database failed"), "log lines leaked into localStorage");
    assert.ok(!cached.includes("appended after open"), "log lines leaked into localStorage");

    // Task output source via the task run list; following shows both lines and stops.
    await page.getByRole("button", { name: "Change source", exact: true }).click();
    await page.locator(".log-picker").waitFor();
    const taskButton = page.locator(".log-source-task").filter({ hasText: "log-task" }).first();
    await taskButton.waitFor();
    await taskButton.click();
    await page.locator(".log-view").waitFor();
    await page.locator(".log-line-text").filter({ hasText: /^task-one$/ }).waitFor({ timeout: 15_000 });
    await page.locator(".log-line-text").filter({ hasText: /^task-two$/ }).waitFor({ timeout: 15_000 });
    await page.locator(".log-banner").filter({ hasText: "Task finished; showing its final output." }).waitFor({ timeout: 15_000 });

    // Binary file and escaping path errors are readable, not raw bytes.
    await page.getByRole("button", { name: "Change source", exact: true }).click();
    await page.locator(".log-picker").waitFor();
    await page.getByRole("textbox", { name: "Log file path", exact: true }).fill("binary.log");
    await page.getByRole("button", { name: "Open", exact: true }).click();
    await page.locator(".log-banner.is-error").filter({ hasText: "binary or not valid UTF-8" }).waitFor();
    await page.getByRole("button", { name: "Change source", exact: true }).click();
    await page.locator(".log-picker").waitFor();
    await page.getByRole("textbox", { name: "Log file path", exact: true }).fill("../outside.log");
    await page.getByRole("button", { name: "Open", exact: true }).click();
    await page.locator(".sqlite-error").filter({ hasText: "Could not open this log source." }).waitFor();

    // Rotation/truncation resets instead of concatenating the old content.
    await page.locator(".log-source-file").filter({ hasText: "logs/app.log" }).first().click();
    await page.locator(".log-view").waitFor();
    await page.locator(".log-line").filter({ hasText: "INFO after clear" }).waitFor({ timeout: 15_000 });
    writeFileSync(join(project, "logs", "app.log"), "INFO rotated content\n");
    await page.locator(".log-banner").filter({ hasText: "The log file changed; reloaded from its current contents." }).waitFor({ timeout: 15_000 });
    await page.locator(".log-line").filter({ hasText: "INFO rotated content" }).waitFor();
    await page.screenshot({ path: join(artifacts, "log-preview.png"), animations: "disabled" });
    console.log("PASS: log preview reads files and tasks with search, filters, follow, pause and rotation");

    // The + menu offers the same log entry.
    await page.getByRole("button", { name: "New preview tab", exact: true }).click();
    await page.getByRole("menuitem", { name: "Log viewer", exact: true }).click();
    await page.locator(".log-picker").waitFor({ state: "visible" });
    console.log("PASS: log tab opens from the + menu");
  } finally {
    await context.close();
  }
}
