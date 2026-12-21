"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  buildBindings,
  buildDispatchBindings,
  chordMatchesEvent,
  COMMANDS,
  formatAriaKeyshortcuts,
  formatKeycap,
  isCommandId,
  isNativeLocked,
  loadOverrides,
  resolveKeydown,
  saveOverrides,
  canOverrideCommand,
  setOverride as setOverrideChord,
  type FocusKind,
  type OverridesMap,
} from "@/lib/shortcuts";
import { ShortcutsContext, detectPlatform, detectPreset, isInternalShortcutCommand, type ShortcutCommandView, type ShortcutHandler, type ShortcutsApi } from "./shortcuts-context";
import { CommandPalette } from "@/components/CommandPalette";
import { ShortcutHelp } from "@/components/ShortcutHelp";
import { useI18n } from "@/hooks/useI18n";
import { COMMAND_BY_ID, type CommandId } from "@/lib/shortcuts";

function detectFocusKind(active: HTMLElement | null): FocusKind {
  if (!active) return "other";
  if (active.closest(".xterm")) return "terminal";
  if (active.closest(".cm-editor, .file-text-editor, [data-shortcut-editor]")) return "editor";
  const tag = active.tagName;
  if (tag === "TEXTAREA" || tag === "INPUT") return "input";
  if (active.isContentEditable) return "input";
  if (active.getAttribute("role") === "textbox") return "input";
  return "other";
}

interface HandlerEntry {
  enabled: boolean;
  handler: ShortcutHandler;
}

export function ShortcutProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const platform = useMemo(detectPlatform, []);
  const preset = useMemo(detectPreset, []);
  const [overrides, setOverridesState] = useState<OverridesMap>(() => loadOverrides(platform, preset));
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [modHeld, setModHeld] = useState(false);
  const [tip, setTip] = useState<{ commandId: CommandId; keycap: string } | null>(null);
  const tipTimerRef = useRef<number | null>(null);
  const handlersRef = useRef(new Map<string, HandlerEntry>());

  const bindings = useMemo(() => buildBindings(platform, preset, overrides), [platform, preset, overrides]);
  const dispatchBindings = useMemo(() => buildDispatchBindings(platform, preset, overrides), [platform, preset, overrides]);

  const commands = useMemo<ShortcutCommandView[]>(() => COMMANDS.map((command) => {
    const chords = bindings
      .filter((binding) => !binding.hidden && binding.command.id === command.id)
      .map((binding) => binding.chord);
    return {
      command,
      chords,
      keycaps: chords.map((chord) => formatKeycap(chord, platform, { preset })),
      locked: isNativeLocked(command, platform, preset),
    };
  }), [bindings, platform, preset]);

  const commandsById = useMemo(() => new Map(commands.map((view) => [view.command.id, view])), [commands]);

  const hasHandler = useCallback((commandId: string) => (
    isInternalShortcutCommand(commandId as never) || handlersRef.current.has(commandId)
  ), []);

  const isEnabled = useCallback((commandId: string) => {
    if (isInternalShortcutCommand(commandId as never)) return true;
    return handlersRef.current.get(commandId)?.enabled ?? false;
  }, []);

  const run = useCallback((commandId: string) => {
    if (commandId === "command.palette") {
      setHelpOpen(false);
      setPaletteOpen(true);
      return true;
    }
    if (commandId === "help.shortcuts") {
      setPaletteOpen(false);
      setHelpOpen(true);
      return true;
    }
    const entry = handlersRef.current.get(commandId);
    if (!entry || !entry.enabled) return false;
    entry.handler(null, commandId as never);
    return true;
  }, []);
  const runRef = useRef(run);
  runRef.current = run;

  const setOverride = useCallback((commandId: string, chord: string) => {
    const result = setOverrideChord(overrides, commandId as never, chord, platform, preset);
    if (result.ok) {
      setOverridesState(result.overrides);
      saveOverrides(result.overrides);
    }
    return result;
  }, [overrides, platform, preset]);

  const resetOverride = useCallback((commandId: string) => {
    setOverridesState((current) => {
      const next = { ...current };
      delete next[commandId];
      saveOverrides(next);
      return next;
    });
  }, []);

  const resetAllOverrides = useCallback(() => {
    setOverridesState({});
    saveOverrides({});
  }, []);

  const showShortcutTip = useCallback((commandId: CommandId) => {
    if (typeof window === "undefined") return;
    // Touch devices have no keyboard: never show keyboard tips there.
    if (window.matchMedia?.("(pointer: coarse)").matches) return;
    const keycap = commandsById.get(commandId)?.keycaps[0];
    if (!keycap) return;
    const seenKey = "pi-star:shortcut-tips-seen";
    try {
      const seen = new Set<string>(JSON.parse(window.localStorage.getItem(seenKey) ?? "[]") as string[]);
      if (seen.has(commandId)) return;
      seen.add(commandId);
      window.localStorage.setItem(seenKey, JSON.stringify([...seen]));
    } catch {
      // Storage is best-effort; still show the tip once in this session.
    }
    if (tipTimerRef.current !== null) window.clearTimeout(tipTimerRef.current);
    setTip({ commandId, keycap });
    tipTimerRef.current = window.setTimeout(() => {
      setTip(null);
      tipTimerRef.current = null;
    }, 4500);
  }, [commandsById]);

  useEffect(() => () => {
    if (tipTimerRef.current !== null) window.clearTimeout(tipTimerRef.current);
  }, []);

  // Holding the platform primary modifier reveals keycap badges on key controls.
  useEffect(() => {
    if (preset !== "desktop" || typeof window === "undefined") return;
    const modKey = platform === "macos" ? "Meta" : "Control";
    let timer: number | null = null;
    let held = false;
    const clear = () => {
      if (timer !== null) { window.clearTimeout(timer); timer = null; }
      if (held) { held = false; setModHeld(false); }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === modKey && !event.repeat) {
        if (timer === null && !held) {
          timer = window.setTimeout(() => {
            timer = null;
            held = true;
            setModHeld(true);
          }, 400);
        }
        return;
      }
      if (event.key !== "Shift" && event.key !== "Alt" && event.key !== "Control" && event.key !== "Meta") clear();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === modKey) clear();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", clear);
    return () => {
      clear();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", clear);
    };
  }, [platform, preset]);

  const api = useMemo<ShortcutsApi>(() => ({
    platform,
    preset,
    bindings,
    overrides,
    commands,
    modHeld,
    visibleChords: (commandId) => commandsById.get(commandId)?.chords ?? [],
    keycap: (commandId) => (commandsById.get(commandId)?.keycaps ?? []).join(" / "),
    ariaKeyShortcuts: (commandId) => {
      const chord = commandsById.get(commandId)?.chords[0];
      return chord ? formatAriaKeyshortcuts(chord, platform) : "";
    },
    isLocked: (commandId) => commandsById.get(commandId)?.locked ?? false,
    canOverride: (commandId) => {
      const command = commandsById.get(commandId)?.command;
      return command ? canOverrideCommand(command, platform, preset) : false;
    },
    hasHandler,
    isEnabled,
    matches: (commandId, event) => {
      const chord = commandsById.get(commandId)?.chords[0];
      if (!chord) return false;
      return dispatchBindings.some((binding) => (
        binding.command.id === commandId && !binding.hidden
        && chordMatchesEvent(binding.chord, event, platform)
      ));
    },
    run,
    setOverride,
    resetOverride,
    resetAllOverrides,
    openCommandPalette: () => {
      setHelpOpen(false);
      setPaletteOpen(true);
    },
    openShortcutHelp: () => {
      setPaletteOpen(false);
      setHelpOpen(true);
    },
    showShortcutTip,
    _register: (commandId, entry) => {
      handlersRef.current.set(commandId, entry);
      return () => {
        if (handlersRef.current.get(commandId) === entry) handlersRef.current.delete(commandId);
      };
    },
  }), [
    platform, preset, bindings, dispatchBindings, overrides, commands, commandsById,
    hasHandler, isEnabled, run, setOverride, resetOverride, resetAllOverrides,
    modHeld, showShortcutTip,
  ]);

  // Single window-level keydown listener for the page dispatcher.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const activeElement = document.activeElement as HTMLElement | null;
      const focusKind = detectFocusKind(activeElement);
      const modalOpen = document.querySelector("[aria-modal='true']") !== null;
      const menuOpen = document.querySelector("[role='menu']") !== null;
      const result = resolveKeydown({
        event: {
          key: event.key,
          code: event.code,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
          isComposing: event.isComposing,
          keyCode: event.keyCode,
          repeat: event.repeat,
          defaultPrevented: event.defaultPrevented,
        },
        platform,
        bindings: dispatchBindings,
        context: {
          focusKind,
          modalOpen,
          menuOpen,
          defaultPrevented: event.defaultPrevented,
        },
        availability: {
          hasHandler: (id) => isInternalShortcutCommand(id) || handlersRef.current.has(id as string),
          isEnabled: (id) => (
            isInternalShortcutCommand(id) ? true : (handlersRef.current.get(id as string)?.enabled ?? false)
          ),
        },
      });
      if (result.status !== "matched") return;
      event.preventDefault();
      const commandId = result.command.id;
      if (isInternalShortcutCommand(commandId)) {
        runRef.current(commandId);
        return;
      }
      const entry = handlersRef.current.get(commandId);
      entry?.handler(event, commandId);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [platform, dispatchBindings]);

  // Native macOS menu bridge: only a command id crosses the boundary.
  useEffect(() => {
    const onNativeCommand = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string } | string>).detail;
      const id = typeof detail === "string" ? detail : detail?.id;
      if (typeof id !== "string" || !isCommandId(id)) return;
      runRef.current(id);
    };
    window.addEventListener("pi-star:command", onNativeCommand);
    return () => window.removeEventListener("pi-star:command", onNativeCommand);
  }, []);

  return (
    <ShortcutsContext.Provider value={api}>
      {children}
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <ShortcutHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
      {tip && (
        <div className="shortcut-tip-toast" role="status">
          <span>
            {t("shortcuts.tip", {
              action: t(COMMAND_BY_ID[tip.commandId].labelKey),
              keycap: tip.keycap,
            })}
          </span>
          <button
            type="button"
            className="shortcut-tip-close"
            aria-label={t("i18n.close")}
            onClick={() => setTip(null)}
          >×</button>
        </div>
      )}
    </ShortcutsContext.Provider>
  );
}

