# Settings: models, MCP, skills, plugins, trust

The Settings sheet and the served data behind it. The rule is that a panel shows
what a route answered, and a route is the only place that reads or writes a file.

## Sections and navigation

- Sections: **General** (Appearance, Terminal, Code, Chat), **Models**, **Skills**,
  **Agents**, **Plugins**, **MCP**. `lib/settings-navigation.ts` is the one place
  deciding which section needs a project (`skills`, `agents`, `plugins`) — the
  tabs, the phone picker and the fall-back-to-General effect all read it. MCP does
  not need one: it lists the global `mcp.json` alone.
- Settings keeps every visited section mounted (hidden), so its state survives a
  section switch; a section whose answer depends on project trust reloads **in
  place** when that trust changes, rather than remounting and dropping a draft.
- The sidebar footer carries **Models** and **Settings** only; Skills, Agents,
  Plugins and MCP are section tabs inside Settings. The plain **Settings** button
  opens **General**, the Models button opens Models, and a shortcut such as
  `/mcp` opens MCP. A phone's plain button opens the list of sections instead.
- Escape closes the sheet; a dialog above it takes Escape first (capture phase,
  marked handled), so one Escape closes one thing.
- The version line at the bottom of the sidebar reads `GET /api/health` when the
  sheet opens: `version` is the binary that answered, `piVersion` the pi it found
  on disk (`null` for a system `pi`). `lib/build-versions.ts` holds the bundle's
  own constants as the first-render fallback — never as the answer, since Vite
  injects them once at build or dev-server start and a long-lived dev server would
  otherwise report the numbers it booted with.

## Models and providers

- The model catalog is read from the server and cached; "refresh catalog" asks
  again and says what moved, so a stale panel never hides a provider's models.
- A provider is configured with a key or a sign-in (OAuth via browser or device
  code, with a paste panel for the redirect); the provider's own models can be
  enabled individually, and a model's context window and image limits come from
  the catalog, not from a guess.
- A model is picked per session (the composer's selector) and a default per
  project; the reasoning level follows the same scoping. Changing either while a
  run is active applies at the next request.
- When `/api/models` returns an empty `modelList` with no `modelError` or missing
  folder, an empty new-session page keeps the brand and context bar but replaces
  the composer with a model setup prompt and a single button that opens
  Settings › Models; the no-project placeholder shows the same prompt. While the
  list loads the empty new-session page hides the composer, and model errors or
  a missing folder keep their own banners. Closing Settings bumps
  `modelsRefreshKey`, so the first available model restores the composer or the
  select-project prompt. Models disabled through `enabledModels` count as no
  available model here.
- The engine is per session and selected in the composer's engine menu:
  **native PI** (the `pi` CLI over Node RPC, full extension/MCP support) or
  **QuickPI** (the Rust runtime, no extensions and no Code mode). The choice is
  recorded in the session file, switchable while idle, and locked while running.

## MCP

- Reading `mcp.json` never spawns a server, runs a `!command`, or resolves a
  secret: the listing is a file read, and a project's file is read only after its
  folder is trusted. Values are masked by `lib/mcp-secrets.ts` before they reach
  the browser; names, commands and URLs are shown, values are not.
- A write goes through the server's own writer (lock, temp file beside the real
  file, atomic rename), never a plain write from the browser. A project file is
  refused if its real path leaves the allowed roots or a link dangles.
- Test and sign-in are explicit actions: they report what a session would see
  (connected, needs-auth, failed) without turning the listing into a launch.
- Undo covers a removal for a short window; the entry comes back, unless a server
  restart in between drops the pending undo.

## Skills, plugins, agents

- A skill is installed from a source and is switched on or off per project and
  globally; a bulk switch reports the ones it could not change instead of
  pretending they moved.
- A plugin (a pi extension package) is installed, enabled, disabled and removed.
  Disabling a package with resource filters would drop those filters, so its own
  switch is the way; a bulk switch says which packages it left on for that reason.
- Agents configures the built-in subagent profiles: model, tools, parallelism and
  the read-only or chat-only modes. A profile that needs extensions cannot start
  on QuickPI, and the panel says so.

## Trust

- Trust is per project and stored in `trust.json`, with inheritance from a parent
  folder; a fresh folder that requires no trust is not "untrusted", so the
  distinction must be kept. Trusting is a dialog that lists what the project's
  `.pi/mcp.json` and settings would load before it is trusted.
- A running session keeps the services it started with: trust is recorded
  immediately but reloaded once the folder has no run.

## Strings, styles and tool presets

- Every label is an i18n key (see `i18n.md`); a key chosen at run time lives in a
  literal map typed `Record<X, MessageKey>`, so a missing translation fails `tsc`.
- Settings styles are `.settings-*` / `.config-*` in `app/settings.css`; the
  shared blocks (`SettingsUi`) are the only place a row, switch or detail grid is
  defined.
- Tool presets (`read-only`, `chat only`, `default`, `full`, custom) replace a
  session's **coding** tools only: `codemode`, `tool_search` and the built-in
  subagent tools the Agents switch registers stay active, so Full or Read only
  never switches the subagent off. Chat only is the one selection with no tools.
  Both backends apply a selection through the host extension rather than pi's
  `--tools`, which filters the registry and would drop those tools as well. The
  switch list and the preset labels live in `lib/tool-presets.ts`.
- Code mode: the standard engine runs pi's `codemode` extension, and QuickPI
  registers its own `codemode` tool (`crates/pi-star-codemode`, an embedded
  QuickJS VM) that a loadout activates with `+codemode`; a script calls only the
  session's active tools, never the subagent control tools. `codemode.mode`
  `only`, persisted `store()` values and the discovery helpers (`api()`,
  `searchTools()`, `describeTool()`) are not on QuickPI yet.

- Settings › Models edits a model's `samplingParams` and
  `samplingParamsByThinkingLevel` as JSON text; text that is not an object
  stays local while typing and Save refuses it (`lib/model-sampling-params.ts`,
  and the server checks the same shape in `set_models_config`).
- A fresh composer shows the reasoning level clamped to what the shown model
  offers (`clampThinkingLevel`); a session already started behind the composer
  gets the picked level (or its automatic default) when the model changes.
- Session info shows `Forked from <origin>` when a fork's origin still exists
  and opens it on click.

## Project settings

- Per-project personalization lives in `<data_dir>/state/project-settings.json`, not in
  `session-state.json`, workspace files or a repository: `appearance.name` (display name),
  `appearance.color` (a semantic id from `PROJECT_COLORS`, never raw hex) and space for future
  per-project defaults. `GET /api/project-settings` returns the whole document and
  `PATCH /api/project-settings` merges `appearance` fields atomically with a growing revision.
- On startup legacy `projectNames` from the session UI state move into `appearance.name` and are
  removed from the session state; a name already present in project settings wins.
- Colors are categorical tokens (`--project-red` … `--project-stone`: fifteen ids plus the null
  Default) defined once per theme (light values in `:root`, dark overrides under `html.dark`),
  checked for WCAG AA contrast by `ui/src/app/project-color-contrast.test.mjs`. They are not status
  colors. Both pickers draw a terminal-style 8×2 grid of large filled blocks with a selected check,
  and stored ids from the earlier eight-color set keep their meaning. The client caches the
  document in `localStorage` (`pi-star:project-settings:v1`) for first paint and re-reads it on
  window focus.
- The quick palette is in the sidebar project menu; the full dialog (`ProjectSettingsDialog`,
  lazy-loaded) opens from that menu and from `ProjectContextBar`. Names are colored in the sidebar
  group headers, archived groups, date-list project labels, the project context bar and the project
  pickers.

- `PATCH /api/skills` takes the session `cwd` and edits only files the resource loader
  loads as skills for it (so a skill linked in from another folder can be toggled);
  a read-only file answers `409` with `code: "read_only"`, which the panel renders as
  `skills.readOnly`. Lazy panels: `SettingsPanel`, `DebugPanel` and
  `ProjectTrustDialog` load on demand in `AppShell`, with `SettingsSectionIcon` and
  `DebugPanelBoundary` in their own modules.

Files: `ui/src/components/SettingsPanel.tsx`, `ui/src/components/SettingsUi.tsx`, `ui/src/components/ModelsConfig.tsx`, `ui/src/components/ModelOnboarding.tsx`, `ui/src/lib/model-onboarding.ts`, `ui/src/components/EnabledModelsSection.tsx`, `ui/src/components/ModelContextWindow.tsx`, `ui/src/components/McpConfig.tsx`, `ui/src/components/McpAddServer.tsx`, `ui/src/components/McpSignIn.tsx`, `ui/src/components/OAuthPastePanel.tsx`, `ui/src/components/SkillsConfig.tsx`, `ui/src/components/PluginsConfig.tsx`, `ui/src/components/AgentsConfig.tsx`, `ui/src/components/ProjectTrustDialog.tsx`, `ui/src/components/HttpProxyForm.tsx`, `ui/src/components/TerminalSettings.tsx`, `ui/src/components/SystemPromptPanel.tsx`, `ui/src/components/ToolDefinitionsPanel.tsx`, `ui/src/lib/settings-navigation.ts`, `ui/src/lib/model-catalog.ts`, `ui/src/lib/model-context.ts`, `ui/src/lib/model-discovery.ts`, `ui/src/lib/models-cache.ts`, `ui/src/lib/enabled-models.ts`, `ui/src/lib/mcp-secrets.ts`, `ui/src/lib/mcp-server-display.ts`, `ui/src/lib/mcp-import.ts`, `ui/src/lib/mcp-tool-display.ts`, `ui/src/lib/tool-presets.ts`, `ui/src/lib/draft-store.ts`, `crates/pi-star-codemode/src/lib.rs`, `crates/pi-star-core/src/agent/codemode_tool.rs`, `ui/src/lib/model-sampling-params.ts`, `crates/pi-star/src/routes/settings.rs`, `crates/pi-star-core/src/project_settings.rs`, `crates/pi-star/src/routes/project_settings.rs`, `ui/src/lib/project-settings.ts`, `ui/src/hooks/useProjectSettings.ts`, `ui/src/components/ProjectSettingsDialog.tsx`
