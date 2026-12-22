import { parseDiscoveredModels, type DiscoveredModel } from "./model-discovery";
import { parseLocalProbeResponse, type LocalProbeResponse } from "./local-providers";
import {
  parseConnectProviderResponse,
  sanitizeSecretMessage,
  type ConnectProviderRequest,
  type ConnectProviderResponse,
} from "./provider-endpoint";

/**
 * Small fetch layer for endpoint discovery, local probing and the single
 * provider connect route. Every call has a bounded timeout and accepts an
 * external AbortSignal so unmounting the add view cancels pending work.
 */

export interface EndpointFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type EndpointFetch = (
  input: string,
  init?: RequestInit,
) => Promise<EndpointFetchResponse>;

export type EndpointErrorKind =
  | "aborted"
  | "timeout"
  | "network"
  | "http"
  | "invalid-response"
  | "no-models";

export class EndpointRequestError extends Error {
  readonly kind: EndpointErrorKind;
  readonly status?: number;

  constructor(message: string, options: { kind: EndpointErrorKind; status?: number }) {
    super(message);
    this.name = "EndpointRequestError";
    this.kind = options.kind;
    if (options.status !== undefined) this.status = options.status;
  }
}

export function isEndpointAbort(error: unknown): boolean {
  return (error instanceof EndpointRequestError && error.kind === "aborted")
    || (error instanceof Error && error.name === "AbortError");
}

export interface EndpointRequestOptions {
  fetch?: EndpointFetch;
  signal?: AbortSignal;
  timeoutMs?: number;
}

function resolveFetch(fetchImpl?: EndpointFetch): EndpointFetch {
  const impl = fetchImpl ?? (globalThis.fetch as unknown as EndpointFetch | undefined);
  if (!impl) throw new EndpointRequestError("fetch is unavailable", { kind: "network" });
  return impl;
}

function responseError(data: unknown): string | undefined {
  if (!data || typeof data !== "object" || !("error" in data)) return undefined;
  const error = (data as { error?: unknown }).error;
  return typeof error === "string" && error.trim() ? error.trim() : undefined;
}

interface JsonResult {
  response: EndpointFetchResponse;
  data: unknown;
}

async function requestJson(
  url: string,
  init: RequestInit,
  options: EndpointRequestOptions,
): Promise<JsonResult> {
  if (options.signal?.aborted) {
    throw new EndpointRequestError("Request cancelled", { kind: "aborted" });
  }
  const fetchImpl = resolveFetch(options.fetch);
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 15_000;
  let timedOut = false;
  let externalAborted = options.signal?.aborted === true;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => {
    externalAborted = true;
    controller.abort();
  };
  if (options.signal && !options.signal.aborted) {
    options.signal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    return { response, data };
  } catch (error) {
    if (timedOut) throw new EndpointRequestError("Request timed out", { kind: "timeout" });
    if (externalAborted || options.signal?.aborted
      || (error instanceof Error && error.name === "AbortError")) {
      throw new EndpointRequestError("Request cancelled", { kind: "aborted" });
    }
    throw new EndpointRequestError(
      error instanceof Error ? error.message : String(error),
      { kind: "network" },
    );
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/** POST /api/local-providers/probe — fixed loopback presets only, no body parameters. */
export async function probeLocalProviders(
  options: EndpointRequestOptions = {},
): Promise<LocalProbeResponse> {
  const result = await requestJson(
    "/api/local-providers/probe",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    },
    { timeoutMs: 8_000, ...options },
  );
  const detail = responseError(result.data);
  if (!result.response.ok || detail) {
    throw new EndpointRequestError(detail ?? `HTTP ${result.response.status}`, {
      kind: "http",
      status: result.response.status,
    });
  }
  if (!result.data || typeof result.data !== "object") {
    throw new EndpointRequestError("Invalid probe response", { kind: "invalid-response" });
  }
  return parseLocalProbeResponse(result.data);
}

export interface DiscoverEndpointOptions extends EndpointRequestOptions {
  providerName: string;
  baseUrl: string;
  api: string;
  apiKey?: string;
}

/**
 * POST /api/models-config/discover
 * Request: `{ providerName, provider: { baseUrl, api, apiKey? } }`
 * Response: `{ listing, endpoint }` or `{ error }`.
 */
export async function discoverEndpointModels(
  options: DiscoverEndpointOptions,
): Promise<DiscoveredModel[]> {
  const apiKey = options.apiKey?.trim();
  const body = {
    providerName: options.providerName.trim() || "provider",
    provider: {
      baseUrl: options.baseUrl,
      api: options.api,
      ...(apiKey ? { apiKey } : {}),
    },
  };
  const result = await requestJson(
    "/api/models-config/discover",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    { timeoutMs: 12_000, ...options },
  );
  const detail = responseError(result.data);
  if (!result.response.ok || detail) {
    const message = sanitizeSecretMessage(
      detail ?? `HTTP ${result.response.status}`,
      [options.apiKey],
    );
    if (/no models found/i.test(message)) {
      throw new EndpointRequestError(message, {
        kind: "no-models",
        status: result.response.status,
      });
    }
    throw new EndpointRequestError(message, {
      kind: "http",
      status: result.response.status,
    });
  }
  if (!result.data || typeof result.data !== "object") {
    throw new EndpointRequestError("Invalid discovery response", { kind: "invalid-response" });
  }
  const data = result.data as { listing?: unknown; endpoint?: string };
  if (data.listing === undefined) {
    throw new EndpointRequestError("Discovery response has no listing", { kind: "invalid-response" });
  }
  const models = parseDiscoveredModels(data.listing);
  if (models.length === 0) {
    throw new EndpointRequestError("No models found in the upstream response", { kind: "no-models" });
  }
  return models;
}

export interface ConnectEndpointOptions extends EndpointRequestOptions {
  apiKey?: string;
}

/**
 * POST /api/models-config/connect
 * Request: single provider fields (`intent`, `id`, `name`, `api`, `baseUrl`,
 * optional `apiKey`, `models`, and provider extras such as `headers`/`compat`).
 * Response: `{ providerId, status: "created" | "merged", created, provider }`.
 */
export async function connectEndpointProvider(
  request: ConnectProviderRequest,
  options: ConnectEndpointOptions = {},
): Promise<ConnectProviderResponse> {
  const result = await requestJson(
    "/api/models-config/connect",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    },
    { timeoutMs: 20_000, ...options },
  );
  const detail = responseError(result.data);
  if (!result.response.ok || detail) {
    throw new EndpointRequestError(
      sanitizeSecretMessage(
        detail ?? `HTTP ${result.response.status}`,
        [request.apiKey, options.apiKey],
      ),
      { kind: "http", status: result.response.status },
    );
  }
  const parsed = parseConnectProviderResponse(result.data);
  if (!parsed) {
    throw new EndpointRequestError("Invalid connect response", { kind: "invalid-response" });
  }
  return parsed;
}
