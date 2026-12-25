import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";

const cssSource = await readFile(new URL("../app/settings.css", import.meta.url), "utf8");
const panelSource = await readFile(new URL("./SettingsPanel.tsx", import.meta.url), "utf8");
const appShellSource = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
const terminalSource = await readFile(new URL("./TerminalSettings.tsx", import.meta.url), "utf8");
const loginSource = await readFile(new URL("../app/login/page.tsx", import.meta.url), "utf8");
const proxySource = await readFile(new URL("./HttpProxyForm.tsx", import.meta.url), "utf8");

test("the trust dialog Settings › MCP opens stacks above Settings", () => {
  const zIndex = (selector) => Number(cssSource.match(new RegExp(`\\${selector} \\{[^}]*z-index: (\\d+);`))?.[1]);
  assert.ok(zIndex(".project-trust-backdrop") > zIndex(".settings-dialog-backdrop"));
});

test("Settings › General switches the built-in tools the configured preset starts with", () => {
  // The row edits the global defaultTools through /api/tools/settings, and the
  // composer's configured preset keeps following it.
  assert.match(panelSource, /SETTINGS_BUILTIN_TOOLS\.map/);
  assert.match(panelSource, /body: JSON\.stringify\(\{ builtinTools: next \}\)/);
  assert.match(panelSource, /t\("settings\.builtinTools"\)/);
  assert.match(cssSource, /\.settings-builtin-tools \{[^}]*flex-wrap: wrap/);
});

test("Settings › Chat offers the global network proxy", () => {
  assert.match(panelSource, /<HttpProxyForm label=\{t\("settings\.httpProxy"\)\}/);
  // Switching on only opens the field; a save sends the whole address, and the
  // server's refusal reasons name the field to fix.
  assert.match(proxySource, /fetch\("\/api\/http-proxy", \{[\s\S]*method: "PUT"/);
  assert.match(proxySource, /reason === "proxy-required" \|\| reason === "invalid-proxy"/);
  // The display address comes from the server without credentials.
  assert.match(proxySource, /const savedAddress = settings\?\.displayAddress \?\? ""/);
});

test("the login page returns only to a destination safeLoginDestination() accepts", () => {
  assert.match(loginSource, /safeLoginDestination\(destination, window\.location\.origin\)/);
});

test("Session context is a per-session panel, not a Settings section", async () => {
  // Settings no longer lists or hosts it.
  assert.doesNotMatch(panelSource, /settings\.context/);
  assert.doesNotMatch(panelSource, /SessionContextSettings/);
  assert.doesNotMatch(panelSource, /sectionHost\("context"/);
  // It is a section of the session panel behind the toolbar's title now, handed
  // the selected session's prompt and tools; the bar has no button of its own.
  assert.doesNotMatch(appShellSource, /data-mobile-toolbar-action="context"/);
  assert.doesNotMatch(appShellSource, /activeTopPanel === "context"/);
  assert.match(appShellSource, /<SessionMenu[\s\S]{0,600}onLoadContext=\{loadSystemInfo\}/);
  const sessionMenuSource = await readFile(new URL("./SessionMenu.tsx", import.meta.url), "utf8");
  assert.match(sessionMenuSource, /<SessionContextPanel/);
  assert.match(sessionMenuSource, /onLoad=\{onLoadContext\}/);
  // The sections that need a project say so once, in settings-navigation.
  assert.doesNotMatch(panelSource, /requiresProject: true/);
});

test("General › Chat sets the default reasoning level through the star's settings key", () => {
  assert.match(panelSource, /settings-default-thinking/);
  assert.match(panelSource, /CONCRETE_THINKING_LEVEL_IDS\.map/);
  assert.match(panelSource, /\/api\/models\/default/);
  assert.match(panelSource, /settings\.defaultThinkingLevel/);
});

test("Terminal sits under General › Appearance in the sidebar", () => {
  assert.doesNotMatch(panelSource, /\{ id: "terminal", label:/);
  assert.match(panelSource, /const \[generalView, setGeneralView\] = useState<"appearance" \| "terminal" \| "code" \| "chat">\("appearance"\)/);
  assert.match(panelSource, /generalView === "terminal"/);
  assert.match(panelSource, /<TerminalSettings \/>/);
  assert.match(panelSource, /setGeneralView\("terminal"\)/);
  assert.match(panelSource, /active=\{generalView === "terminal"\}/);
  assert.match(terminalSource, /<TerminalThemePicker \/>/);
  assert.match(terminalSource, /<TerminalTypographySettings \/>/);
  assert.doesNotMatch(terminalSource, /settings\.typography/);
});

test("Terminal divides its sections with the same heading rules as other settings", () => {
  assert.equal((terminalSource.match(/<section className="settings-general-section"/g) ?? []).length, 2);
  assert.equal((terminalSource.match(/<h3 className="settings-general-heading">/g) ?? []).length, 2);
  assert.match(terminalSource, /<h3 className="settings-general-heading">\{t\("settings\.terminalThemeHeading"\)\}<\/h3>/);
  assert.match(terminalSource, /<h3 className="settings-general-heading">\{t\("settings\.terminalTypographyHeading"\)\}<\/h3>/);
  assert.doesNotMatch(terminalSource, /settings-general-subheading/);
  assert.doesNotMatch(cssSource, /\.settings-general-subheading/);
});

test("Settings closes from its close button or Escape, not an outside click", () => {
  assert.doesNotMatch(panelSource, /onClick=\{\(event\) => \{ if \(event\.target === event\.currentTarget\) onClose\(\); \}\}/);
  assert.match(panelSource, /className="config-close-button settings-dialog-close"/);
  assert.match(panelSource, /listenForPanelEscape\(document, onClose\)/);
});

test("focus highlights the control border instead of drawing an outer ring", () => {
  const globals = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(globals, /:where\([\s\S]*?\):focus-visible \{[^}]*outline: none !important;[^}]*border-color: var\(--focus-border, var\(--accent\)\) !important;[^}]*box-shadow: var\(--focus-shadow, inset 0 0 0 1px var\(--accent\), inset 0 0 0 2px var\(--bg\)\) !important;/);
  const files = ["globals.css", "settings.css", "sidebar.css", "sidebar-menu.css", "shortcuts.css", "trace.css"];
  for (const file of files) {
    const css = readFileSync(new URL(`../app/${file}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const match of css.matchAll(/([^{}]*focus[^{}]*)\{([^{}]*)\}/g)) {
      const selector = match[1].trim();
      const body = match[2];
      assert.doesNotMatch(body, /outline:\s*(?:\d|var)/, `${file} ${selector} draws an outline`);
      assert.doesNotMatch(body, /box-shadow:\s*(?:0 0 0 [2-9]px|var\([^)]*\)\s*0 0 0 [2-9]px)/, `${file} ${selector} draws an outer shadow ring`);
      assert.doesNotMatch(body, /outline-offset:/, `${file} ${selector} offsets an outline`);
    }
  }
  // Selected theme tiles and terminal cards mark the current choice inside the
  // tile, never with an outer ring around it.
  assert.match(cssSource, /\.settings-theme-option:has\(input:checked\) \.settings-theme-swatch \{[^}]*box-shadow: inset/);
  assert.doesNotMatch(cssSource, /\.settings-theme-option:has\(input:checked\) \{[^}]*box-shadow: 0 0 0/);
  assert.match(cssSource, /\.settings-theme-option:has\(input:checked\)::after \{[^}]*border-radius: 50%/);
  assert.match(cssSource, /\.settings-theme-option:has\(input:checked\)::before \{[^}]*rotate\(-45deg\)/);
  assert.match(cssSource, /\.terminal-theme-card\.is-selected \{[^}]*box-shadow: inset/);
  assert.match(cssSource, /\.terminal-theme-card\.is-selected::after \{[^}]*border-radius: 50%/);
  assert.match(cssSource, /\.terminal-theme-card\.is-selected::before \{[^}]*rotate\(-45deg\)/);
  // The terminal theme cards carry inline colours; focus still wins with an inset ring.
  assert.match(cssSource, /\.terminal-theme-card:focus-visible \{[^}]*--focus-shadow: inset/);
});

test("provider usage bars use theme tokens with restrained corners", () => {
  const bar = cssSource.match(/\.provider-usage-bar \{([^}]*)\}/)?.[1] ?? "";
  assert.match(bar, /border-radius: 3px/);
  assert.match(bar, /background: var\(--border\)/);
  assert.doesNotMatch(bar, /999px|rgba\(/);
  const fill = cssSource.match(/\.provider-usage-bar-fill \{([^}]*)\}/)?.[1] ?? "";
  assert.match(fill, /background: var\(--accent\)/);
  assert.doesNotMatch(fill, /#22c55e|var\(--success\)/i);
});

test("General is a split view too: Appearance, Terminal, Code and Chat", () => {
  assert.match(panelSource, /<ConfigSplitView>/);
  assert.match(panelSource, /<TerminalSettings \/>/);
  assert.match(panelSource, /generalView === "appearance"/);
  assert.match(panelSource, /generalView === "terminal"/);
  assert.match(panelSource, /generalView === "code" \? code : conversation/);
  assert.match(panelSource, /setGeneralView\("code"\)/);
  assert.match(panelSource, /active=\{generalView === "code"\}/);

  // General's destinations are rounded icon cards with a one-line summary,
  // like the Models overview cards, rather than bare text rows.
  assert.match(panelSource, /<ConfigSidebar className="settings-general-sidebar">/);
  assert.match(panelSource, /className="settings-general-nav-item"/);
  assert.match(panelSource, /settings\.appearanceNavDescription/);
  assert.match(panelSource, /settings\.terminalNavDescription/);
  assert.match(panelSource, /settings\.codeNavDescription/);
  assert.match(panelSource, /settings\.chatNavDescription/);
  assert.match(cssSource, /\.settings-general-sidebar \.settings-general-nav-item \{[^}]*border-radius: 10px/);
  assert.match(cssSource, /\.settings-general-nav-description \{[^}]*font-size: 12px/);

  const appearance = panelSource.slice(panelSource.indexOf("const appearance = ("), panelSource.indexOf("const conversation = ("));
  const conversation = panelSource.slice(panelSource.indexOf("const conversation = ("), panelSource.indexOf("const account = ("));
  const account = panelSource.slice(panelSource.indexOf("const account = ("), panelSource.indexOf("const code = ("));
  const code = panelSource.slice(panelSource.indexOf("const code = ("), panelSource.indexOf("return (\n    <div className=\"settings-general-root\">"));

  // Looking: theme, fonts and layout, then language; the build's versions live
  // at the bottom of the sidebar.
  assert.match(appearance, /settings\.typography/);
  assert.match(appearance, /settings\.chatContentFontSize/);
  assert.match(account, /common\.language/);
  assert.doesNotMatch(account, /settings\.version/);
  assert.match(panelSource, /settings-sidebar-version/);
  assert.match(panelSource, /settings\.appVersion/);
  assert.match(panelSource, /settings\.piVersion/);
  assert.doesNotMatch(appearance, /settings\.thinkingExpandedDefault/);
  // Code is its own view: syntax colours and file icons are not in Appearance.
  assert.match(code, /settings\.codeTheme/);
  assert.match(code, /settings\.fileIcons/);
  assert.match(code, /settings\.colorfulFileIcons/);
  assert.doesNotMatch(appearance, /settings\.codeTheme/);
  assert.doesNotMatch(appearance, /settings\.fileIcons/);

  // Behaving: how a conversation sends, quotes and reports.
  assert.match(conversation, /settings\.chatBehaviorHeading/);
  assert.match(conversation, /settings\.thinkingExpandedDefault/);
  assert.match(conversation, /settings\.quoteSelection/);
  assert.match(conversation, /settings\.enterSendMode/);
  assert.match(conversation, /settings\.noticesHeading/);
  assert.match(conversation, /settings\.notificationsHeading/);
  assert.match(conversation, /settings\.browserNotifications/);
  assert.match(conversation, /settings\.steeringMode/);
  assert.match(conversation, /settings\.followUpMode/);
  assert.match(conversation, /settings\.usePowerShell/);
  assert.doesNotMatch(conversation, /common\.language/);
});

test("General's groups are divided by heading rules, not boxed cards", () => {
  assert.match(cssSource, /\.settings-general-section \{[^}]*margin-top: 32px/);
  assert.match(cssSource, /\.settings-general-heading \{[^}]*padding-bottom: 10px/);
  assert.match(cssSource, /\.settings-general-heading \{[^}]*border-bottom: 1px solid var\(--border\)/);
  assert.doesNotMatch(cssSource, /\.settings-general-section \{[^}]*background: var\(--bg-panel\)/);
  assert.doesNotMatch(cssSource, /\.settings-general-section \{[^}]*border: 1px solid var\(--border\)/);
});
