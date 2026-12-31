/**
 * Platform presets and binding resolution.
 *
 * Desktop uses native `Mod` bindings; browser mode keeps only web-safe keys
 * (`Ctrl+Alt+N` new session, `Esc`, and the composer/editor keys that already
 * existed in the browser). Hidden aliases still match but never appear in
 * menus, help, settings or docs.
 */

import { effectiveChord, normalizeChord } from "./keycap";
import { COMMAND_BY_ID, COMMANDS } from "./registry";
import type {
  CommandDefinition,
  CommandId,
  OverridesMap,
  Platform,
  ResolvedBinding,
  ShortcutPreset,
} from "./types";

interface DefaultBindingSpec {
  /** macOS desktop chords. */
  desktopMac?: string[];
  /** Windows/Linux desktop chords. */
  desktopOther?: string[];
  /** Desktop fallback when neither platform-specific list is set. */
  desktop?: string[];
  /** Browser-mode chords (web-safe only). */
  web?: string[];
  /** Hidden compatibility aliases (matched but not shown). */
  desktopHidden?: string[];
  desktopMacHidden?: string[];
  webHidden?: string[];
}

/** One place for every default chord; docs and tests read this table. */
export const DEFAULT_BINDING_SPECS: Readonly<Record<CommandId, DefaultBindingSpec>> = {
  "session.new": {
    desktop: ["Mod+N"],
    desktopHidden: ["Ctrl+Alt+N"],
    web: ["Ctrl+Alt+N"],
  },
  "project.open": { desktop: ["Mod+O"] },
  "quick.open": { desktop: ["Mod+P"] },
  "command.palette": { desktop: ["Mod+Shift+P"] },
  "settings.open": { desktop: ["Mod+,"] },
  "view.chat": { desktop: ["Mod+1"] },
  "view.trace": { desktop: ["Mod+2"] },
  "view.code": { desktop: ["Mod+3"] },
  "view.git": { desktop: ["Mod+4"] },
  "view.terminal": { desktop: ["Mod+5"] },
  "view.preview": { desktop: ["Mod+6"] },
  "preview.capture": { desktop: ["Mod+Shift+S"], web: [] },
  "sidebar.toggle": { desktop: ["Mod+B"] },
  "dock.toggle": { desktop: ["Mod+Shift+B"] },
  "tabs.next": { desktop: ["Ctrl+Tab"], web: [] },
  "tabs.prev": { desktop: ["Ctrl+Shift+Tab"], web: [] },
  "tab.new": { desktop: ["Mod+T"] },
  "tab.close": {
    desktopMac: ["Mod+W"],
    desktopOther: ["Mod+W", "Ctrl+F4"],
  },
  "tab.reopen": { desktop: ["Mod+Shift+T"] },
  "window.close": {
    desktopMac: ["Mod+Shift+W"],
    desktopOther: ["Ctrl+Shift+W"],
  },
  "find.inView": { desktop: ["Mod+F"] },
  "focus.next": { desktop: ["F6"], web: [] },
  "focus.prev": { desktop: ["Shift+F6"], web: [] },
  "chat.abort": { desktop: ["Escape"], web: ["Escape"] },
  "help.shortcuts": { desktop: ["Mod+/"] },
  "editor.save": { desktop: ["Mod+S"], web: ["Mod+S"] },
  "editor.mentionLines": { desktop: ["Mod+I"], web: ["Mod+I"] },
  "quote.selection": { desktop: ["Q"], web: ["Q"] },
  "app.quit": { desktopMac: ["Mod+Q"], desktopOther: ["Alt+F4"] },
};

function visibleChords(commandId: CommandId, platform: Platform, preset: ShortcutPreset): string[] {
  const spec = DEFAULT_BINDING_SPECS[commandId];
  if (!spec) return [];
  if (preset === "web") return spec.web ?? [];
  if (platform === "macos") return spec.desktopMac ?? spec.desktop ?? [];
  return spec.desktopOther ?? spec.desktop ?? [];
}

function hiddenChords(commandId: CommandId, platform: Platform, preset: ShortcutPreset): string[] {
  const spec = DEFAULT_BINDING_SPECS[commandId];
  if (!spec) return [];
  if (preset === "web") return spec.webHidden ?? [];
  if (platform === "macos") return spec.desktopMacHidden ?? spec.desktopHidden ?? [];
  return spec.desktopHidden ?? [];
}

/** Whether the command's accelerator belongs to the macOS native menu and cannot be edited. */
export function isNativeLocked(
  command: CommandDefinition | CommandId,
  platform: Platform,
  preset: ShortcutPreset,
): boolean {
  const def = typeof command === "string" ? COMMAND_BY_ID[command] : command;
  if (!def) return false;
  return preset === "desktop" && platform === "macos" && def.nativeOwned === true;
}

/** Whether a user may override this command's binding. */
export function canOverrideCommand(
  command: CommandDefinition | CommandId,
  platform: Platform,
  preset: ShortcutPreset,
): boolean {
  return !isNativeLocked(command, platform, preset);
}

function makeBinding(
  command: CommandDefinition,
  chord: string,
  platform: Platform,
  source: "default" | "override",
  hidden: boolean,
): ResolvedBinding | null {
  const effective = effectiveChord(chord, platform);
  if (!effective) return null;
  return { command, chord, effectiveChord: effective, source, hidden };
}

/** All bindings for UI/help/docs (including hidden aliases, marked hidden). */
export function buildBindings(
  platform: Platform,
  preset: ShortcutPreset,
  overrides: OverridesMap = {},
): ResolvedBinding[] {
  const bindings: ResolvedBinding[] = [];
  for (const command of COMMANDS) {
    const hidden = hiddenChords(command.id, platform, preset);
    const defaults = visibleChords(command.id, platform, preset);
    const locked = isNativeLocked(command, platform, preset);
    const override = !locked && typeof overrides[command.id] === "string"
      ? normalizeChord(overrides[command.id])
      : null;

    if (override) {
      const binding = makeBinding(command, override, platform, "override", false);
      if (binding) bindings.push(binding);
    } else {
      for (const chord of defaults) {
        const binding = makeBinding(command, chord, platform, "default", false);
        if (binding) bindings.push(binding);
      }
    }
    for (const chord of hidden) {
      const binding = makeBinding(command, chord, platform, "default", true);
      if (binding) bindings.push(binding);
    }
  }
  return bindings;
}

/**
 * Bindings the page dispatcher actually listens for. On macOS desktop the
 * native menu owns its accelerators, so those commands are dispatched only by
 * the menu bridge (single owner, no double fire).
 */
export function buildDispatchBindings(
  platform: Platform,
  preset: ShortcutPreset,
  overrides: OverridesMap = {},
): ResolvedBinding[] {
  return buildBindings(platform, preset, overrides).filter((binding) => (
    !isNativeLocked(binding.command, platform, preset)
  ));
}

/** Visible binding (first non-hidden) for one command, or null. */
export function visibleBindingFor(
  bindings: readonly ResolvedBinding[],
  commandId: CommandId,
): ResolvedBinding | null {
  return bindings.find((binding) => !binding.hidden && binding.command.id === commandId) ?? null;
}

/** Visible keycaps for one command (used in menus/tooltips/settings). */
export function visibleChordsFor(
  commandId: CommandId,
  platform: Platform,
  preset: ShortcutPreset,
  overrides: OverridesMap = {},
): string[] {
  const bindings = buildBindings(platform, preset, overrides);
  return bindings
    .filter((binding) => !binding.hidden && binding.command.id === commandId)
    .map((binding) => binding.chord);
}
