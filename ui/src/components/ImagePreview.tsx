"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useI18n } from "@/hooks/useI18n";
import {
  clampImagePan,
  clampImageZoom,
  imageZoomStep,
  wheelZoomFactor,
  zoomImageAt,
  type ImageTransform,
  type Point,
} from "@/lib/image-zoom";

interface ImagePreviewProps {
  src: string;
  alt?: string;
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}

export function ImagePreview({ src, alt = "", children, className, style }: ImagePreviewProps) {
  const { t } = useI18n();
  const previewLabel = t("chat.previewImage");
  const triggerLabel = alt.trim() ? `${previewLabel}: ${alt}` : previewLabel;
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={className}
        style={{
          display: "block",
          padding: 0,
          border: "none",
          background: "none",
          color: "inherit",
          cursor: "zoom-in",
          ...style,
        }}
        onClick={() => setOpen(true)}
        aria-label={triggerLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={previewLabel}
      >
        {children}
      </button>
      {open && (
        <ImageViewerDialog
          src={src}
          alt={alt}
          triggerRef={triggerRef}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

type PointerRecord = { x: number; y: number };

type Gesture =
  | {
      kind: "pan";
      pointerId: number;
      startX: number;
      startY: number;
      startTransform: ImageTransform;
      downOnBackground: boolean;
    }
  | {
      kind: "pinch";
      startDistance: number;
      startMid: Point;
      startTransform: ImageTransform;
    };

function pointerDistance(a: PointerRecord, b: PointerRecord): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function pointerMidpoint(a: PointerRecord, b: PointerRecord): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function centerRelativePoint(element: HTMLElement, clientX: number, clientY: number): Point {
  const rect = element.getBoundingClientRect();
  return {
    x: clientX - (rect.left + rect.width / 2),
    y: clientY - (rect.top + rect.height / 2),
  };
}

const KEYBOARD_PAN_STEP = 60;

function ImageViewerDialog({ src, alt, triggerRef, onClose }: {
  src: string;
  alt: string;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const [transform, setTransformState] = useState<ImageTransform>({ scale: 1, x: 0, y: 0 });
  const transformRef = useRef<ImageTransform>(transform);
  const pointersRef = useRef(new Map<number, PointerRecord>());
  const gestureRef = useRef<Gesture | null>(null);
  const movedRef = useRef(false);

  const commitTransform = useCallback((next: ImageTransform) => {
    const scale = clampImageZoom(next.scale);
    const candidate = scale <= 1 ? { scale, x: 0, y: 0 } : { scale, x: next.x, y: next.y };
    const viewport = viewportRef.current;
    const image = imageRef.current;
    const clamped = viewport && image
      ? clampImagePan(
          candidate,
          { width: image.offsetWidth, height: image.offsetHeight },
          { width: viewport.clientWidth, height: viewport.clientHeight },
        )
      : candidate;
    transformRef.current = clamped;
    setTransformState(clamped);
  }, []);

  const zoomTo = useCallback((nextScale: number, focal?: { clientX: number; clientY: number }) => {
    const viewport = viewportRef.current;
    const focus = viewport && focal
      ? centerRelativePoint(viewport, focal.clientX, focal.clientY)
      : { x: 0, y: 0 };
    commitTransform(zoomImageAt(transformRef.current, nextScale, focus));
  }, [commitTransform]);

  const resetZoom = useCallback(() => {
    commitTransform({ scale: 1, x: 0, y: 0 });
  }, [commitTransform]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.showModal();
    closeButtonRef.current?.focus({ preventScroll: true });

    return () => {
      document.body.style.overflow = previousOverflow;
      if (dialog.open) dialog.close();
      const trigger = triggerRef.current;
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [triggerRef]);

  // Native and non-passive: React's delegated wheel handler is passive, and a
  // viewer has to stop the page and the browser's own zoom from taking the wheel.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const onWheel = (event: WheelEvent) => {
      if (event.deltaY === 0) return;
      event.preventDefault();
      const current = transformRef.current;
      const factor = wheelZoomFactor(event.deltaY, event.deltaMode, event.ctrlKey);
      zoomTo(current.scale * factor, { clientX: event.clientX, clientY: event.clientY });
    };

    dialog.addEventListener("wheel", onWheel, { passive: false });
    return () => dialog.removeEventListener("wheel", onWheel);
  }, [zoomTo]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const viewport = event.currentTarget;
    const pointers = pointersRef.current;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    try {
      viewport.setPointerCapture(event.pointerId);
    } catch {
      // A pointer that already ended cannot be captured; the gesture still works.
    }

    if (pointers.size === 1) {
      movedRef.current = false;
      gestureRef.current = {
        kind: "pan",
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startTransform: transformRef.current,
        downOnBackground: event.target === viewport,
      };
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const mid = pointerMidpoint(a, b);
      gestureRef.current = {
        kind: "pinch",
        startDistance: pointerDistance(a, b),
        startMid: centerRelativePoint(viewport, mid.x, mid.y),
        startTransform: transformRef.current,
      };
      movedRef.current = true;
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const pointers = pointersRef.current;
    const point = pointers.get(event.pointerId);
    if (!point) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const gesture = gestureRef.current;
    if (!gesture) return;

    if (gesture.kind === "pan") {
      if (event.pointerId !== gesture.pointerId) return;
      const dx = event.clientX - gesture.startX;
      const dy = event.clientY - gesture.startY;
      if (!movedRef.current && Math.hypot(dx, dy) > 4) movedRef.current = true;
      if (!movedRef.current || gesture.startTransform.scale <= 1) return;
      commitTransform({
        scale: gesture.startTransform.scale,
        x: gesture.startTransform.x + dx,
        y: gesture.startTransform.y + dy,
      });
      return;
    }

    if (pointers.size < 2 || gesture.startDistance <= 0) return;
    const [a, b] = [...pointers.values()];
    const distance = pointerDistance(a, b);
    if (distance <= 0) return;
    movedRef.current = true;
    const scale = clampImageZoom(gesture.startTransform.scale * (distance / gesture.startDistance));
    const mid = pointerMidpoint(a, b);
    const currentMid = centerRelativePoint(event.currentTarget, mid.x, mid.y);
    const startScale = gesture.startTransform.scale || 1;
    const worldX = (gesture.startMid.x - gesture.startTransform.x) / startScale;
    const worldY = (gesture.startMid.y - gesture.startTransform.y) / startScale;
    commitTransform({
      scale,
      x: currentMid.x - worldX * scale,
      y: currentMid.y - worldY * scale,
    });
  };

  const onPointerEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    const pointers = pointersRef.current;
    if (!pointers.has(event.pointerId)) return;
    pointers.delete(event.pointerId);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Already released by the browser.
    }

    const gesture = gestureRef.current;
    if (
      event.type === "pointerup"
      && gesture?.kind === "pan"
      && gesture.pointerId === event.pointerId
      && !movedRef.current
      && gesture.downOnBackground
    ) {
      onClose();
      return;
    }

    if (pointers.size === 0) {
      gestureRef.current = null;
      movedRef.current = false;
    } else if (pointers.size === 1 && gesture?.kind === "pinch") {
      const [[pointerId, remaining]] = [...pointers.entries()];
      gestureRef.current = {
        kind: "pan",
        pointerId,
        startX: remaining.x,
        startY: remaining.y,
        startTransform: transformRef.current,
        downOnBackground: false,
      };
      movedRef.current = true;
    }
  };

  const onDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const current = transformRef.current;
    if (Math.abs(current.scale - 1) > 0.01) {
      resetZoom();
    } else {
      zoomTo(2, { clientX: event.clientX, clientY: event.clientY });
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;

    const current = transformRef.current;
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      zoomTo(imageZoomStep(current.scale, 1));
    } else if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      zoomTo(imageZoomStep(current.scale, -1));
    } else if (event.key === "0") {
      event.preventDefault();
      resetZoom();
    } else if (current.scale > 1 && event.key.startsWith("Arrow")) {
      const pan: Record<string, { x: number; y: number }> = {
        ArrowLeft: { x: KEYBOARD_PAN_STEP, y: 0 },
        ArrowRight: { x: -KEYBOARD_PAN_STEP, y: 0 },
        ArrowUp: { x: 0, y: KEYBOARD_PAN_STEP },
        ArrowDown: { x: 0, y: -KEYBOARD_PAN_STEP },
      };
      const delta = pan[event.key];
      if (delta) {
        event.preventDefault();
        commitTransform({ scale: current.scale, x: current.x + delta.x, y: current.y + delta.y });
      }
    }
  };

  const zoomed = transform.scale > 1;

  return (
    <dialog
      ref={dialogRef}
      className="image-preview-dialog"
      aria-label={t("chat.previewImage")}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onKeyDown={onKeyDown}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={viewportRef}
        className={`image-preview-viewport${zoomed ? " is-zoomed" : ""}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onDoubleClick={onDoubleClick}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          ref={imageRef}
          className="image-preview-image"
          src={src}
          alt={alt}
          draggable={false}
          style={{ transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})` }}
          onLoad={() => commitTransform(transformRef.current)}
        />
      </div>
      <div className="image-preview-toolbar" role="toolbar" aria-label={t("chat.previewImage")}>
        <button
          type="button"
          className="image-preview-tool"
          onClick={() => zoomTo(imageZoomStep(transform.scale, -1))}
          disabled={transform.scale <= 0.25}
          title={t("i18n.zoomOut")}
          aria-label={t("i18n.zoomOut")}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M5 12h14" />
          </svg>
        </button>
        <span className="image-preview-zoom-value">{Math.round(transform.scale * 100)}%</span>
        <button
          type="button"
          className="image-preview-tool"
          onClick={() => zoomTo(imageZoomStep(transform.scale, 1))}
          disabled={transform.scale >= 8}
          title={t("i18n.zoomIn")}
          aria-label={t("i18n.zoomIn")}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
        <button
          type="button"
          className="image-preview-tool"
          onClick={resetZoom}
          title={t("chat.fitImage")}
          aria-label={t("chat.fitImage")}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5" />
          </svg>
        </button>
      </div>
      <button
        ref={closeButtonRef}
        type="button"
        className="image-preview-close"
        onClick={onClose}
        aria-label={t("chat.close")}
        title={t("chat.close")}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
    </dialog>
  );
}
