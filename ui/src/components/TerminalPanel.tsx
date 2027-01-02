"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { terminalFontSize, useChatAppearance } from "@/hooks/useChatAppearance";
import { useI18n } from "@/hooks/useI18n";
import { useFontPreferences } from "@/hooks/useFontPreferences";
import { useTerminalAppearance } from "@/hooks/useTerminalAppearance";
import { useTerminalTheme } from "@/hooks/useTerminalTheme";
import { useContextMenu } from "@/hooks/useContextMenu.js";
import { copyText } from "@/lib/clipboard";
import {
  resolveTerminalFontSize,
  resolveTerminalFontWeight,
  terminalFontStack,
} from "@/lib/terminal-appearance";
import { createTerminalWriter, TerminalRequestError, terminalRequest } from "@/lib/terminal-client";
import { subscribe } from "@/lib/stream-bus";
import { forgetTerminalOutput, reportTerminalOutput } from "@/lib/preview-urls";
import {
  applyTerminalModifiers,
  NO_TERMINAL_MODIFIERS,
  terminalExtraKeySequence,
  type TerminalExtraKey,
  type TerminalModifier,
  type TerminalModifiers,
} from "@/lib/terminal-extra-keys";
import type { TerminalEvent } from "@/lib/terminal-manager";
import { attachTouchPaste, canReadClipboard, keepPasteOutOfTextarea } from "@/lib/terminal-touch-paste";
import { TerminalExtraKeys, useTerminalExtraKeysVisible } from "./TerminalExtraKeys";
import type { TerminalTab } from "./terminal-tab-state";

export type TerminalStatus = "connecting" | "ready" | "exited" | "error";

interface Props {
  tab: TerminalTab;
  active: boolean;
  onClosed: () => void;
  onCloseError: () => void;
  /** The saved shell no longer exists; the parent recreates it in the same cwd. */
  onExpired: () => void;
  /** The shell changed directory (OSC 7 or the server's cwd watcher). */
  onCwdChange?: (cwd: string) => void;
  /** Fall back here when a restored cwd no longer exists. */
  fallbackCwd?: string | null;
  /** The replacement shell was created; later remounts should reattach. */
  onStarted?: () => void;
  /** Mark this pane active when something inside it is pressed. */
  onActivate?: () => void;
  /** The connection state, for the dot on the tab that owns this pane. */
  onStatusChange?: (status: TerminalStatus) => void;
  /** The shell process ended; 0 is a deliberate `exit`. */
  onExit?: (exitCode: number) => void;
  /** Extra mobile keys belong to the active pane only. */
  showExtraKeys?: boolean;
  /** Per-pane controls drawn over the terminal, in its own theme. */
  actions?: ReactNode;
  /** Restart the shell behind this pane (the pane's toolbar does this too). */
  onRestart?: () => void;
  /** Close this pane; absent for the last pane. */
  onClosePane?: () => void;
  canClosePane?: boolean;
  /** A project task's command line, written once to the shell this pane starts. */
  initialCommand?: string;
  /** The command has been written; the parent must not send it again. */
  onInitialCommandSent?: () => void;
}

export function TerminalPanel({
  tab,
  active,
  onClosed,
  onCloseError,
  onExpired,
  onCwdChange,
  fallbackCwd,
  onStarted,
  onActivate,
  onStatusChange,
  onExit,
  showExtraKeys: extraKeysEnabled = true,
  actions,
  onRestart,
  onClosePane,
  canClosePane = false,
  initialCommand,
  onInitialCommandSent,
}: Props) {
  const { t } = useI18n();
  const menu = useContextMenu();
  const { id, cwd, restored } = tab;
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const startRef = useRef<Promise<void>>(Promise.resolve());
  const writerRef = useRef<ReturnType<typeof createTerminalWriter> | null>(null);
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;
  const callbacksRef = useRef({ onClosed, onCloseError, onExpired, onCwdChange, onStarted, onStatusChange, onExit, onInitialCommandSent });
  callbacksRef.current = { onClosed, onCloseError, onExpired, onCwdChange, onStarted, onStatusChange, onExit, onInitialCommandSent };
  // A task's command belongs to the shell this pane creates, not to the render
  // that created it: reading it from a ref keeps the terminal from restarting
  // when the parent clears it.
  const initialCommandRef = useRef(initialCommand);
  const [status, setStatus] = useState<TerminalStatus>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [reconnectKey, setReconnectKey] = useState(0);
  const [modifiers, setModifiers] = useState<TerminalModifiers>(NO_TERMINAL_MODIFIERS);
  const modifiersRef = useRef(modifiers);
  const activeRef = useRef(active);
  activeRef.current = active;
  // Always call the hook: `extraKeysEnabled` only decides whether the keys
  // render, never whether this component calls a hook.
  const extraKeysVisible = useTerminalExtraKeysVisible();
  const showExtraKeys = extraKeysEnabled && extraKeysVisible;
  const preset = useTerminalTheme();
  const appearance = useTerminalAppearance();
  const fontPreferences = useFontPreferences();
  const chatFontSize = useChatAppearance().fontSize;
  const fontSize = resolveTerminalFontSize(appearance.fontSize, terminalFontSize(chatFontSize));
  const fontWeight = resolveTerminalFontWeight(appearance.fontWeight, fontPreferences.monoWeight);
  const fontFamily = terminalFontStack(appearance.font, appearance.customFont);
  const appearanceRef = useRef(appearance);
  appearanceRef.current = appearance;
  const presetRef = useRef(preset);
  presetRef.current = preset;
  const fontSizeRef = useRef(fontSize);
  fontSizeRef.current = fontSize;
  const fontWeightRef = useRef(fontWeight);
  fontWeightRef.current = fontWeight;
  const fontFamilyRef = useRef(fontFamily);
  fontFamilyRef.current = fontFamily;
  const refitRef = useRef<() => void>(() => {});

  useEffect(() => {
    callbacksRef.current.onStatusChange?.(status);
  }, [status]);

  const consumeModifiers = useCallback(() => {
    const current = modifiersRef.current;
    if (current.ctrl || current.alt) {
      modifiersRef.current = NO_TERMINAL_MODIFIERS;
      setModifiers(NO_TERMINAL_MODIFIERS);
    }
    return current;
  }, []);
  const sendExtraKey = (key: TerminalExtraKey) => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    const sequence = terminalExtraKeySequence(key, consumeModifiers(), terminal.modes.applicationCursorKeysMode);
    terminal.input(sequence, true);
  };
  const toggleModifier = (modifier: TerminalModifier) => {
    const next = { ...modifiersRef.current, [modifier]: !modifiersRef.current[modifier] };
    modifiersRef.current = next;
    setModifiers(next);
  };

  // The extra keys' Paste key. iOS shows its own Paste button first; dismissing it rejects.
  const pasteFromClipboard = () => {
    void navigator.clipboard.readText().then((text) => {
      if (text) terminalRef.current?.paste(text);
    }, () => {});
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let disposed = false;
    let unsubscribe: (() => void) | null = null;
    let offset: number | undefined;
    let connected = false;
    let exited = false;
    let inputFailed = false;
    // While xterm draws replayed history it answers the queries in it (cursor
    // position, device attributes). Those programs are gone, so the answers
    // must not reach the shell as typed input. A shell this panel just created
    // is the exception: nothing has answered its startup queries yet.
    let replaying = false;
    // Only the very first snapshot of a shell this panel created may send
    // xterm's answers back; later resyncs replay history whose programs are gone.
    let allowReplayInput = !restored && reconnectKey === 0;
    setStatus("connecting");
    setError(null);
    setExitCode(null);

    const readTerminalFont = () => {
      const style = getComputedStyle(container);
      const inherited = style.getPropertyValue("--font-mono").trim();
      return {
        fontFamily: fontFamilyRef.current ?? (inherited || "monospace"),
        fontWeight: fontWeightRef.current,
      };
    };
    const settings = appearanceRef.current;
    const terminal = new Terminal({
      cursorBlink: settings.cursorBlink,
      ...readTerminalFont(),
      fontSize: fontSizeRef.current,
      lineHeight: settings.lineHeight,
      letterSpacing: settings.letterSpacing,
      cursorStyle: settings.cursorStyle,
      minimumContrastRatio: settings.minimumContrastRatio,
      scrollback: settings.scrollback,
      // Off on purpose: xterm's screen-reader mode drops text an IME commits as
      // `insertText` (xtermjs/xterm.js#3679), and that is how a Chinese IME types its
      // punctuation; characters that go through a composition arrive either way.
      screenReaderMode: false,
      disableStdin: true,
      theme: presetRef.current.xterm,
    });
    terminalRef.current = terminal;
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(container);
    const screen = terminal.element?.querySelector<HTMLElement>(".xterm-screen");
    const detachTouchPaste = terminal.element && screen && terminal.textarea && window.matchMedia("(any-pointer: coarse)").matches
      ? attachTouchPaste(terminal.element, screen, terminal.textarea)
      : () => {};
    const detachPasteGuard = terminal.textarea ? keepPasteOutOfTextarea(terminal.textarea) : () => {};
    // xterm measures its cell grid from the font it can see. A bundled webfont
    // may still be arriving, and setting an option re-measures, so re-apply the
    // family through a throwaway one once the file is in.
    const primaryFamily = (fontFamilyRef.current ?? getComputedStyle(container).getPropertyValue("--font-mono"))
      .split(",")[0]?.trim().replace(/^['"]|['"]$/g, "");
    if (primaryFamily && document.fonts && !document.fonts.check(`16px "${primaryFamily}"`)) {
      void document.fonts.load(`16px "${primaryFamily}"`).then(() => {
        if (disposed) return;
        const font = readTerminalFont();
        terminal.options.fontFamily = "monospace";
        terminal.options.fontFamily = font.fontFamily;
      }).catch(() => {
        // The fallback stack stays; it is what xterm already measured.
      });
    }
    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true;
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && key === "v") return false;
      if ((event.ctrlKey || event.metaKey) && key === "c" && terminal.hasSelection()) return false;
      return true;
    });

    // OSC 7 is the portable half of cwd tracking: shells that already report
    // their directory (and the Linux server watcher) both end up here.
    const osc7 = terminal.parser.registerOscHandler(7, (data) => {
      try {
        const url = new URL(data);
        if (url.protocol !== "file:") return false;
        let path = decodeURIComponent(url.pathname);
        if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
        if (path) callbacksRef.current.onCwdChange?.(path);
      } catch {
        // A malformed OSC 7 must not disturb the shell output.
      }
      return true;
    });

    /**
     * A task's command must not be typed before the shell's own prompt is on
     * screen: bash rewrites the line it finds, and the pane opens with the
     * command printed twice. The first output frame is that prompt.
     */
    let commandSent = false;
    const sendInitialCommand = () => {
      if (commandSent) return;
      const command = initialCommandRef.current;
      if (!command) return;
      commandSent = true;
      initialCommandRef.current = undefined;
      writer.write(command.endsWith("\n") ? command : `${command}\r`);
      callbacksRef.current.onInitialCommandSent?.();
    };
    const commandTimer = window.setTimeout(sendInitialCommand, 2000);
    const writer = createTerminalWriter(id, (reason) => {
      if (disposed) return;
      inputFailed = true;
      terminal.options.disableStdin = true;
      setError(reason.message);
      setStatus("error");
    });
    writerRef.current = writer;
    const onData = terminal.onData((data) => {
      // The first snapshot may arrive before the bus's sub_ok, so the new
      // shell is allowed to answer its startup queries while not `connected`
      // yet. Replayed history never is (`replaying`).
      if (!exited && !inputFailed && !replaying && (connected || allowReplayInput)) {
        writer.write(applyTerminalModifiers(data, consumeModifiers()));
      }
    });
    const fitAndResize = () => {
      if (!container.offsetWidth || !container.offsetHeight) return;
      fit.fit();
    };
    const onResize = terminal.onResize(({ cols, rows }) => {
      if (!connected || exited || inputFailed) return;
      writer.resize(Math.max(2, cols), Math.max(2, rows));
    });
    refitRef.current = fitAndResize;
    const resizeObserver = new ResizeObserver(fitAndResize);
    resizeObserver.observe(container);

    /**
     * The pane is usable: the server holds a live PTY for it. The channel's
     * `ack` used to be the only trigger, so a lost or late ack left a black pane
     * that never accepted a keystroke — a split pane, with its own channel,
     * worked beside it. The PTY the server just confirmed is enough.
     */
    const markAttached = () => {
      if (disposed || exited) return;
      connected = true;
      if (!inputFailed) terminal.options.disableStdin = false;
      setStatus("ready");
      fitAndResize();
      writer.resize(Math.max(2, terminal.cols), Math.max(2, terminal.rows));
      // A pane being reattached or restored must not take focus from the pane
      // the user is actually in (a new split makes the new pane active).
      if (activeRef.current && container.offsetWidth && container.offsetHeight) terminal.focus();
    };

    // A pane that never attaches is a black rectangle with no error anywhere.
    // Say what it was waiting for, once, so the report can be read.
    let frames = 0;
    const watchdog = setTimeout(() => {
      if (disposed || exited || connected) return;
      console.warn("terminal pane did not attach", {
        id,
        frames,
        bus: (window as unknown as { __piStarBus?: () => unknown }).__piStarBus?.(),
      });
    }, 8000);

    const connect = () => {
      if (disposed || exited) return;
      unsubscribe?.();
      unsubscribe = subscribe(`terminal:${id}`, (data) => {
        frames += 1;
        if ((data as { type?: string }).type === "resync") return; // The bus resubscribes; a reset baseline follows.
        const event = data as TerminalEvent;
        if (event.type === "cwd") {
          callbacksRef.current.onCwdChange?.(event.cwd);
          return;
        }
        if (event.type === "output") {
          const history = event.reset === true;
          if (history) {
            terminal.reset();
            if (!allowReplayInput) replaying = true;
            allowReplayInput = false;
          } else if (offset !== undefined && event.offset <= offset) {
            return;
          }
          terminal.write(event.data, () => {
            if (history) replaying = false;
          });
          // A dev server announces its URL on stdout; the preview pane reads
          // that line rather than making the user copy a port by hand. Replay
          // is included: a shell restored after a reload still printed it.
          reportTerminalOutput(id, event.data);
          offset = event.offset;
          if (!history && event.data) sendInitialCommand();
        } else {
          exited = true;
          connected = false;
          terminal.options.disableStdin = true;
          unsubscribe?.();
          unsubscribe = null;
          setExitCode(event.type === "exit" ? event.exitCode : null);
          setStatus("exited");
          if (event.type === "exit") callbacksRef.current.onExit?.(event.exitCode);
        }
      }, {
        // The bus's `ack` (and the terminal channel's first snapshot) is the
        // old EventSource `open`.
        onOpen: () => {
          if (inputFailed) return;
          markAttached();
        },
        onError: (error) => {
          if (disposed || exited) return;
          connected = false;
          terminal.options.disableStdin = true;
          if (error.code === "unknown_channel") {
            // The PTY is gone (a server restart or a long-lived page): the
            // parent replaces the id and restores the shell.
            callbacksRef.current.onExpired();
            return;
          }
          setStatus("connecting");
          setError(error.message);
        },
      });
    };

    const create = (targetCwd: string) => terminalRequest("/api/terminal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, cwd: targetCwd, cols: terminal.cols, rows: terminal.rows }),
    });

    startRef.current = (async () => {
      fitAndResize();
      try {
        if (restored || reconnectKey > 0) {
          // Restoring a tab must never silently launch a replacement shell.
          await terminalRequest(`/api/terminal/${encodeURIComponent(id)}`);
        } else {
          await create(cwdRef.current);
          callbacksRef.current.onStarted?.();
        }
      } catch (reason) {
        if (disposed) return;
        if (!restored && reason instanceof TerminalRequestError
          && (reason.status === 400 || reason.status === 403)
          && fallbackCwd && fallbackCwd !== cwdRef.current) {
          await create(fallbackCwd);
          callbacksRef.current.onCwdChange?.(fallbackCwd);
          callbacksRef.current.onStarted?.();
        } else if (reason instanceof TerminalRequestError && reason.status === 404) {
          callbacksRef.current.onExpired();
          return;
        } else {
          throw reason;
        }
      }
      markAttached();
      connect();
    })().catch((reason: Error) => {
      if (disposed) return;
      setError(reason.message);
      setStatus("error");
    });

    return () => {
      disposed = true;
      clearTimeout(watchdog);
      clearTimeout(commandTimer);
      unsubscribe?.();
      osc7.dispose();
      void writer.stop();
      resizeObserver.disconnect();
      onData.dispose();
      onResize.dispose();
      forgetTerminalOutput(id);
      detachTouchPaste();
      detachPasteGuard();
      terminal.dispose();
      terminalRef.current = null;
      refitRef.current = () => {};
    };
  }, [id, reconnectKey, consumeModifiers]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    const container = containerRef.current;
    const inherited = container ? getComputedStyle(container).getPropertyValue("--font-mono").trim() : "";
    const resolvedFamily = fontFamily ?? (inherited || "monospace");
    terminal.options.fontFamily = resolvedFamily;
    terminal.options.fontWeight = fontWeight;
    terminal.options.fontSize = fontSize;
    terminal.options.lineHeight = appearance.lineHeight;
    terminal.options.letterSpacing = appearance.letterSpacing;
    terminal.options.cursorStyle = appearance.cursorStyle;
    terminal.options.cursorBlink = appearance.cursorBlink;
    terminal.options.minimumContrastRatio = appearance.minimumContrastRatio;
    terminal.options.scrollback = appearance.scrollback;
    terminal.options.theme = preset.xterm;
    // Font metrics changed; a refit sends the new cols/rows to the shell.
    refitRef.current();
    // A face chosen while the panel is open may still be downloading. Measure
    // again once it arrives, or xterm keeps the fallback's cell grid.
    const primary = resolvedFamily.split(",")[0]?.trim().replace(/^['"]|['"]$/g, "");
    if (primary && document.fonts && !document.fonts.check(`16px "${primary}"`)) {
      void document.fonts.load(`16px "${primary}"`).then(() => {
        if (terminalRef.current !== terminal) return;
        terminal.options.fontFamily = "monospace";
        terminal.options.fontFamily = resolvedFamily;
        refitRef.current();
      }).catch(() => {
        // The fallback stack stays; it is what xterm already measured.
      });
    }
  }, [
    appearance.lineHeight,
    appearance.letterSpacing,
    appearance.cursorStyle,
    appearance.cursorBlink,
    appearance.minimumContrastRatio,
    appearance.scrollback,
    preset,
    fontFamily,
    fontWeight,
    fontSize,
    fontPreferences.mono,
    fontPreferences.monoWeight,
  ]);

  useEffect(() => {
    if (active) terminalRef.current?.focus();
  }, [active]);

  useEffect(() => {
    if (!tab.closing) return;
    let cancelled = false;
    if (terminalRef.current) terminalRef.current.options.disableStdin = true;
    void (async () => {
      await startRef.current;
      await writerRef.current?.stop();
      await terminalRequest(`/api/terminal/${encodeURIComponent(id)}`, { method: "DELETE", keepalive: true });
      if (!cancelled) callbacksRef.current.onClosed();
    })().catch((reason: Error) => {
      if (cancelled) return;
      setError(reason.message);
      setStatus("error");
      callbacksRef.current.onCloseError();
    });
    return () => { cancelled = true; };
  }, [id, tab.closing]);

  const themeStyle = {
    "--terminal-bg": preset.chrome.background,
    "--terminal-header-bg": preset.chrome.panel,
    "--terminal-border": preset.chrome.border,
    "--terminal-button-border": preset.chrome.border,
    "--terminal-hover-bg": preset.chrome.hover,
    "--terminal-muted": preset.chrome.muted,
    "--terminal-strong": preset.chrome.strong,
    "--terminal-key": preset.chrome.key,
    "--terminal-accent": preset.chrome.accent,
    "--terminal-error-border": preset.chrome.errorBorder,
    "--terminal-error-bg": preset.chrome.errorBackground,
    "--terminal-error-text": preset.chrome.errorText,
    "--terminal-scrollbar": preset.chrome.scrollbar,
    colorScheme: preset.kind,
  } as CSSProperties;

  const openTerminalMenu = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const terminal = terminalRef.current;
    const selection = terminal?.getSelection() ?? "";
    const items: any[] = [
      {
        id: "copy",
        label: t("i18n.copy"),
        disabled: !selection,
        disabledReason: t("menu.nothingSelected"),
        onSelect: () => { void copyText(selection); },
      },
      {
        id: "paste",
        label: t("menu.paste"),
        onSelect: () => {
          void navigator.clipboard?.readText?.().then((text) => {
            if (text) terminalRef.current?.paste(text);
          }).catch(() => {});
        },
      },
      { type: "separator", id: "terminal-separator-1" },
      { id: "clear", label: t("menu.clear"), onSelect: () => terminalRef.current?.clear() },
    ];
    if (onRestart) items.push({ id: "restart", label: t("terminal.restart"), onSelect: onRestart });
    if (canClosePane && onClosePane) {
      items.push({ type: "separator", id: "terminal-separator-2" });
      items.push({ id: "close", label: t("menu.closePane"), danger: true, onSelect: onClosePane });
    }
    menu.open({
      anchor: { kind: "point", x: event.clientX, y: event.clientY },
      items,
      ariaLabel: t("terminal.title"),
    });
  };

  return (
    <section
      className="terminal-panel"
      data-terminal-theme={preset.kind}
      data-terminal-preset={preset.id}
      data-status={status}
      data-context-menu="terminal"
      onContextMenu={openTerminalMenu}
      style={themeStyle}
      aria-label={t("terminal.title")}
      onPointerDown={() => onActivate?.()}
    >
      <div>
        {error && <div className="terminal-panel-error" role="alert">{error}</div>}
        {status === "exited" && <div className="terminal-panel-exit" role="status">{exitCode === null ? t("terminal.exited") : t("terminal.exitCode", { code: exitCode })}</div>}
      </div>
      <div className="terminal-xterm"><div ref={containerRef} className="terminal-xterm-host" /></div>
      {showExtraKeys && <TerminalExtraKeys modifiers={modifiers} onKey={sendExtraKey} onToggleModifier={toggleModifier} onPaste={canReadClipboard() ? pasteFromClipboard : undefined} />}
      {actions}
    </section>
  );
}
