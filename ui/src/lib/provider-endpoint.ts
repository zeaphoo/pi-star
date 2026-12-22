import { isRecord } from "./is-record";

/**
 * Shared pure helpers for connecting a single provider endpoint.
 *
 * Base URL normalization mirrors the server's `normalize_base_url` closely
 * enough that the browser can reuse an existing provider before submitting.
 * The connect route remains the source of truth and performs the same
 * normalization again under the models.json write lock.
 */

export interface ExistingProviderInfo {
  id: string;
  name?: string;
  baseUrl?: string;
  api?: string;
}

export type ConnectModelEntry = Record<string, unknown>;

export interface ConnectProviderRequest {
  intent?: string;
  id?: string;
  name?: string;
  api?: string;
  baseUrl?: string;
  apiKey?: string;
  models?: ConnectModelEntry[];
  headers?: Record<string, string>;
  compat?: Record<string, unknown>;
  modelOverrides?: Record<string, unknown>;
}

export interface ConnectProviderResponse {
  providerId: string;
  status: "created" | "merged";
  created: boolean;
  provider?: Record<string, unknown>;
}

export type BaseUrlFailure = "empty" | "scheme" | "invalid";

export interface BaseUrlInfo {
  normalized: string;
  hostname: string;
  loopback: boolean;
  plainHttp: boolean;
}

export type BaseUrlAnalysis =
  | { ok: true; info: BaseUrlInfo }
  | { ok: false; reason: BaseUrlFailure };

/** Only the exact loopback names the local probe may claim are auto-detected. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

/** Same shape as the server: lower-case scheme/host, no default port, no trailing slashes. */
export function normalizeBaseUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (trimmed.includes("?") || trimmed.includes("#")) return null;
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(trimmed);
  if (!schemeMatch) return null;
  const scheme = schemeMatch[1].toLowerCase();
  if (scheme !== "http" && scheme !== "https") return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (!url.hostname) return null;
  if (url.username || url.password) return null;
  if (url.search || url.hash) return null;
  if (url.port === "0") return null;
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.protocol}//${url.host}${path}`;
}

export function analyzeBaseUrl(raw: string): BaseUrlAnalysis {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, reason: "empty" };
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(trimmed);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme !== "http" && scheme !== "https") return { ok: false, reason: "scheme" };
  }
  const normalized = normalizeBaseUrl(trimmed);
  if (!normalized) return { ok: false, reason: "invalid" };
  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  const hostname = url.hostname;
  return {
    ok: true,
    info: {
      normalized,
      hostname,
      loopback: isLoopbackHost(hostname),
      plainHttp: url.protocol === "http:",
    },
  };
}

export function baseUrlsEqual(left: string | undefined, right: string | undefined): boolean {
  if (!left || !right) return false;
  const normalizedLeft = normalizeBaseUrl(left);
  const normalizedRight = normalizeBaseUrl(right);
  return normalizedLeft !== null && normalizedLeft === normalizedRight;
}

export function findProviderByBaseUrl<T extends ExistingProviderInfo>(
  existing: readonly T[],
  baseUrl: string | undefined,
): T | undefined {
  if (!baseUrl) return undefined;
  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) return undefined;
  return existing.find((provider) => normalizeBaseUrl(provider.baseUrl ?? "") === normalized);
}

/** Matches the server's `slugify_provider_id`: ASCII alphanumerics, dash separators. */
export function slugifyProviderId(raw: string): string {
  let out = "";
  let separator = false;
  for (const ch of raw.trim()) {
    if (/^[a-zA-Z0-9]$/.test(ch)) {
      out += ch.toLowerCase();
      separator = false;
    } else if (out && !separator) {
      out += "-";
      separator = true;
    }
  }
  const trimmed = out.replace(/^-+|-+$/g, "");
  return trimmed || "provider";
}

export function uniqueProviderId(base: string, existingIds: readonly string[]): string {
  const taken = new Set(existingIds);
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

/** Default display name from a URL's hostname (without IPv6 brackets). */
export function defaultProviderNameFromUrl(raw: string): string {
  const analysis = analyzeBaseUrl(raw);
  if (!analysis.ok) return "custom";
  const hostname = analysis.info.hostname.replace(/^\[|\]$/g, "").trim();
  return hostname || "custom";
}

export function uniqueProviderName(base: string, existing: readonly ExistingProviderInfo[]): string {
  const taken = new Set<string>();
  for (const provider of existing) {
    taken.add(provider.id.trim().toLocaleLowerCase());
    if (provider.name?.trim()) taken.add(provider.name.trim().toLocaleLowerCase());
  }
  const clean = base.trim() || "custom";
  if (!taken.has(clean.toLocaleLowerCase())) return clean;
  let suffix = 2;
  while (taken.has(`${clean}-${suffix}`.toLocaleLowerCase())) suffix += 1;
  return `${clean}-${suffix}`;
}

export function parseConnectProviderResponse(value: unknown): ConnectProviderResponse | null {
  if (!isRecord(value)) return null;
  const providerId = typeof value.providerId === "string" ? value.providerId.trim() : "";
  if (!providerId) return null;
  const rawStatus = value.status;
  const status = rawStatus === "merged" ? "merged" : rawStatus === "created" ? "created" : null;
  if (!status) return null;
  const created = typeof value.created === "boolean" ? value.created : status === "created";
  const provider = isRecord(value.provider) ? value.provider as Record<string, unknown> : undefined;
  return { providerId, status, created, ...(provider ? { provider } : {}) };
}

/** Remove literal credential values from any error text before it reaches the UI. */
export function sanitizeSecretMessage(message: string, secrets: readonly (string | undefined)[]): string {
  let sanitized = message;
  for (const raw of secrets) {
    const secret = raw?.trim();
    if (!secret || secret.length < 3) continue;
    sanitized = sanitized.split(secret).join("***");
  }
  return sanitized;
}
