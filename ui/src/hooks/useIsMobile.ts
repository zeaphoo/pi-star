"use client";

import { useSyncExternalStore } from "react";

// Mobile breakpoint shared with app/globals.css (max-width: 640px).
const MOBILE_QUERY = "(max-width: 640px)";
// Narrow phones keep secondary toolbar actions behind the More button.
const NARROW_MOBILE_QUERY = "(max-width: 480px)";
// Touch-sized sidebar rows: a phone, or any screen whose pointer is a finger.
// The row-size switch of app/globals.css (--row-height, --file-row-height).
export const TOUCH_ROWS_QUERY = "(max-width: 640px), (pointer: coarse)";

function subscribeToQuery(query: string, cb: () => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const mql = window.matchMedia(query);
  mql.addEventListener("change", cb);
  return () => mql.removeEventListener("change", cb);
}

function queryMatches(query: string): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia(query).matches;
}

const subscribeMobile = (cb: () => void) => subscribeToQuery(MOBILE_QUERY, cb);
const getMobileSnapshot = () => queryMatches(MOBILE_QUERY);
const subscribeNarrowMobile = (cb: () => void) => subscribeToQuery(NARROW_MOBILE_QUERY, cb);
const getNarrowMobileSnapshot = () => queryMatches(NARROW_MOBILE_QUERY);
const subscribeTouchRows = (cb: () => void) => subscribeToQuery(TOUCH_ROWS_QUERY, cb);
const getTouchRowsSnapshot = () => queryMatches(TOUCH_ROWS_QUERY);

function getServerSnapshot(): boolean {
  return false;
}

function subscribeToResize(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("resize", cb);
  return () => window.removeEventListener("resize", cb);
}

const getViewportWidth = () => (typeof window === "undefined" ? 0 : window.innerWidth);

/**
 * The viewport's width in CSS pixels. Zero until hydration, so anything that
 * only appears on wide screens stays hidden in the server's markup.
 */
export function useViewportWidth(): number {
  return useSyncExternalStore(subscribeToResize, getViewportWidth, () => 0);
}

/**
 * Returns true when the viewport is at or below the mobile breakpoint.
 * SSR-safe: renders as desktop (false) on the server and first client paint,
 * then syncs to the real viewport after hydration.
 */
export function useIsMobile(): boolean {
  return useSyncExternalStore(subscribeMobile, getMobileSnapshot, getServerSnapshot);
}

/** Returns true when the compact mobile toolbar should collapse extra actions. */
export function useIsNarrowMobile(): boolean {
  return useSyncExternalStore(subscribeNarrowMobile, getNarrowMobileSnapshot, getServerSnapshot);
}

/**
 * Returns true while the sidebar's lists use touch-sized rows (the CSS row
 * tokens' media query), so a tablet's session list and file tree agree on
 * their heights. SSR-safe as useIsMobile.
 */
export function useTouchRows(): boolean {
  return useSyncExternalStore(subscribeTouchRows, getTouchRowsSnapshot, getServerSnapshot);
}
