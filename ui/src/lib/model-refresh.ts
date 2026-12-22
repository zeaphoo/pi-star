/**
 * Opportunity-based model-list freshness.
 *
 * Every read of the model list is served from the local `models-store.json`
 * snapshot; this asks the server to refresh only the providers whose snapshot
 * is stale. The server owns the TTL, per-provider backoff and single-flight
 * rules, so repeated triggers from several tabs are cheap.
 */

export const MODELS_REFRESHED_EVENT = "pi-star:models-refreshed";

/** Minimum gap between automatic triggers; an explicit refresh bypasses it. */
const MIN_TRIGGER_INTERVAL_MS = 10_000;

let lastTriggeredAt = 0;
let inFlight: Promise<boolean> | null = null;

function dispatchModelsRefreshed(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(MODELS_REFRESHED_EVENT));
}

/**
 * Ask the server to refresh stale providers in the background.
 * Resolves true when at least one provider's list changed.
 */
export function requestStaleModelRefresh(options: { force?: boolean } = {}): Promise<boolean> {
  if (typeof window === "undefined" || typeof fetch === "undefined") {
    return Promise.resolve(false);
  }
  if (inFlight) return inFlight;
  const now = Date.now();
  if (!options.force && now - lastTriggeredAt < MIN_TRIGGER_INTERVAL_MS) {
    return Promise.resolve(false);
  }
  lastTriggeredAt = now;

  const request = (async (): Promise<boolean> => {
    try {
      const response = await fetch("/api/models/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stale: true }),
      });
      if (!response.ok) return false;
      const data = await response.json().catch(() => null) as { changed?: boolean } | null;
      const changed = data?.changed === true;
      if (changed) dispatchModelsRefreshed();
      return changed;
    } catch {
      return false;
    }
  })();

  inFlight = request;
  void request.finally(() => {
    if (inFlight === request) inFlight = null;
  });
  return request;
}

/** Subscribe to completed background refreshes that changed the list. */
export function onModelsRefreshed(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => listener();
  window.addEventListener(MODELS_REFRESHED_EVENT, handler);
  return () => window.removeEventListener(MODELS_REFRESHED_EVENT, handler);
}
