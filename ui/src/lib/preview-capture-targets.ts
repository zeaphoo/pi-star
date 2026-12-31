/**
 * Registry of visible Web preview instances that can start the capture flow.
 *
 * `AppShell` registers a single `preview.capture` shortcut handler and calls
 * `captureActivePreviewTarget()`. Each visible Web preview registers one target
 * with its own availability predicate (current tab, workspace visible, loaded
 * iframe, desktop capability). Keeping the registry outside React makes the
 * selection rules pure and testable.
 */

export type PreviewCaptureHost = "main" | "dock";

export interface PreviewCaptureTarget {
  id: string;
  host: PreviewCaptureHost;
  available: () => boolean;
  capture: () => void;
}

type Listener = () => void;

const targets = new Map<string, PreviewCaptureTarget>();
const availability = new Map<string, boolean>();
const listeners = new Set<Listener>();
let lastInteractedId: string | null = null;
let notifying = false;

function readAvailable(target: PreviewCaptureTarget): boolean {
  try {
    return target.available() === true;
  } catch {
    return false;
  }
}

function notify(): void {
  if (notifying) return;
  notifying = true;
  try {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // A broken subscriber must not break registration or capture.
      }
    }
  } finally {
    notifying = false;
  }
}

function syncAvailability(): boolean {
  let changed = false;
  for (const target of targets.values()) {
    const next = readAvailable(target);
    const previous = availability.get(target.id);
    if (previous !== next) {
      availability.set(target.id, next);
      if (previous !== undefined) changed = true;
    }
  }
  if (changed) notify();
  return changed;
}

/** Re-evaluate every target's availability and notify if it changed. */
export function refreshPreviewCaptureTargets(): void {
  syncAvailability();
}

/** Register one preview target; the returned cleanup is idempotent. */
export function registerPreviewCaptureTarget(target: PreviewCaptureTarget): () => void {
  // Re-registering an id makes it the most recently registered entry.
  targets.delete(target.id);
  targets.set(target.id, target);
  availability.set(target.id, readAvailable(target));
  notify();
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    if (targets.get(target.id) !== target) return;
    targets.delete(target.id);
    availability.delete(target.id);
    if (lastInteractedId === target.id) lastInteractedId = null;
    notify();
  };
}

/** Record that the user last interacted with this preview target. */
export function touchPreviewCaptureTarget(id: string): void {
  if (targets.has(id)) lastInteractedId = id;
}

function resolveActiveTarget(): PreviewCaptureTarget | null {
  const availableTargets: PreviewCaptureTarget[] = [];
  for (const target of targets.values()) {
    if (availability.get(target.id) === true) availableTargets.push(target);
  }
  if (availableTargets.length === 0) return null;

  if (lastInteractedId !== null) {
    const last = availableTargets.find((target) => target.id === lastInteractedId);
    if (last) return last;
  }

  for (let index = availableTargets.length - 1; index >= 0; index -= 1) {
    if (availableTargets[index].host === "main") return availableTargets[index];
  }
  return availableTargets[availableTargets.length - 1];
}

/** Trigger the active available preview target's capture flow. */
export function captureActivePreviewTarget(): boolean {
  syncAvailability();
  const target = resolveActiveTarget();
  if (!target) return false;
  target.capture();
  return true;
}

/** Whether any registered preview target is currently available. */
export function hasActivePreviewCaptureTarget(): boolean {
  syncAvailability();
  return resolveActiveTarget() !== null;
}

/** Subscribe to registration, disposal and availability changes. */
export function subscribePreviewCaptureTargets(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Clear all registry state between tests. */
export function resetPreviewCaptureTargetsForTests(): void {
  targets.clear();
  availability.clear();
  listeners.clear();
  lastInteractedId = null;
  notifying = false;
}
