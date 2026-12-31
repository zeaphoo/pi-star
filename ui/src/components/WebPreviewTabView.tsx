"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { apiFetch } from "@/lib/api-fetch";
import { useI18n } from "@/hooks/useI18n";
import { useShortcuts, shortcutTitle } from "@/hooks/shortcuts-context";
import type { MessageKey } from "@/lib/i18n/messages/en";
import { canonicalPreviewUrl, proxyPreviewUrl } from "@/lib/preview-urls";
import type { PreviewPortScanState, PreviewSuggestion } from "@/lib/preview-port-candidates";
import { PreviewSuggestionList } from "./PreviewSuggestions";
import { copyText } from "@/lib/clipboard";
import type { AddImagesResult } from "@/lib/image-attachments";
import {
  blobFromBase64,
  captureFileName,
  capturePreview,
  clampRectToRect,
  iframeVisibleRect,
  normalizeDragRect,
  previewCaptureErrorCode,
  savePreviewCapture,
  selectionToCaptureRequest,
  supportsPreviewCapture,
  writeClipboardPng,
  type CapturePoint,
  type CaptureRect,
  type PreviewCaptureErrorCode,
} from "@/lib/preview-capture";
import {
  refreshPreviewCaptureTargets,
  registerPreviewCaptureTarget,
  touchPreviewCaptureTarget,
} from "@/lib/preview-capture-targets";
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
  /** True only when this tab is selected and its workspace is visible. */
  active: boolean;
  /** Where this preview lives; the shortcut registry prefers the last touched host. */
  captureHost: "main" | "dock";
  /** Detected and recent addresses, offered while the tab has no URL yet. */
  suggestions: PreviewSuggestion[];
  scanState?: PreviewPortScanState;
  onRescan?: () => void;
  onChange: (next: WebPreviewTab) => void;
  /** Appends captured PNG files to the current chat draft. */
  onAttachImages?: (files: File[]) => AddImagesResult;
}

interface ConsoleEntry {
  level: string;
  text: string;
}

type CapturePhase = "idle" | "selecting" | "capturing";

interface DragState {
  pointerId: number;
  start: CapturePoint;
  moved: boolean;
}

interface CaptureResultView {
  blob: Blob;
  url: string;
  width: number;
  height: number;
  bytes: number;
  clipboardCopied: boolean;
}

type SaveState =
  | { status: "idle" }
  | { status: "saving" }
  | { status: "saved"; path: string; copied: boolean }
  | { status: "error"; error: string };

const CLICK_MOVE_THRESHOLD = 4;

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

const CAPTURE_ERROR_KEYS: Record<PreviewCaptureErrorCode, MessageKey> = {
  "invalid-request": "preview.capture.error.invalidRequest",
  "window-unavailable": "preview.capture.error.windowUnavailable",
  "platform-unsupported": "preview.capture.error.platformUnsupported",
  "capture-failed": "preview.capture.error.captureFailed",
  "image-too-large": "preview.capture.error.imageTooLarge",
  "unknown": "preview.capture.error.unknown",
};

const MAX_CONSOLE_ENTRIES = 200;

function formatCaptureBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function insertFeedback(result: AddImagesResult): { key: MessageKey; tone: "success" | "warning" } {
  if (result.accepted > 0) return { key: "preview.capture.inserted", tone: "success" };
  if (result.reason === "limit") return { key: "preview.capture.insertLimit", tone: "warning" };
  if (result.reason === "invalid") return { key: "preview.capture.insertInvalid", tone: "warning" };
  return { key: "preview.capture.insertUnavailable", tone: "warning" };
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => resolve());
      return;
    }
    setTimeout(resolve, 0);
  });
}

function afterNextPaint(callback: () => void): void {
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(callback);
    return;
  }
  setTimeout(callback, 0);
}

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

function CaptureIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
      <circle cx="12" cy="13" r="4" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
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
export function WebPreviewTabView({
  root,
  tab,
  isMobile,
  active,
  captureHost,
  suggestions,
  scanState,
  onRescan,
  onChange,
  onAttachImages,
}: Props) {
  const { t } = useI18n();
  const shortcuts = useShortcuts();
  const captureTargetId = useId();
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
  const [phase, setPhase] = useState<CapturePhase>("idle");
  const [overlayRect, setOverlayRect] = useState<CaptureRect | null>(null);
  const [selectionRect, setSelectionRect] = useState<CaptureRect | null>(null);
  const [captureError, setCaptureError] = useState<PreviewCaptureErrorCode | null>(null);
  const [captureResult, setCaptureResult] = useState<CaptureResultView | null>(null);
  const [saveState, setSaveState] = useState<SaveState>({ status: "idle" });
  const [insertNotice, setInsertNotice] = useState<{ key: MessageKey; tone: "success" | "warning" } | null>(null);
  const [visibleFrame, setVisibleFrame] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const consoleRef = useRef<HTMLDivElement>(null);
  const captureButtonRef = useRef<HTMLButtonElement>(null);
  const lastSrc = useRef<string>("");
  const phaseRef = useRef<CapturePhase>("idle");
  const dragRef = useRef<DragState | null>(null);
  const requestSeqRef = useRef(0);
  const captureResultRef = useRef<CaptureResultView | null>(null);
  const saveInFlightUrlRef = useRef<string | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const url = tab.url;
  const urlRef = useRef(url);
  urlRef.current = url;
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  const resolvingRef = useRef(resolving);
  resolvingRef.current = resolving;
  const captureSupported = supportsPreviewCapture();
  const targetAvailableRef = useRef<() => boolean>(() => false);
  const startCaptureRef = useRef<() => void>(() => {});

  const setCapturePhase = useCallback((next: CapturePhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const clearCaptureResult = useCallback((focusButton: boolean) => {
    const previous = captureResultRef.current;
    if (previous) {
      URL.revokeObjectURL(previous.url);
      captureResultRef.current = null;
      setCaptureResult(null);
    }
    saveInFlightUrlRef.current = null;
    setSaveState({ status: "idle" });
    setInsertNotice(null);
    setCaptureError(null);
    if (focusButton) afterNextPaint(() => captureButtonRef.current?.focus());
  }, []);

  const cancelSelection = useCallback((restoreFocus: boolean) => {
    requestSeqRef.current += 1;
    dragRef.current = null;
    setOverlayRect(null);
    setSelectionRect(null);
    setCapturePhase("idle");
    if (restoreFocus) afterNextPaint(() => captureButtonRef.current?.focus());
  }, [setCapturePhase]);

  const beginCapture = useCallback((selection: CaptureRect) => {
    if (!supportsPreviewCapture() || !activeRef.current) return;
    if (typeof window === "undefined") return;
    const request = selectionToCaptureRequest(selection, window.innerWidth, window.innerHeight);
    dragRef.current = null;
    setOverlayRect(null);
    setSelectionRect(null);
    setCaptureError(null);
    if (!request) {
      setCapturePhase("idle");
      setCaptureError("invalid-request");
      return;
    }
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    const previous = captureResultRef.current;
    if (previous) {
      URL.revokeObjectURL(previous.url);
      captureResultRef.current = null;
      setCaptureResult(null);
    }
    saveInFlightUrlRef.current = null;
    setSaveState({ status: "idle" });
    setInsertNotice(null);
    setCapturePhase("capturing");

    void (async () => {
      // Two frames ensure the selection overlay, result bar and any transient
      // surface have been removed from the rendered WebView before the shell
      // snapshots it.
      await nextAnimationFrame();
      await nextAnimationFrame();
      if (seq !== requestSeqRef.current || !activeRef.current) return;
      try {
        const captured = await capturePreview(request);
        if (seq !== requestSeqRef.current || !activeRef.current) return;
        const blob = blobFromBase64(captured.pngBase64);
        const objectUrl = URL.createObjectURL(blob);
        let clipboardCopied = captured.clipboardCopied;
        if (!clipboardCopied) {
          clipboardCopied = await writeClipboardPng(blob);
          if (seq !== requestSeqRef.current || !activeRef.current) {
            URL.revokeObjectURL(objectUrl);
            return;
          }
        }
        const view: CaptureResultView = {
          blob,
          url: objectUrl,
          width: captured.width,
          height: captured.height,
          bytes: blob.size,
          clipboardCopied,
        };
        const oldResult = captureResultRef.current;
        if (oldResult) URL.revokeObjectURL(oldResult.url);
        captureResultRef.current = view;
        setCaptureResult(view);
        setCapturePhase("idle");
      } catch (captureFailure) {
        if (seq !== requestSeqRef.current || !activeRef.current) return;
        setCaptureError(previewCaptureErrorCode(captureFailure));
        setCapturePhase("idle");
      }
    })();
  }, [setCapturePhase]);

  const startCapture = useCallback(() => {
    if (!supportsPreviewCapture() || !activeRef.current) return;
    if (phaseRef.current !== "idle") return;
    if (!urlRef.current || !loadedRef.current || resolvingRef.current) return;
    const iframe = iframeRef.current;
    const rect = iframe ? iframeVisibleRect(iframe) : null;
    if (!rect) return;
    requestSeqRef.current += 1;
    setCaptureError(null);
    setSaveState({ status: "idle" });
    setInsertNotice(null);
    const previous = captureResultRef.current;
    if (previous) {
      URL.revokeObjectURL(previous.url);
      captureResultRef.current = null;
      setCaptureResult(null);
    }
    saveInFlightUrlRef.current = null;
    dragRef.current = null;
    setOverlayRect(rect);
    setSelectionRect(null);
    setCapturePhase("selecting");
  }, [setCapturePhase]);
  startCaptureRef.current = startCapture;

  targetAvailableRef.current = () => {
    if (!supportsPreviewCapture()) return false;
    if (!activeRef.current || !urlRef.current || !loadedRef.current || resolvingRef.current) return false;
    if (phaseRef.current === "capturing") return false;
    const iframe = iframeRef.current;
    return Boolean(iframe && iframeVisibleRect(iframe));
  };

  const closeResult = useCallback(() => {
    clearCaptureResult(true);
  }, [clearCaptureResult]);

  const handleInsertCapture = useCallback(() => {
    const current = captureResultRef.current;
    if (!current) return;
    const file = new File([current.blob], captureFileName(), { type: "image/png" });
    const result: AddImagesResult = onAttachImages
      ? onAttachImages([file])
      : { accepted: 0, reason: "unavailable" };
    setInsertNotice(insertFeedback(result));
  }, [onAttachImages]);

  const handleSaveCapture = useCallback(async () => {
    const current = captureResultRef.current;
    if (!current || saveInFlightUrlRef.current === current.url) return;
    saveInFlightUrlRef.current = current.url;
    setSaveState({ status: "saving" });
    try {
      const saved = await savePreviewCapture(current.blob);
      if (captureResultRef.current?.url !== current.url) return;
      setSaveState({ status: "saved", path: saved.path, copied: false });
    } catch (saveFailure) {
      if (captureResultRef.current?.url !== current.url) return;
      const message = saveFailure instanceof Error && saveFailure.message.trim()
        ? saveFailure.message.trim()
        : "";
      setSaveState({ status: "error", error: message });
    } finally {
      if (saveInFlightUrlRef.current === current.url) saveInFlightUrlRef.current = null;
    }
  }, []);

  const handleCopyPath = useCallback((path: string) => {
    void copyText(path).then(() => {
      setSaveState((current) => (
        current.status === "saved" && current.path === path ? { ...current, copied: true } : current
      ));
    }).catch(() => {
      // Clipboard failure leaves the path visible for manual copying.
    });
  }, []);

  const handleOverlayPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (!overlayRect) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort.
    }
    dragRef.current = {
      pointerId: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      moved: false,
    };
    setSelectionRect(null);
  }, [overlayRect]);

  const handleOverlayPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || !overlayRect) return;
    event.preventDefault();
    const end = { x: event.clientX, y: event.clientY };
    const distance = Math.hypot(end.x - drag.start.x, end.y - drag.start.y);
    if (distance >= CLICK_MOVE_THRESHOLD) drag.moved = true;
    if (!drag.moved) return;
    setSelectionRect(clampRectToRect(normalizeDragRect(drag.start, end), overlayRect));
  }, [overlayRect]);

  const handleOverlayPointerUp = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || !overlayRect) return;
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Capture may already be released.
    }
    const end = { x: event.clientX, y: event.clientY };
    if (!drag.moved) {
      beginCapture(overlayRect);
      return;
    }
    const rect = clampRectToRect(normalizeDragRect(drag.start, end), overlayRect);
    if (rect.width >= 1 && rect.height >= 1) {
      beginCapture(rect);
    } else {
      setSelectionRect(null);
    }
  }, [overlayRect, beginCapture]);

  const handleOverlayPointerCancel = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setSelectionRect(null);
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Capture may already be released.
    }
  }, []);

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

  // Track whether the iframe currently has a non-empty visible intersection;
  // the capture button and shortcut target depend on it.
  useEffect(() => {
    if (!url || !loaded) {
      setVisibleFrame(false);
      return;
    }
    const update = () => {
      const iframe = iframeRef.current;
      setVisibleFrame(Boolean(iframe && iframeVisibleRect(iframe)));
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    const iframe = iframeRef.current;
    if (observer && iframe) {
      observer.observe(iframe);
      if (iframe.parentElement) observer.observe(iframe.parentElement);
    }
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      observer?.disconnect();
    };
  }, [url, loaded, active, resolving]);

  // Esc/Enter belong to the selection overlay while it is open, handled in the
  // capture phase so global shortcuts (including chat.abort on Esc) never run.
  useEffect(() => {
    if (phase !== "selecting") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" && event.key !== "Enter") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (event.key === "Escape") {
        cancelSelection(true);
      } else if (overlayRect) {
        beginCapture(overlayRect);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [phase, overlayRect, cancelSelection, beginCapture]);

  // Register this preview as a shortcut target only when the desktop shell
  // supports capture. Hidden tabs (active=false) stay registered but unavailable.
  useEffect(() => {
    if (!captureSupported) return;
    const dispose = registerPreviewCaptureTarget({
      id: captureTargetId,
      host: captureHost,
      available: () => targetAvailableRef.current(),
      capture: () => startCaptureRef.current(),
    });
    return () => {
      dispose();
    };
  }, [captureSupported, captureHost, captureTargetId]);

  useEffect(() => {
    if (!captureSupported) return;
    refreshPreviewCaptureTargets();
  }, [captureSupported, active, loaded, url, resolving, phase, visibleFrame, captureHost]);

  // Leaving the selected tab or hiding the workspace cancels an in-flight
  // selection/capture; stale shell results are dropped by the request sequence.
  useEffect(() => {
    if (active) return;
    requestSeqRef.current += 1;
    dragRef.current = null;
    if (phaseRef.current !== "idle") {
      phaseRef.current = "idle";
      setPhase("idle");
    }
    setOverlayRect(null);
    setSelectionRect(null);
  }, [active]);

  useEffect(() => () => {
    requestSeqRef.current += 1;
    const current = captureResultRef.current;
    if (current) {
      URL.revokeObjectURL(current.url);
      captureResultRef.current = null;
    }
  }, []);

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
  const captureTitle = shortcutTitle(t("preview.capture"), shortcuts.keycap("preview.capture"));
  const captureAriaKeyShortcuts = shortcuts.ariaKeyShortcuts("preview.capture") || undefined;
  const captureDisabled = !url || !loaded || resolving || phase !== "idle" || !visibleFrame;
  const touchTarget = () => {
    if (captureSupported) touchPreviewCaptureTarget(captureTargetId);
  };

  return (
    <div
      className="preview-web-content"
      style={{ display: "contents" }}
      onPointerDownCapture={touchTarget}
      onFocusCapture={touchTarget}
    >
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
        {captureSupported && (
          <button
            ref={captureButtonRef}
            type="button"
            className="preview-icon-button preview-capture-button"
            onClick={startCapture}
            disabled={captureDisabled}
            aria-label={t("preview.capture")}
            aria-keyshortcuts={captureAriaKeyShortcuts}
            title={captureTitle}
            data-active={phase === "selecting" ? "true" : undefined}
          >
            <CaptureIcon />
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

      {phase === "selecting" && overlayRect && (
        <div
          className="preview-capture-overlay"
          data-selecting={selectionRect ? "true" : undefined}
          style={{
            left: overlayRect.x,
            top: overlayRect.y,
            width: overlayRect.width,
            height: overlayRect.height,
          }}
          onPointerDown={handleOverlayPointerDown}
          onPointerMove={handleOverlayPointerMove}
          onPointerUp={handleOverlayPointerUp}
          onPointerCancel={handleOverlayPointerCancel}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          {selectionRect && (
            <div
              className="preview-capture-selection"
              style={{
                left: selectionRect.x - overlayRect.x,
                top: selectionRect.y - overlayRect.y,
                width: selectionRect.width,
                height: selectionRect.height,
              }}
            />
          )}
          <div className="preview-capture-hints">
            <div className="preview-capture-hint">{t("preview.capture.hint")}</div>
            <div className="preview-capture-focus-hint">{t("preview.capture.focusHint")}</div>
          </div>
        </div>
      )}

      {captureError && (
        <div className="preview-capture-error" role="alert" title={t("preview.capture.failed")}>
          {t(CAPTURE_ERROR_KEYS[captureError])}
        </div>
      )}

      {captureResult && (
        <div className="preview-capture-result" role="region" aria-label={t("preview.capture.result")}>
          <img
            className="preview-capture-thumb"
            src={captureResult.url}
            alt={t("preview.capture.thumbnailAlt")}
          />
          <div className="preview-capture-info">
            <span className="preview-capture-size">
              {t("preview.capture.size", {
                width: captureResult.width,
                height: captureResult.height,
                size: formatCaptureBytes(captureResult.bytes),
              })}
            </span>
            <span
              className="preview-capture-status"
              data-tone={captureResult.clipboardCopied ? "success" : "warning"}
            >
              {t(captureResult.clipboardCopied
                ? "preview.capture.clipboardCopied"
                : "preview.capture.clipboardFailed")}
            </span>
            {insertNotice && (
              <span className="preview-capture-notice" data-tone={insertNotice.tone} role="status">
                {t(insertNotice.key)}
              </span>
            )}
          </div>
          <div className="preview-capture-actions">
            <button
              type="button"
              className="preview-capture-action"
              onClick={handleInsertCapture}
            >
              {t("preview.capture.insertChat")}
            </button>
            <button
              type="button"
              className="preview-capture-action"
              onClick={() => { void handleSaveCapture(); }}
              disabled={saveState.status === "saving"}
            >
              {t(saveState.status === "saving" ? "preview.capture.saving" : "preview.capture.saveTemp")}
            </button>
            <button
              type="button"
              className="preview-icon-button preview-capture-close"
              onClick={closeResult}
              aria-label={t("preview.capture.close")}
              title={t("preview.capture.close")}
            >
              <CloseIcon />
            </button>
          </div>
          {saveState.status === "saved" && (
            <div className="preview-capture-saved">
              <span className="preview-capture-saved-label">{t("preview.capture.saved")}</span>
              <span className="preview-capture-path" title={saveState.path}>{saveState.path}</span>
              <button
                type="button"
                className="preview-capture-action"
                onClick={() => handleCopyPath(saveState.path)}
              >
                {t(saveState.copied ? "preview.capture.pathCopied" : "preview.capture.copyPath")}
              </button>
            </div>
          )}
          {saveState.status === "error" && (
            <div className="preview-capture-save-error" role="alert">
              <span>{t("preview.capture.saveFailed")}</span>
              {saveState.error && <span>{saveState.error}</span>}
            </div>
          )}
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
    </div>
  );
}
