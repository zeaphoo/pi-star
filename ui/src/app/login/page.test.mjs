import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { default: LoginPage } = await jiti.import("./page.tsx");

test("the login password is hidden until the eye asks to show it", () => {
  const html = renderToStaticMarkup(React.createElement(LoginPage));
  assert.match(html, /id="web-login-password"[^>]*type="password"/);
  assert.match(html, /class="web-login-reveal"[^>]*aria-label="Show password"/);
  assert.match(html, /title="Show password"/);
  // The toggle is the icon alone: its accessible name says what it reveals.
  assert.match(html, /<button[^>]*class="web-login-reveal"[^>]*><svg[^>]*aria-hidden="true"/);
});

test("the reveal toggle keeps the caret in the field and hides an emptied one", () => {
  const source = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  assert.match(source, /type=\{showPassword \? "text" : "password"\}/);
  assert.match(source, /onPointerDown=\{\(event\) => event\.preventDefault\(\)\}/);
  assert.match(source, /onMouseDown=\{\(event\) => event\.preventDefault\(\)\}/);
  // Clearing the field hides the password again.
  assert.match(source, /if \(!event\.target\.value\) setShowPassword\(false\)/);
  // "Show details" is the transcript's toggle; this one names what it reveals.
  assert.match(source, /t\("auth\.hidePassword"\) : t\("auth\.showPassword"\)/);
});
