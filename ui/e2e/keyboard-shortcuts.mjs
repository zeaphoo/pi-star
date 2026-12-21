import assert from "node:assert/strict";

/**
 * Keyboard shortcut smoke checks in an isolated browser context that carries
 * the desktop marker (desktop preset) plus a plain browser-mode context.
 */
export async function checkKeyboardShortcuts({ browser, base, artifacts, sessionId }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
  await context.addInitScript(() => {
    Object.defineProperty(window, "__PI_STAR__", {
      value: Object.freeze({ version: 1, desktop: true, platform: "linux", shell: "tauri", debug: false }),
      writable: false,
      configurable: false,
    });
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  try {
    await page.goto(`${base}/?session=${encodeURIComponent(sessionId)}`, { waitUntil: "domcontentloaded" });
    await page.locator(".markdown-code-block pre").waitFor();

    // Command palette opens, searches and runs a command.
    await page.keyboard.press("Control+Shift+P");
    const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
    await palette.waitFor();
    await palette.getByRole("textbox").fill("terminal");
    const terminalItem = palette.getByRole("option").filter({ hasText: "Switch to Terminal" });
    await terminalItem.waitFor();
    await page.keyboard.press("Enter");
    await palette.waitFor({ state: "detached" });
    await page.locator(".main-view-tab[aria-selected='true']").filter({ hasText: "Terminal" }).waitFor();
    console.log("PASS: command palette searches and runs a command");

    // Back to Chat (leaving the terminal focus boundary), then shortcut help.
    await page.keyboard.press("Control+1");
    await page.locator(".main-view-tab[aria-selected='true']").filter({ hasText: "Chat" }).waitFor();
    await page.locator(".chat-input-textarea").waitFor();
    await page.locator(".chat-input-textarea").blur();

    // Shortcut help opens, reverse-looks-up a chord and closes with Escape only.
    await page.keyboard.press("Control+/");
    const help = page.getByRole("dialog", { name: "Keyboard shortcuts", exact: true });
    await help.waitFor();
    await page.keyboard.press("Control+5");
    await help.locator(".shortcut-help-row.is-captured").filter({ hasText: "Switch to Terminal" }).waitFor();
    await page.keyboard.press("Escape");
    await help.waitFor({ state: "detached" });
    console.log("PASS: shortcut help reverse lookup and layered Escape");

    // Focus region switching.
    await page.keyboard.press("F6");
    const inRegion = await page.evaluate(() => Boolean(document.activeElement?.closest("[data-focus-region]")));
    assert.equal(inRegion, true, "F6 must focus a focus region");
    console.log("PASS: main view shortcut and F6 focus region");

    // Tooltips carry the platform keycap, holding Ctrl reveals badges, and a
    // mouse click on a shortcut-bearing tab shows a one-time tip.
    const codeTab = page.locator(".main-view-tab").filter({ hasText: "Code" });
    assert.match(await codeTab.getAttribute("title"), /\(Ctrl\+3\)/);
    await page.keyboard.down("Control");
    await page.waitForTimeout(500);
    await page.locator(".shortcut-inline-badge").first().waitFor();
    await page.keyboard.up("Control");
    await page.locator(".shortcut-inline-badge").first().waitFor({ state: "detached" });
    await codeTab.click();
    const tip = page.locator(".shortcut-tip-toast");
    await tip.waitFor();
    assert.match(await tip.innerText(), /Ctrl\+3/);
    console.log("PASS: button keycap tooltip, hold-Mod badges and mouse shortcut tip");

    // Settings › Shortcuts.
    await page.keyboard.press("Control+,");
    const settings = page.getByRole("dialog", { name: "Settings", exact: true });
    await settings.waitFor();
    await settings.locator(".settings-section-tabs").getByRole("button", { name: "Shortcuts", exact: true }).click();
    await settings.getByText("Search, rebind and reset keyboard shortcuts.", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "hidden" });
    console.log("PASS: Settings › Shortcuts");

    assert.deepEqual(errors, [], `Browser errors: ${errors.join("\n")}`);
    await page.screenshot({ path: `${artifacts}/keyboard-shortcuts.png` }).catch(() => {});
  } finally {
    await context.close();
  }

  // Browser mode does not bind desktop-only chords such as Mod+Shift+P.
  const webContext = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
  const webPage = await webContext.newPage();
  try {
    await webPage.goto(`${base}/?session=${encodeURIComponent(sessionId)}`, { waitUntil: "domcontentloaded" });
    await webPage.locator(".markdown-code-block pre").waitFor();
    await webPage.keyboard.press("Control+Shift+P");
    await webPage.waitForTimeout(150);
    assert.equal(await webPage.getByRole("dialog", { name: "Command palette", exact: true }).count(), 0);
  } finally {
    await webContext.close();
  }
  console.log("PASS: browser mode keeps desktop-only shortcuts disabled");
}
