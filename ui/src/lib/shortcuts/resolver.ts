/**
 * Pure resolver: keydown snapshot + context + bindings → matched command or a
 * documented skip reason. The React dispatcher only performs the side effect.
 */

import { parseChord } from "./keycap";
import { chordMatchesEvent, chordUsesMeta, isImeEvent } from "./match";
import type {
  CommandDefinition,
  KeyEventLike,
  Platform,
  ResolveResult,
  ResolvedBinding,
  ShortcutAvailability,
  ShortcutContext,
  TerminalPolicy,
} from "./types";

export interface ResolveInput {
  event: KeyEventLike;
  platform: Platform;
  bindings: readonly ResolvedBinding[];
  context: ShortcutContext;
  availability: ShortcutAvailability;
  /** True when the platform has a macOS native menu that owns locked commands. */
  nativeMenu?: boolean;
}

function terminalBlock(
  command: CommandDefinition,
  binding: ResolvedBinding,
  platform: Platform,
  event: KeyEventLike,
  policy: TerminalPolicy,
): ResolveResult | null {
  if (policy === "allow") return null;
  if (policy === "block") {
    return { status: "skipped", reason: "blocked-by-terminal", command, binding };
  }
  // mod-only: macOS Command works in xterm; Windows/Linux Ctrl belongs to the
  // PTY — except function-key chords such as Ctrl+F4, which no shell binds.
  if (platform === "macos" && chordUsesMeta(binding.chord, platform)) {
    // Modifier expectations were already checked by chordMatchesEvent.
    return null;
  }
  const parsed = parseChord(binding.chord);
  if (parsed && /^F([1-9]|1[0-2])$/.test(parsed.key)) return null;
  void event;
  return { status: "skipped", reason: "blocked-by-terminal-ctrl", command, binding };
}

function hasCommandModifier(event: KeyEventLike): boolean {
  return event.ctrlKey || event.metaKey || event.altKey;
}

/** Find the first binding matching the event, preferring visible over hidden. */
function findBinding(
  event: KeyEventLike,
  platform: Platform,
  bindings: readonly ResolvedBinding[],
): ResolvedBinding | null {
  let hidden: ResolvedBinding | null = null;
  for (const binding of bindings) {
    if (!chordMatchesEvent(binding.chord, event, platform)) continue;
    if (!binding.hidden) return binding;
    hidden ??= binding;
  }
  return hidden;
}

export function resolveKeydown(input: ResolveInput): ResolveResult {
  const { event, platform, bindings, context, availability } = input;
  if (isImeEvent(event)) return { status: "skipped", reason: "ime" };
  if (event.defaultPrevented || context.defaultPrevented) {
    return { status: "skipped", reason: "default-prevented" };
  }
  if (context.modalOpen || context.menuOpen) {
    return { status: "skipped", reason: "modal-or-menu" };
  }

  const binding = findBinding(event, platform, bindings);
  if (!binding) return { status: "none" };
  const { command } = binding;

  if (context.focusKind === "terminal") {
    const blocked = terminalBlock(command, binding, platform, event, command.terminalPolicy);
    if (blocked) return blocked;
  }

  if (context.focusKind === "input") {
    // Single-key bindings never fire from a text field; modifier commands pass
    // unless the command explicitly opts out (help).
    if (!hasCommandModifier(event) || command.allowInInput === false) {
      return { status: "skipped", reason: "blocked-by-input", command, binding };
    }
  }
  if (context.focusKind === "editor") {
    if (!hasCommandModifier(event) || command.allowInEditor === false) {
      return { status: "skipped", reason: "blocked-by-editor", command, binding };
    }
  }

  if (event.repeat && command.repeat !== true) {
    return { status: "skipped", reason: "repeat", command, binding };
  }

  if (command.local) {
    // Local commands are handled inside their component; the global dispatcher
    // must not preventDefault or run a second handler.
    return { status: "none" };
  }

  if (!availability.hasHandler(command.id)) {
    return { status: "skipped", reason: "no-handler", command, binding };
  }
  if (!availability.isEnabled(command.id)) {
    return { status: "skipped", reason: "disabled", command, binding };
  }
  return { status: "matched", command, binding };
}
