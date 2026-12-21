/**
 * User keybinding overrides: normalization, persistence, conflict detection and
 * reset. Unknown or corrupt entries are ignored, falling back to defaults.
 */

import { canOverrideCommand, buildBindings } from "./defaults";
import { normalizeChord, effectiveChord } from "./keycap";
import { isCommandId, COMMAND_BY_ID } from "./registry";
import type {
  CommandId,
  OverridesMap,
  Platform,
  SetOverrideResult,
  ShortcutPreset,
} from "./types";

export const OVERRIDES_STORAGE_KEY = "pi-star:shortcut-overrides";

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function defaultStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Sanitize a raw overrides object: valid chords, known commands, page-owned
 * commands, and no two commands sharing an effective chord. Later conflicting
 * entries are dropped (first one wins), matching a corrupt-storage fallback.
 */
export function sanitizeOverrides(
  raw: unknown,
  platform: Platform,
  preset: ShortcutPreset,
): OverridesMap {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: OverridesMap = {};

  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isCommandId(id)) continue;
    if (typeof value !== "string") continue;
    const command = COMMAND_BY_ID[id];
    if (!canOverrideCommand(command, platform, preset)) continue;
    const chord = normalizeChord(value);
    if (!chord) continue;
    const effective = effectiveChord(chord, platform);
    if (!effective) continue;
    // Check against defaults plus overrides accepted so far; the command's own
    // current binding (default or earlier override) is not a conflict.
    const conflict = buildBindings(platform, preset, result).some((binding) => (
      binding.command.id !== id && binding.effectiveChord === effective
    ));
    if (conflict) continue;
    result[id] = chord;
  }
  return result;
}

export function loadOverrides(
  platform: Platform,
  preset: ShortcutPreset,
  storage: StorageLike | null = defaultStorage(),
): OverridesMap {
  if (!storage) return {};
  try {
    const raw = storage.getItem(OVERRIDES_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return sanitizeOverrides(parsed, platform, preset);
  } catch {
    return {};
  }
}

export function saveOverrides(overrides: OverridesMap, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    if (Object.keys(overrides).length === 0) storage.removeItem(OVERRIDES_STORAGE_KEY);
    else storage.setItem(OVERRIDES_STORAGE_KEY, JSON.stringify(overrides));
  } catch {
    // Browser storage is best-effort.
  }
}

/**
 * Check whether binding `commandId` to `chord` collides with another command's
 * effective binding on this platform/preset.
 */
export function findConflict(
  commandId: CommandId,
  chord: string,
  overrides: OverridesMap,
  platform: Platform,
  preset: ShortcutPreset,
  excludeCommandId?: CommandId,
): CommandId | null {
  const effective = effectiveChord(chord, platform);
  if (!effective) return null;
  const bindings = buildBindings(platform, preset, overrides);
  for (const binding of bindings) {
    if (binding.command.id === commandId) continue;
    if (excludeCommandId && binding.command.id === excludeCommandId) continue;
    if (binding.effectiveChord === effective) return binding.command.id;
  }
  return null;
}

export function setOverride(
  overrides: OverridesMap,
  commandId: CommandId,
  chord: string,
  platform: Platform,
  preset: ShortcutPreset,
): SetOverrideResult {
  if (!isCommandId(commandId)) return { ok: false, reason: "unknown-command" };
  const command = COMMAND_BY_ID[commandId];
  if (!canOverrideCommand(command, platform, preset)) return { ok: false, reason: "locked" };
  const normalized = normalizeChord(chord);
  if (!normalized) return { ok: false, reason: "invalid-chord" };
  // A conflict with the command's own current binding is not a conflict.
  const conflict = findConflict(commandId, normalized, overrides, platform, preset);
  if (conflict) return { ok: false, reason: "conflict", conflict: { commandId: conflict, chord: normalized } };
  return { ok: true, overrides: { ...overrides, [commandId]: normalized } };
}

export function resetOverride(overrides: OverridesMap, commandId: CommandId): OverridesMap {
  if (!(commandId in overrides)) return overrides;
  const next = { ...overrides };
  delete next[commandId];
  return next;
}

export function resetAllOverrides(): OverridesMap {
  return {};
}

/** Human-readable search text for a chord (both platform keycap and raw form). */
export function chordSearchText(chord: string, keycap: string): string {
  return `${chord} ${keycap}`.toLowerCase();
}
