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
- General views divide their settings into flat sections (`.settings-general-section`,
  32px gaps) whose heading sits above a full-width hairline rule with generous
  space below, rather than boxed cards; General › Chat splits default reasoning,
  replies and input, queue modes, notices and browser notifications into separate
  sections.
- The sidebar footer carries **Models** and **Settings** only; Skills, Agents,
  Plugins and MCP are section tabs inside Settings. The plain **Settings** button
  opens **General**, the Models button opens Models, and a shortcut such as
  `/mcp` opens MCP. A phone's plain button opens the list of sections instead.
- `openSettingsSection(section, { modelsView: "add" })` is a one-shot landing
  target passed from `AppShell` to `SettingsPanel` to `ModelsConfig`: the
  onboarding button uses it to open Settings › Models directly on **Add model
  service**, while every ordinary Models entry omits the option and opens the
  connected-services overview. Model onboarding itself never requests
  `/api/auth/providers` or renders auth controls; closing Settings still bumps
  `modelsRefreshKey` to restore the composer or project prompt.
- Escape and the close button close the sheet. Clicking the backdrop does not:
  an accidental outside click must not drop the open section or a draft. A dialog
  above Settings takes Escape first (capture phase, marked handled), so one
  Escape closes one thing. Models' add view captures
  Escape in the capture phase to step back one state (auth/connecting/error →
  choose, all-services → recommended, choose → overview), leaving the empty
  overview root and detail/advanced views to let Settings handle it.
- **Browser notification switches** live under Settings › General › Chat
  (`lib/notification-preferences.ts`, `hooks/useNotificationPreferences.ts`):
  a master switch and separate Turn completion / Needs input switches, all on by
  default and stored per browser in `localStorage`. Page notifications check them
  before showing anything or requesting permission, and the master off disables
  the kind switches; they do not affect the completion sound, favicon badge,
  sidebar unread dots or any server-side push (pi-star has no push service).
- The version line at the bottom of the sidebar reads `GET /api/health` when the
  sheet opens: `version` is the binary that answered, `piVersion` the pi it found
  on disk (`null` for a system `pi`). `lib/build-versions.ts` holds the bundle's
  own constants as the first-render fallback — never as the answer, since Vite
  injects them once at build or dev-server start and a long-lived dev server would
  otherwise report the numbers it booted with.

## Models and providers

- The model catalog is read from the server and cached; "refresh catalog" asks
  again and says what moved, so a stale panel never hides a provider's models.
  Opening the Models panel renders the cached models.json and model snapshot
  immediately and does not start or wait for a provider-list refresh; a
  background refresh started by the app lifecycle updates the panel in place
  when it completes.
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
- Provider usage panels query once automatically when their connected provider detail opens (keeping any cached snapshot visible while loading); cloud usage is never polled while closed or unconfigured.
- **Connected-services overview** is the default Models screen: cards show the
  provider icon, name, access type (subscription / API key / local / custom),
  available / disabled / unresolved status with text (zero enabled models is
  disabled), enabled/total model counts, the default-model badge and **Manage**;
  the per-card enable-all switch is omitted because Manage edits individual
  models. Services holding the default sort first, then the current region's
  catalog priority and localized name. An empty overview renders the three-path
  add entry directly, and the old tree editor stays one step away behind
  **Advanced editor** with its save/discard semantics unchanged.
- `GET /api/models` answers from a snapshot cached until `settings.json`,
  `models.json`, `auth.json` or `models-store.json` changes (writes also
  invalidate it); scoped and all-model views share one parse, and plain JSON
  files take a fast parse path before the JSONC comment stripper.
- A custom provider in `models.json` that names its own endpoint and model list
  is authoritative for those model ids: a refreshed `models-store.json` entry
  may still supply metadata for matching ids, but its extra fetched models do
  not pad the provider, the overview count or the model selector. Built-in
  providers keep their refreshed catalog with `models.json` overrides applied.
- **One add flow.** **Add model service** replaces the modal provider picker:
  Recommended / Local / Custom segments, explicit Login and API key buttons on
  cards (never a whole-card click): unconnected actions share one soft-accent
  style whether a card offers one or two, while connected cards use the quieter
  light action. The Recommended segment renders three titled
  sections — Recommended, Common and All — with the recommended section capped at
  eight cards. Connected providers stay in their normal tier with a
  **Connected · Manage** action instead of a separate Connected section. The segment tabs and a search field share one toolbar above the
  scrolling body, so neither scrolls away; search covers every provider,
  including unknown ones grouped as extended, and nothing is filtered out by
  region. The All section previews three cards plus a trailing **Show all** card,
  which reveals every remaining service without moving or re-sorting the cards
  already on screen. Region preference (`auto` / `cn` / `intl`) is stored locally and
  `auto` derives only from the interface language (简体中文 → Mainland China,
  otherwise International), never from IP, timezone or network. Runtime strings
  in the catalog and flow come from `Record<X, MessageKey>` maps.
- **Connect-and-use orchestration** (`lib/model-setup.ts`) runs after the
  credential or provider entry is saved: bounded-timeout catalog refresh /
  discovery (failure is a retryable warning, never a rejected credential), then
  read `/api/models/enabled` and enable only this provider when the current
  `enabledModels` scope hides all of its models, then read `/api/models` and set
  a deterministic default (catalog-recommended enabled model first, else the
  first enabled model) only when no default exists. Existing defaults and other
  providers' scopes are never touched. The summary reports counts/default and
  offers **Start using** (closes Settings and refreshes via `modelsRefreshKey`)
  and **View models**; discovery failure adds Retry and manual model entry.
- **Local runtimes.** Opening Local probes `POST /api/local-providers/probe`
  once: fixed loopback presets only (Ollama 11434, LM Studio 1234, vLLM 8000,
  SGLang 30000 and shared 8080 for llama.cpp/LocalAI/OpenAI-compatible),
  concurrent with about 1s per item and 3s total, read-only GET, no
  credentials, no arbitrary host and no LAN/port scan; it never installs,
  starts or downloads anything and results stay in memory and abort on leaving.
  Discovered services connect with `openai-completions` and no key; the same
  normalized Base URL merges and preserves existing models/fields, and a taken
  id gets a numeric suffix. The manual address field is always available,
  validates http/https URLs, labels non-loopback addresses and warns on plain
  HTTP while still connecting through the same single-provider route.
- **Custom endpoints** use progressive disclosure: name (optional, defaults to
  a unique hostname), API format, Base URL and optional API key are visible;
  environment-variable/command entry, custom headers, DeepSeek compatibility,
  session affinity headers (for Command Code-style per-conversation routing;
  both engines also send CommandCode's required `CommandCode-Session-Id`
  header on every CommandCode request, using the session id in the standard
  engine and the provider's request session id in QuickPI),
  context override, sampling parameters and manual model rows sit in collapsed
  sections. **Connect and fetch models** discovers first, then writes through
  the atomic single-provider route; discovery returning nothing allows adding
  model rows manually without losing input. Inline validation and sanitized
  errors keep what was typed, and the same Base URL plus API format reuses the
  existing provider. The provider detail keeps the same session affinity switch
  for providers already written to `models.json`, and both the advanced editor
  and a provider/model detail opened from the overview show the same Save and
  Discard footer whenever that `models.json` draft changes.
- A provider entry that only overrides managed models — `modelOverrides`,
  `imageModelOverrides` or `classifierModelOverrides` — is accepted as a valid
  `models.json` provider (`model-provider-check.ts`) and preserved by the models
  overview and editor, matching pi 1.11's rules.
- **Single-provider writes.** `POST /api/models-config/connect` takes one
  provider description and merges it under the existing `models.json` write
  lock by id or normalized Base URL, appending only missing models while
  preserving existing fields, context overrides and user edits, reusing the
  existing entry validation (including keyless local entries) and atomic file
  replacement. The full-file `PUT /api/models-config`, discovery route and
  advanced editor keep their existing behavior.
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
- A standalone top-level extension (not in a package) is listed in the
  Extensions group and has its own switch plus Reload session. The route writes
  the scope's settings `extensions` override (`+relative-path` / `-relative-path`),
  replacing earlier `!`/`+`/`-` overrides of that pattern while keeping plain
  entries; only a path the scope's resolver lists is accepted, and a project
  extension needs project trust. QuickPI does not execute TS extensions, so the
  switch affects the standard RPC engine.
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
- Range controls (font weights, chat size/width and terminal typography) use
  `components/SettingsRange.tsx`, which exposes the filled portion as
  `--settings-range-progress`; `settings.css` draws a thin neutral rail, accent
  filled range and small ringed thumb (WebKit and Firefox pseudo-elements) rather
  than the browser's native accent-colour slider.
- Settings styles are `.settings-*` / `.config-*` in `app/settings.css`; the
  shared blocks (`SettingsUi`) are the only place a row, switch or detail grid is
  defined. New Models/add-flow styles use only palette tokens (no literal
  colours or readable 9–11px text), status tokens with text labels, visible
  focus rings, live status/alert announcements, loading skeletons, ≥44px touch
  targets, single-column narrow layouts and vertically stacked summary actions.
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

Files: `ui/src/components/SettingsPanel.tsx`, `ui/src/components/SettingsUi.tsx`, `ui/src/components/ModelsConfig.tsx`, `ui/src/components/ModelsOverview.tsx`, `ui/src/components/AddModelService.tsx`, `ui/src/components/ModelAuthPanels.tsx`, `ui/src/components/ModelLocalProviders.tsx`, `ui/src/components/ModelCustomEndpoint.tsx`, `ui/src/components/ModelFormFields.tsx`, `ui/src/components/ModelRegionSelect.tsx`, `ui/src/components/ModelOnboarding.tsx`, `ui/src/components/AppShell.tsx`, `ui/src/components/ChatWindow.tsx`, `ui/src/lib/model-onboarding.ts`, `ui/src/lib/settings-navigation.ts`, `ui/src/lib/provider-catalog.ts`, `ui/src/lib/model-add-flow.ts`, `ui/src/lib/model-setup.ts`, `ui/src/lib/model-overview.ts`, `ui/src/lib/local-providers.ts`, `ui/src/lib/custom-endpoint.ts`, `ui/src/lib/provider-endpoint.ts`, `ui/src/lib/model-connect-api.ts`, `ui/src/app/settings.css`, `ui/src/lib/i18n/messages/en.ts`, `ui/src/lib/i18n/messages/zh-CN.ts`, `ui/src/lib/i18n/messages/zh-TW.ts`, `ui/src/lib/i18n/messages/ko.ts`, `ui/src/lib/i18n/messages/ru.ts`, `ui/src/components/EnabledModelsSection.tsx`, `ui/src/components/ModelContextWindow.tsx`, `ui/src/components/McpConfig.tsx`, `ui/src/components/McpAddServer.tsx`, `ui/src/components/McpSignIn.tsx`, `ui/src/components/OAuthPastePanel.tsx`, `ui/src/components/SkillsConfig.tsx`, `ui/src/components/PluginsConfig.tsx`, `ui/src/components/AgentsConfig.tsx`, `ui/src/components/ProjectTrustDialog.tsx`, `ui/src/components/HttpProxyForm.tsx`, `ui/src/hooks/useNotificationPreferences.ts`, `ui/src/lib/notification-preferences.ts`, `ui/src/lib/model-provider-check.ts`, `ui/src/components/TerminalSettings.tsx`, `ui/src/components/SystemPromptPanel.tsx`, `ui/src/components/ToolDefinitionsPanel.tsx`, `ui/src/lib/model-catalog.ts`, `ui/src/lib/model-context.ts`, `ui/src/lib/model-discovery.ts`, `ui/src/lib/models-cache.ts`, `ui/src/lib/enabled-models.ts`, `ui/src/lib/mcp-secrets.ts`, `ui/src/lib/mcp-server-display.ts`, `ui/src/lib/mcp-import.ts`, `ui/src/lib/mcp-tool-display.ts`, `ui/src/lib/tool-presets.ts`, `ui/src/lib/draft-store.ts`, `ui/src/lib/model-sampling-params.ts`, `crates/pi-star-codemode/src/lib.rs`, `crates/pi-star-core/src/agent/codemode_tool.rs`, `crates/pi-star/src/routes/settings.rs`, `crates/pi-star/src/routes/local_providers.rs`, `crates/pi-star/src/routes/mod.rs`, `crates/pi-star/src/app.rs`, `crates/pi-star/src/integration_tests.rs`, `crates/pi-star-core/src/project_settings.rs`, `crates/pi-star/src/routes/project_settings.rs`, `ui/src/lib/project-settings.ts`, `ui/src/hooks/useProjectSettings.ts`, `ui/src/components/ProjectSettingsDialog.tsx`
