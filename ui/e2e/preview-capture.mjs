import assert from "node:assert/strict";

// Browser-mode regression for desktop preview capture: a normal browser has no
// __PI_STAR__ marker and must not render a capture entry point, bind the
// shortcut, or call the capture save route.
export async function checkPreviewCapture({ browser, base, sessionId, artifacts }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  const captureRequests = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/previews/captures") {
      captureRequests.push(request.url());
    }
  });

  const openWebTab = async () => {
    await page.getByRole("tab", { name: "Preview", exact: true }).click();
    const webCard = page.locator(".preview-empty-card").filter({ hasText: "Web preview" });
    if (await webCard.isVisible().catch(() => false)) {
      await webCard.click();
    } else if (!(await page.locator(".preview-tab-view[data-kind='web']").count())) {
      await page.getByRole("button", { name: "New preview tab", exact: true }).click();
      await page.getByRole("menuitem", { name: "Web preview", exact: true }).click();
    }
    const webTab = page.locator(".preview-tab-view[data-kind='web']").first();
    await webTab.waitFor({ state: "attached" });
    await webTab.locator(".preview-bar").waitFor({ state: "attached" });
  };

  try {
    await page.goto(`${base}/?session=${sessionId}`, { waitUntil: "domcontentloaded" });
    await openWebTab();

    assert.equal(
      await page.evaluate(() => "__PI_STAR__" in window),
      false,
      "ordinary browser must not expose the desktop shell marker",
    );
    assert.equal(
      await page.locator("button.preview-capture-button").count(),
      0,
      "ordinary browser must not render the preview capture toolbar button",
    );
    assert.equal(
      await page.getByRole("button", { name: "Capture preview", exact: true }).count(),
      0,
      "ordinary browser must not expose the capture preview action",
    );
    assert.equal(
      await page.locator(".preview-capture-overlay, .preview-capture-result").count(),
      0,
      "ordinary browser must not render capture overlay or result UI",
    );
    await page.screenshot({ path: `${artifacts}/preview-capture-browser.png`, animations: "disabled" });

    // Switching tabs and reloading the page must keep the entry hidden and
    // never call the temporary capture route.
    await page.getByRole("tab", { name: "Chat", exact: true }).click();
    await openWebTab();
    await page.reload({ waitUntil: "domcontentloaded" });
    await openWebTab();

    assert.equal(
      await page.locator("button.preview-capture-button").count(),
      0,
      "capture button must remain absent after tab switches and reload",
    );
    assert.equal(captureRequests.length, 0, `browser mode requested capture save: ${captureRequests.join(", ")}`);
    console.log("PASS: browser mode hides preview capture and makes no capture requests");
  } finally {
    await context.close();
  }
}
