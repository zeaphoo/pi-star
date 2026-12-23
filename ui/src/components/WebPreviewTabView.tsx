"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api-fetch";
import { useI18n } from "@/hooks/useI18n";
import type { MessageKey } from "@/lib/i18n/messages/en";
import { canonicalPreviewUrl, proxyPreviewUrl } from "@/lib/preview-urls";
import type { PreviewPortScanState, PreviewSuggestion } from "@/lib/preview-port-candidates";
import { PreviewSuggestionList } from "./PreviewSuggestions";
import {
  PREVIEW_DEVICES,
  PREVIEW_MODES,
  previewDevice,
  type PreviewDeviceId,
  type PreviewMode,
  type PreviewTargetInfo,
  type WebPreviewTab,
} from "@/lib/preview-workspace";

interface Props {
  root: string;
  tab: WebPreviewTab;
  isMobile: boolean;
  /** Detected and recent addresses, offered while the tab has no URL yet. */
  suggestions: PreviewSuggestion[];
  scanState?: PreviewPortScanState;
  onRescan?: () => void;
  onChange: (next: WebPreviewTab) => void;
}

interface ConsoleEntry {
  level: string;
  text: string;
}

const DEVICE_LABEL: Record<PreviewDeviceId, MessageKey> = {
  fit: "preview.deviceFit",
  phone: "preview.devicePhone",
  tablet: "preview.deviceTablet",
  desktop: "preview.deviceDesktop",
};

const MODE_LABEL: Record<PreviewMode, MessageKey> = {
  auto: "preview.modeAuto",
  direct: "preview.modeDirect",
  proxy: "preview.modeProxy",
};

const MAX_CONSOLE_ENTRIES = 200;

function ReloadIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-3.5-7.1" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

function ExternalIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </svg>
  );
}

function ConsoleIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="4 17 10 11 4 5" />
      <line x1="12" y1="19" x2="20" y2="19" />
    </svg>
  );
}

function RadarIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="3" />
      <path d="M12 12 19 5" />
    </svg>
  );
}

function ChevronDownIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18" />
      <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
      <path d="m19 6-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
    </svg>
  );
}

function GlobeIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18" />
      <path d="M12 3a15 15 0 0 1 0 18a15 15 0 0 1 0-18" />
    </svg>
  );
}

/**
 * One web tab: an address bar, a mode, a device size, and one iframe.
 *
 * The frame points at the target's own origin whenever the page allows it.
 * When the page refuses to be framed (`X-Frame-Options`, `frame-ancestors`) the
 * server's probe says so and the same page is served from a per-target loopback
 * listener instead — same path, same root-relative URLs, its own origin. That
 * proxy is the only place a console bridge can exist: it injects one script, and
 * this view accepts its messages only from its own frame.
 *
 * The view stays mounted while another tab is showing (the workspace hides it),
 * so switching tabs does not reload the page and lose its state.
 */
export function WebPreviewTabView({ root, tab, isMobile, suggestions, scanState, onRescan, onChange }: Props) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(tab.url);
  const [error, setError] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [resolveNonce, setResolveNonce] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [target, setTarget] = useState<PreviewTargetInfo | null>(null);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [servicesOpen, setServicesOpen] = useState(false);
  const [entries, setEntries] = useState<ConsoleEntry[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const consoleRef = useRef<HTMLDivElement>(null);
  const lastSrc = useRef<string>("");
  const url = tab.url;

  useEffect(() => {
    setDraft(url);
  }, [url]);

  // A new tab starts empty; its address bar is where the next action is.
  useEffect(() => {
    if (!url) inputRef.current?.focus();
  }, [url]);

  // Register the target and ask the server whether it may be framed. Both
  // answers come from the server: only it can follow loopback, and only it can
  // start the proxy the frame would use.
  useEffect(() => {
    if (!url) {
      setTarget(null);
      return;
    }
    let cancelled = false;
    setResolving(true);
    (async () => {
      try {
        const response = await apiFetch("/api/previews", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd: root, url }),
          timeoutMs: 15_000,
        });
        if (!response.ok) throw new Error("register failed");
        const body = await response.json() as { preview?: PreviewTargetInfo };
        if (!cancelled) setTarget(body.preview ?? null);
      } catch {
        // No registry (an older server, a network hiccup): direct framing still
        // works for most dev servers, so the tab keeps working without it.
        if (!cancelled) setTarget(null);
      } finally {
        if (!cancelled) setResolving(false);
      }
    })();
    return () => { cancelled = true; };
  }, [url, root, resolveNonce]);

  const mode: PreviewMode = tab.mode;
  const effective: "direct" | "proxy" = mode === "auto"
    ? (target?.probe.framing === "denied" ? "proxy" : "direct")
    : mode;
  const proxied = effective === "proxy" && target !== null;
  const frameSrc = proxied && target
    ? proxyPreviewUrl(target.proxyOrigin, url) ?? url
    : url;
  const frameKey = `${frameSrc}#${nonce}`;

  useEffect(() => {
    if (lastSrc.current === frameSrc) return;
    lastSrc.current = frameSrc;
    setLoaded(false);
    setEntries([]);
  }, [frameSrc]);

  // The proxied page posts its console here. Accept only messages from this
  // tab's own frame: another tab's preview must never write into this one.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = iframeRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      const data = event.data as { source?: unknown; level?: unknown; text?: unknown } | null;
      if (!data || data.source !== "pi-star-preview" || typeof data.text !== "string") return;
      const level = typeof data.level === "string" ? data.level : "log";
      setEntries((previous) => [...previous.slice(-(MAX_CONSOLE_ENTRIES - 1)), { level, text: data.text as string }]);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    if (!consoleOpen) return;
    const body = consoleRef.current;
    if (body) body.scrollTop = body.scrollHeight;
  }, [entries, consoleOpen]);

  const open = useCallback((raw: string) => {
    const normalized = canonicalPreviewUrl(raw);
    if (!normalized) {
      setError(true);
      inputRef.current?.focus();
      return;
    }
    setError(false);
    setLoaded(false);
    setNonce(0);
    setEntries([]);
    onChange({ ...tab, url: normalized });
  }, [onChange, tab]);

  const reload = useCallback(() => {
    if (!url) return;
    setLoaded(false);
    setEntries([]);
    setNonce((value) => value + 1);
    setResolveNonce((value) => value + 1);
  }, [url]);

  const external = useCallback(() => {
    if (!url) return;
    window.open(url, "_blank", "noopener");
  }, [url]);

  const pickDevice = useCallback((device: PreviewDeviceId) => {
    if (device === tab.device) return;
    onChange({ ...tab, device });
  }, [onChange, tab]);

  const pickMode = useCallback((next: PreviewMode) => {
    if (next === tab.mode) return;
    setEntries([]);
    onChange({ ...tab, mode: next });
  }, [onChange, tab]);

  const device = previewDevice(tab.device);
  const errorCount = entries.filter((entry) => entry.level === "error").length;
  const modeTitle = t("preview.modeHint", {
    mode: t(effective === "proxy" ? "preview.modeProxy" : "preview.modeDirect"),
  });

  return (
    <>
      <div className="preview-bar">
        <button
          type="button"
          className="preview-icon-button"
          onClick={reload}
          disabled={!url}
          aria-label={t("preview.reload")}
          title={t("preview.reload")}
        >
          <ReloadIcon />
        </button>
        <input
          ref={inputRef}
          className="preview-url"
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          aria-label={t("preview.url")}
          aria-invalid={error ? "true" : undefined}
          data-invalid={error ? "true" : undefined}
          placeholder="http://localhost:5173/"
          title={error ? t("preview.invalidUrl") : undefined}
          value={draft}
          onChange={(event) => { setDraft(event.target.value); setError(false); }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              // The frame is the target of the next click; a focused address bar
              // would keep its ring and swallow the first one.
              event.currentTarget.blur();
              open(draft);
            }
          }}
        />
        <button
          type="button"
          className="preview-open"
          onClick={() => open(draft)}
          disabled={!draft.trim()}
        >
          {t("preview.go")}
        </button>
        {!isMobile && (
          <label className="preview-device">
            <select
              aria-label={t("preview.mode")}
              title={modeTitle}
              value={mode}
              onChange={(event) => pickMode(event.target.value as PreviewMode)}
            >
              {PREVIEW_MODES.map((entry) => (
                <option key={entry} value={entry}>{t(MODE_LABEL[entry])}</option>
              ))}
            </select>
          </label>
        )}
        {!isMobile && (
          <label className="preview-device">
            <select
              aria-label={t("preview.device")}
              value={tab.device}
              onChange={(event) => pickDevice(event.target.value as PreviewDeviceId)}
            >
              {PREVIEW_DEVICES.map((entry) => (
                <option key={entry.id} value={entry.id}>{t(DEVICE_LABEL[entry.id])}</option>
              ))}
            </select>
          </label>
        )}
        {proxied && (
          <button
            type="button"
            className="preview-icon-button"
            onClick={() => setConsoleOpen((value) => !value)}
            aria-label={t("preview.console")}
            aria-pressed={consoleOpen}
            title={t("preview.console")}
            data-active={consoleOpen ? "true" : undefined}
            data-has-errors={errorCount > 0 ? "true" : undefined}
          >
            <ConsoleIcon />
          </button>
        )}
        <button
          type="button"
          className="preview-icon-button"
          onClick={() => {
            if (!servicesOpen) onRescan?.();
            setServicesOpen((value) => !value);
          }}
          aria-label={t("preview.localServices")}
          aria-expanded={servicesOpen}
          title={t("preview.localServices")}
          data-active={servicesOpen ? "true" : undefined}
        >
          <RadarIcon />
        </button>
        <button
          type="button"
          className="preview-icon-button"
          onClick={external}
          disabled={!url}
          aria-label={t("preview.openExternal")}
          title={t("preview.openExternal")}
        >
          <ExternalIcon />
        </button>
      </div>

      {servicesOpen && (
        <div className="preview-services-panel">
          <PreviewSuggestionList
            suggestions={suggestions}
            scanState={scanState}
            onRescan={onRescan}
            onOpen={(url) => {
              setServicesOpen(false);
              open(url);
            }}
          />
        </div>
      )}

      {url ? (
        <div className="preview-surface">
          {/* One iframe for every device: resizing the box must not reload the
              page (a dev server would lose its state on every preset). */}
          <div
            className={device.width ? "preview-device-frame" : "preview-frame-fit"}
            style={device.width && device.height
              ? { width: device.width, height: device.height }
              : undefined}
          >
            <iframe
              ref={iframeRef}
              key={frameKey}
              className="preview-frame"
              src={frameSrc}
              title={url}
              onLoad={() => setLoaded(true)}
              referrerPolicy="no-referrer"
            />
          </div>
          {(!loaded || resolving) && (
            <div className="preview-loading" role="status">
              <span className="preview-spinner" aria-hidden="true" />
              {resolving && !loaded ? t("preview.connecting") : t("preview.loading")}
            </div>
          )}
        </div>
      ) : (
        <div className="preview-empty">
          <span className="preview-empty-icon"><GlobeIcon /></span>
          <p className="preview-empty-title">{t("preview.tab.empty.title")}</p>
          <p className="preview-empty-hint">{t("preview.tab.empty.hint")}</p>
          <PreviewSuggestionList
            suggestions={suggestions}
            scanState={scanState}
            onRescan={onRescan}
            onOpen={open}
          />
        </div>
      )}

      {consoleOpen && proxied && (
        <div className="preview-console">
          <div className="preview-console-head">
            <span>{t("preview.console")}</span>
            <span className="preview-console-count" data-has-errors={errorCount > 0 ? "true" : undefined}>
              {t("preview.consoleCount", { count: String(entries.length) })}
            </span>
            <button
              type="button"
              className="preview-icon-button"
              onClick={() => setEntries([])}
              aria-label={t("preview.consoleClear")}
              title={t("preview.consoleClear")}
            >
              <TrashIcon />
            </button>
            <button
              type="button"
              className="preview-icon-button"
              onClick={() => setConsoleOpen(false)}
              aria-label={t("preview.consoleClose")}
              title={t("preview.consoleClose")}
            >
              <ChevronDownIcon />
            </button>
          </div>
          <div className="preview-console-body" ref={consoleRef}>
            {entries.length === 0 ? (
              <p className="preview-console-empty">{t("preview.consoleEmpty")}</p>
            ) : (
              entries.map((entry, index) => (
                <div key={index} className="preview-console-line" data-level={entry.level}>
                  {entry.text}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </>
  );
}
