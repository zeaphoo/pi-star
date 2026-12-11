// One source of truth for the two live gauges a session shows: the composer's
// context and cache chips, the top bar's collapsed usage and the session panel.

export interface CacheTokens {
  input: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * Cache reads over every input-class token: uncached input, cache writes and
 * cache reads. `null` until the session has asked the model for anything.
 */
export function cacheHitRate(tokens: CacheTokens | null | undefined): number | null {
  if (!tokens) return null;
  const total = tokens.input + tokens.cacheRead + tokens.cacheWrite;
  if (!(total > 0)) return null;
  return (tokens.cacheRead / total) * 100;
}

/**
 * Quiet below 70%, amber past 70 and red past 90 — the top bar's thresholds,
 * so one number never reads calm in one place and alarming in another.
 */
export function contextUsageColor(percent: number | null): string {
  if (percent !== null && percent > 90) return "var(--danger)";
  if (percent !== null && percent > 70) return "rgba(234,179,8,0.95)";
  return "var(--text-muted)";
}
