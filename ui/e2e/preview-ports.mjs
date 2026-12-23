import assert from "node:assert/strict";
import { spawn } from "node:child_process";

function startFixtureProcess(project, script) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", script], {
      cwd: project,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("fixture server did not announce its port"));
    }, 10_000);
    const onData = (chunk) => {
      stdout += chunk.toString("utf8");
      const line = stdout.split("\n").find((entry) => entry.startsWith("PORT "));
      if (!line) return;
      clearTimeout(timer);
      child.stdout.off("data", onData);
      resolve({ child, port: Number(line.slice(5).trim()) });
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", () => {});
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

const HTTP_SERVER = `
const http = require("node:http");
const server = http.createServer((_req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end("<!doctype html><html><head><title>E2E Port App</title></head><body>E2E port server body</body></html>");
});
server.listen(0, "127.0.0.1", () => {
  process.stdout.write("PORT " + server.address().port + "\\n");
});
setInterval(() => {}, 10000);
`;

const RAW_TCP_SERVER = `
const net = require("node:net");
const server = net.createServer((socket) => {
  // Accepts TCP but never speaks HTTP; discovery must exclude it.
  socket.on("error", () => {});
});
server.listen(0, "127.0.0.1", () => {
  process.stdout.write("PORT " + server.address().port + "\\n");
});
setInterval(() => {}, 10000);
`;

export async function checkPreviewPortDiscovery({ browser, base, sessionId, project, artifacts }) {
  const httpServer = await startFixtureProcess(project, HTTP_SERVER);
  const rawServer = await startFixtureProcess(project, RAW_TCP_SERVER);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  let polls = 0;
  page.on("request", (request) => {
    if (request.url().includes("/api/previews/ports")) polls += 1;
  });
  try {
    await page.goto(`${base}/?session=${sessionId}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("tab", { name: "Preview", exact: true }).click();
    // Fresh workspace: the empty-state Web card opens a blank web tab. If an
    // earlier suite left tabs, open a fresh blank one from the + menu instead.
    const webCard = page.locator(".preview-empty-card").filter({ hasText: "Web preview" });
    if (await webCard.isVisible().catch(() => false)) {
      await webCard.click();
    } else if (!(await page.locator(".preview-tab-view[data-kind='web'] input.preview-url").count())) {
      await page.getByRole("button", { name: "New preview tab", exact: true }).click();
      await page.getByRole("menuitem", { name: "Web preview", exact: true }).click();
    }
    await page.locator("input.preview-url").waitFor();
    await page.getByRole("button", { name: "Local services", exact: true }).waitFor();
    // Empty/scanning state is visible even before a target is found.
    await page.locator(".preview-suggestions").waitFor();

    const httpSuggestion = page.locator(".preview-suggestion")
      .filter({ hasText: `:${httpServer.port}` })
      .first();
    await httpSuggestion.waitFor({ timeout: 15_000 });
    const suggestionsText = await page.locator(".preview-suggestions").innerText();
    assert.ok(suggestionsText.includes(`127.0.0.1:${httpServer.port}`), suggestionsText);
    assert.ok(!suggestionsText.includes(`:${rawServer.port}`), "non-HTTP port must not be listed");
    await page.screenshot({ path: `${artifacts}/preview-ports.png`, animations: "disabled" });

    // Clicking the discovered service opens it through the normal preview flow.
    await httpSuggestion.click();
    const frame = page.frameLocator("iframe.preview-frame");
    await frame.getByText("E2E port server body", { exact: true }).waitFor({ timeout: 15_000 });
    // The toolbar Local services button opens the same list for an open page.
    await page.getByRole("button", { name: "Local services", exact: true }).click();
    await page.locator(".preview-services-panel .preview-suggestion")
      .filter({ hasText: `:${httpServer.port}` })
      .first()
      .waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "Local services", exact: true }).click();
    console.log("PASS: process port discovery lists HTTP services and opens one");

    // Leaving the preview workspace stops the poll loop.
    const pollsAtHide = polls;
    await page.getByRole("tab", { name: "Chat", exact: true }).click();
    await page.waitForTimeout(5_000);
    assert.ok(polls <= pollsAtHide + 1, `expected polling to stop (${pollsAtHide} -> ${polls})`);
    console.log("PASS: leaving preview stops port discovery polling");
  } finally {
    await context.close();
    for (const server of [httpServer, rawServer]) {
      if (server.child.exitCode === null) server.child.kill("SIGTERM");
    }
  }
}
