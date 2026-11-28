"use client";

import { useSyncExternalStore } from "react";

/**
 * One per-browser preference kept in `localStorage`: a single stored value with
 * the store around it every settings hook used to write for itself — a
 * snapshot, a listener set, `storage` events from other tabs, and an in-memory
 * value that survives a browser refusing to save (a private window, a quota).
 *
 * `apply` runs on the stored value when it is first read and whenever it
 * changes, for a choice that also rewrites the document (a CSS variable, a
 * class on `<html>`).
 *
 * The hook returns the value; the returned object's `set` is the writer.
 */
export interface StoredChoice<T> {
  /** The value now. */
  get: () => T;
  /** Store `value` (or the default, which removes the key) and tell every consumer. */
  set: (value: T) => void;
  /** The React binding: the value, kept in step with other tabs. */
  use: () => T;
  /** Subscribe to changes outside React (a measuring hook, a test). */
  subscribe: (listener: () => void) => () => void;
}

export interface StoredChoiceOptions<T> {
  /** The `localStorage` key. */
  key: string;
  /** The default: what a missing, unreadable or unrecognised key means. */
  fallback: T;
  /** The stored text as a value, or undefined when it is not this choice's. */
  parse: (raw: string) => T | undefined;
  /** The value as stored text. */
  serialize?: (value: T) => string;
  /** The default value is stored as the absence of the key, not as text. */
  removeWhenDefault?: boolean;
  /** Apply the value outside React (the document, a CSS variable). */
  apply?: (value: T) => void;
  /** Whether the value is the default, for `removeWhenDefault`. */
  isDefault?: (value: T) => boolean;
  /** Whether a stored value may replace the current one (a stale write from
   *  another tab, checked by the caller that knows the shape). */
  accept?: (next: T) => boolean;
}

export function createStoredChoice<T>(options: StoredChoiceOptions<T>): StoredChoice<T> {
  const {
    key,
    fallback,
    parse,
    serialize = String,
    removeWhenDefault = true,
    apply,
    isDefault = (value) => value === fallback,
    accept,
  } = options;

  let value: T | null = null;
  const listeners = new Set<() => void>();

  const readStored = (): T => {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw === null) return fallback;
      return parse(raw) ?? fallback;
    } catch {
      return fallback;
    }
  };

  // Read once, apply once: a hook that mounts after a choice was made shows it
  // in its first paint.
  const get = (): T => {
    if (typeof window === "undefined") return fallback;
    if (value === null) {
      value = readStored();
      apply?.(value);
    }
    return value;
  };

  const notify = (): void => {
    for (const listener of listeners) listener();
  };

  const onStorage = (event: StorageEvent): void => {
    if (event.key !== null && event.key !== key) return;
    const next = readStored();
    if (accept && !accept(next)) return;
    if (next === get()) return;
    value = next;
    apply?.(next);
    notify();
  };

  const subscribe = (listener: () => void): (() => void) => {
    if (listeners.size === 0) window.addEventListener("storage", onStorage);
    listeners.add(listener);
    // Apply the stored choice even when no settings panel has ever opened.
    get();
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) window.removeEventListener("storage", onStorage);
    };
  };

  const set = (next: T): void => {
    if (next === get()) return;
    // Keep the choice in memory even when the browser refuses to save it: the
    // page still follows what the user just chose.
    value = next;
    apply?.(next);
    try {
      if (removeWhenDefault && isDefault(next)) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, serialize(next));
    } catch {
      // In memory only.
    }
    notify();
  };

  return {
    get,
    set,
    subscribe,
    use: () => useSyncExternalStore(subscribe, get, () => fallback),
  };
}
