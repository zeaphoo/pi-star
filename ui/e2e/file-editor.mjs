import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SAVE_KEY = process.platform === "darwin" ? "Meta+s" : "Control+s";
const END_KEY = process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End";
const MARKER = "const e2e = 42;";

async function openCodeFile(page, name, mobile) {
  await page.getByRole("tab", { name: "Code", exact: true }).click();
  if (mobile) {
    const show = page.getByRole("button", { name: "Show file tree", exact: true });
    if (await show.isVisible()) await show.click();
  }
  const row = page.locator("[data-file-path]").filter({ hasText: name }).first();
  await row.waitFor();
  await row.click();
  if (mobile) {
    const hide = page.getByRole("button", { name: "Hide file tree", exact: true }).first();
    if (await hide.isVisible()) await hide.click();
  }
  await page.locator(".file-viewer-actions").getByRole("button", { name: "Edit", exact: true }).waitFor();
}

async function startEditing(page) {
  await page.locator(".file-viewer-actions").getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".cm-editor").waitFor();
}

async function appendAndSave(page, marker) {
  const content = page.locator(".cm-content");
  await content.click();
  await page.keyboard.press(END_KEY);
  await page.keyboard.press("Enter");
  await page.keyboard.type(marker);
  const saved = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return response.request().method() === "POST"
      && url.pathname.startsWith("/api/files/")
      && url.searchParams.get("type") === "write";
  });
  await page.keyboard.press(SAVE_KEY);
  const response = await saved;
  assert.equal(response.status(), 200);
  await page.locator(".file-viewer-controls").getByRole("button", { name: "Done", exact: true }).waitFor();
  assert.equal(await page.locator(".cm-editor").isVisible(), true, "saving stays in the editor");
}

async function expectLanguageHighlight(page) {
  await page.waitForFunction(() => [...document.querySelectorAll(".cm-content .cm-line span")]
    .some((span) => span.textContent?.includes("const")), null, { timeout: 15_000 });
  const colors = await page.evaluate(() => {
    const token = [...document.querySelectorAll(".cm-content .cm-line span")]
      .find((span) => span.textContent?.includes("const"));
    const probe = document.createElement("span");
    probe.style.color = "var(--code-keyword)";
    document.body.append(probe);
    const expected = getComputedStyle(probe).color;
    probe.remove();
    return { actual: token ? getComputedStyle(token).color : null, expected };
  });
  assert.equal(colors.actual, colors.expected, "the TypeScript keyword uses the code palette");
}

async function expectThemeSwitch(page) {
  const editor = page.locator(".cm-editor");
  const light = await editor.evaluate((element) => getComputedStyle(element).backgroundColor);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => document.documentElement.classList.contains("dark"));
  await page.waitForFunction((previous) => {
    const element = document.querySelector(".cm-editor");
    return Boolean(element && getComputedStyle(element).backgroundColor !== previous);
  }, light);
  const dark = await editor.evaluate((element) => getComputedStyle(element).backgroundColor);
  assert.notEqual(dark, light, "the editor theme follows the appearance theme");
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForFunction(() => !document.documentElement.classList.contains("dark"));
  await page.waitForFunction((previous) => {
    const element = document.querySelector(".cm-editor");
    return Boolean(element && getComputedStyle(element).backgroundColor === previous);
  }, light);
}

async function measureLineNumbers(page) {
  return page.evaluate(() => {
    const editor = document.querySelector(".cm-editor");
    const gutters = document.querySelector(".cm-gutters");
    const content = document.querySelector(".cm-content");
    if (!editor || !gutters || !content) return null;
    return {
      editor: editor.getBoundingClientRect().width,
      gutters: gutters.getBoundingClientRect().width,
      content: content.getBoundingClientRect().width,
      rows: document.querySelectorAll(".cm-lineNumbers .cm-gutterElement").length,
      whiteSpace: getComputedStyle(content).whiteSpace,
    };
  });
}

/** Desktop: CodeMirror typing, Mod-s, theme, language, large-file plain text. */
export async function checkFileEditor({ browser, base, project, sessionId, artifacts }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  try {
    await page.goto(`${base}/?session=${sessionId}`, { waitUntil: "domcontentloaded" });
    await page.locator("[data-entry-id='answer']").first().waitFor();
    await openCodeFile(page, "edit.ts", false);
    await startEditing(page);
    await appendAndSave(page, MARKER);
    assert.ok(readFileSync(join(project, "edit.ts"), "utf8").includes(MARKER), "the saved bytes reach the file");
    await expectThemeSwitch(page);
    await expectLanguageHighlight(page);
    await page.screenshot({ path: join(artifacts, "file-editor-desktop.png"), animations: "disabled" });

    await page.locator(".file-viewer-controls").getByRole("button", { name: "Done", exact: true }).click();
    await openCodeFile(page, "large.txt", false);
    const read = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname.startsWith("/api/files/") && url.searchParams.get("type") === "edit";
    });
    await page.locator(".file-viewer-actions").getByRole("button", { name: "Edit", exact: true }).click();
    const info = await (await read).json();
    assert.ok(info.text.length > 1024 * 1024, "the large fixture is past the parser threshold");
    await page.locator(".cm-editor").waitFor();
    await page.waitForTimeout(500);
    assert.equal(await page.locator(".cm-content .cm-line span").count(), 0, "large files stay plain text");
    const large = await measureLineNumbers(page);
    assert.ok(large?.rows > 0 && large.gutters > 0, "large files keep line numbers");
    await page.screenshot({ path: join(artifacts, "file-editor-large.png"), animations: "disabled" });
    await page.locator(".file-viewer-controls").getByRole("button", { name: "Done", exact: true }).click();
    console.log("PASS: CodeMirror typing, Mod-s, theme, language and large-file plain text");
  } finally {
    await context.close();
  }
}

/** The chunk fails: the textarea fallback still edits and saves. */
export async function checkFileEditorFallback({ browser, base, project, sessionId, artifacts }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
  await context.route("**/FileCodeEditor-*.js", (route) => route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  try {
    await page.goto(`${base}/?session=${sessionId}`, { waitUntil: "domcontentloaded" });
    await page.locator("[data-entry-id='answer']").first().waitFor();
    await openCodeFile(page, "edit.ts", false);
    await page.locator(".file-viewer-actions").getByRole("button", { name: "Edit", exact: true }).click();
    const textarea = page.locator("textarea.file-text-editor");
    await textarea.waitFor();
    assert.match(await textarea.inputValue(), /export const answer = 41/);
    await textarea.click();
    await page.keyboard.press(END_KEY);
    await page.keyboard.press("Enter");
    const marker = "// e2e fallback";
    await page.keyboard.type(marker);
    const saved = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return response.request().method() === "POST" && url.searchParams.get("type") === "write";
    });
    await page.keyboard.press(SAVE_KEY);
    assert.equal((await saved).status(), 200);
    assert.ok(readFileSync(join(project, "edit.ts"), "utf8").includes(marker), "the fallback saves the file");
    await page.screenshot({ path: join(artifacts, "file-editor-fallback.png"), animations: "disabled" });
    console.log("PASS: a failed CodeMirror chunk falls back to a working textarea");
  } finally {
    await context.close();
  }
}

/** Mobile: touch focus, wrap, save, and the line-number width tradeoff. */
export async function checkTouchFileEditor({ browser, base, project, sessionId, artifacts }) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    locale: "en-US",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  try {
    await page.goto(`${base}/?session=${sessionId}`, { waitUntil: "domcontentloaded" });
    await page.locator("[data-entry-id='answer']").first().waitFor();
    await openCodeFile(page, "edit.ts", true);
    await startEditing(page);

    const content = page.locator(".cm-content");
    await content.tap();
    assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest(".cm-editor"))), true, "tap focuses CodeMirror");
    await page.keyboard.press(END_KEY);
    await page.keyboard.press("Enter");
    const marker = "const touch = true;";
    await page.keyboard.type(marker);
    const saved = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return response.request().method() === "POST" && url.searchParams.get("type") === "write";
    });
    await page.keyboard.press(SAVE_KEY);
    assert.equal((await saved).status(), 200);
    assert.ok(readFileSync(join(project, "edit.ts"), "utf8").includes(marker));

    const wrap = page.getByRole("button", { name: /wrap/i });
    const before = await measureLineNumbers(page);
    assert.equal(before?.whiteSpace, "pre", "source starts unwrapped");
    await wrap.click();
    await page.waitForFunction(() => ["pre-wrap", "break-spaces"].includes(getComputedStyle(document.querySelector(".cm-content")).whiteSpace));
    const wrapped = await measureLineNumbers(page);
    assert.ok(["pre-wrap", "break-spaces"].includes(wrapped?.whiteSpace), "the wrap toggle reaches CodeMirror");

    assert.ok(wrapped.gutters > 0 && wrapped.rows > 0, "line numbers are present on a phone");
    assert.ok(wrapped.content >= 240, `line numbers leave enough text width at 390px (${wrapped.content}px)`);
    await page.setViewportSize({ width: 320, height: 844 });
    await page.waitForTimeout(200);
    const narrow = await measureLineNumbers(page);
    assert.ok(narrow.content >= 190, `line numbers leave enough text width at 320px (${narrow.content}px)`);
    console.log(`  line numbers: 390px content ${wrapped.content.toFixed(0)}px, 320px content ${narrow.content.toFixed(0)}px`);
    await page.screenshot({ path: join(artifacts, "file-editor-mobile.png"), animations: "disabled" });
    console.log("PASS: touch focus, wrap, save and line-number width at 390/320px");
  } finally {
    await context.close();
  }
}
