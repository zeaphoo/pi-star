import type { EnabledModelsModelView, EnabledModelsProviderView, EnabledModelsView } from "./enabled-models";
import type { MessageKey } from "./i18n/types";
import { providerRecommendedModels } from "./provider-catalog";

/**
 * "Connect and use" orchestration.
 *
 * The caller has already persisted the credential / provider entry by the time
 * this module runs. It then performs the fixed, idempotent sequence:
 *
 *   1. refresh/discover the provider's models (bounded timeout; failure is a
 *      retryable warning, never a failure of the saved credential),
 *   2. read `/api/models/enabled` and only open the provider when the current
 *      `enabledModels` scope would hide every model of this provider,
 *   3. read `/api/models` and set a default model only when none exists.
 *
 * All requests use the shapes already implemented by the Rust routes:
 * - `POST /api/models/refresh` `{ provider }` -> `{ completed, changed, reason?, error?, models? }`
 * - `GET /api/models/enabled` -> `EnabledModelsView`
 * - `PUT /api/models/enabled` `{ op: "provider", provider, enabled, cwd? }` -> `EnabledModelsView`
 * - `GET /api/models` -> `ModelsData` (`defaultModel: { provider, modelId } | null`)
 * - `PUT /api/models/default` `{ provider, modelId, cwd? }` -> `{ ok: true }`
 *
 * Note on detecting an existing default: the existing `GET /api/models` route
 * returns a resolved `defaultModel` that falls back to the first visible model
 * when no explicit default setting exists. There is no route exposing the raw
 * `defaultProvider` / `defaultModel` settings, so this module treats any
 * non-null `defaultModel` as an existing default and never replaces it. That is
 * the conservative choice: a user's default is preserved, and tests inject a
 * null `defaultModel` to exercise the fallback-setting path.
 */

export interface ModelSetupHttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type ModelSetupFetch = (
  input: string,
  init?: RequestInit,
) => Promise<ModelSetupHttpResponse>;

export type ModelSetupStage =
  | "discovery"
  | "enabled"
  | "enable-provider"
  | "models"
  | "default-model";

export class ModelSetupRequestError extends Error {
  readonly stage: ModelSetupStage;
  readonly timeout: boolean;
  readonly status?: number;

  constructor(
    message: string,
    options: { stage: ModelSetupStage; timeout?: boolean; status?: number },
  ) {
    super(message);
    this.name = "ModelSetupRequestError";
    this.stage = options.stage;
    this.timeout = options.timeout === true;
    if (options.status !== undefined) this.status = options.status;
  }
}

export type ModelDiscoveryWarningReason =
  | "timeout"
  | "offline"
  | "runtime"
  | "incomplete"
  | "http"
  | "network";

export interface ModelDiscoveryWarning {
  kind: "discovery";
  /** Discovery is always safe to retry without re-entering the credential. */
  retryable: true;
  reason: ModelDiscoveryWarningReason;
  detail?: string;
}

export interface ModelSetupDefaultModel {
  provider: string;
  modelId: string;
  /** True when this setup run selected and saved the default. */
  autoSet: boolean;
}

export interface ModelSetupSummary {
  providerId: string;
  providerName: string;
  /** Models the provider catalog lists for this provider after discovery. */
  discoveredCount: number;
  /** Models enabled for the selector after optional scope correction. */
  enabledCount: number;
  defaultModel: ModelSetupDefaultModel | null;
  discoveryWarning: ModelDiscoveryWarning | null;
  /** True when this run called the provider enable operation. */
  enabledScopeAdjusted: boolean;
  /** True when retrying only the discovery step is offered. */
  canRetryDiscovery: boolean;
  /** True when at least one model of this provider is enabled. */
  hasAvailableModels: boolean;
}

export interface ModelSetupActionAvailability {
  startUsing: {
    available: boolean;
    labelKey: MessageKey;
    /** Closes Settings and relies on the existing modelsRefreshKey reload. */
    closeSettings: true;
    refreshModels: true;
  };
  viewModels: {
    available: boolean;
    labelKey: MessageKey;
    providerId: string;
    destination: { type: "provider-detail"; providerId: string };
  };
  retryDiscovery: {
    available: boolean;
    labelKey: MessageKey;
  };
  addModelsManually: {
    available: boolean;
    labelKey: MessageKey;
    providerId: string;
  };
  changeDefault: {
    available: boolean;
    labelKey: MessageKey;
    providerId: string;
  };
}

/** Done-summary action descriptors; labels are typed message keys. */
export function modelSetupSummaryActions(summary: ModelSetupSummary): ModelSetupActionAvailability {
  const hasDiscoveryWarning = summary.discoveryWarning !== null;
  return {
    startUsing: {
      available: true,
      labelKey: "models.setup.startUsing",
      closeSettings: true,
      refreshModels: true,
    },
    viewModels: {
      available: true,
      labelKey: "models.setup.viewModels",
      providerId: summary.providerId,
      destination: { type: "provider-detail", providerId: summary.providerId },
    },
    retryDiscovery: {
      available: summary.canRetryDiscovery,
      labelKey: "models.setup.retryDiscovery",
    },
    addModelsManually: {
      available: hasDiscoveryWarning || summary.discoveredCount === 0,
      labelKey: "models.setup.addModelsManually",
      providerId: summary.providerId,
    },
    changeDefault: {
      available: summary.defaultModel !== null,
      labelKey: "models.setup.changeDefault",
      providerId: summary.providerId,
    },
  };
}

// ── Summary / action state machine ────────────────────────────────────────────

export type ModelSetupStatus = "idle" | "connecting" | "done" | "error" | "starting" | "viewing";
export type ModelSetupAction = "start-using" | "view-models";

export type ModelSetupActionEffect =
  | { type: "close-settings"; refreshModels: true; providerId: string }
  | { type: "open-provider-detail"; providerId: string };

export interface ModelSetupState {
  status: ModelSetupStatus;
  providerId: string | null;
  providerName: string | null;
  summary: ModelSetupSummary | null;
  error: string | null;
  actionEffect: ModelSetupActionEffect | null;
  canRetryDiscovery: boolean;
}

export type ModelSetupEvent =
  | { type: "begin"; providerId: string; providerName: string }
  | { type: "done"; summary: ModelSetupSummary }
  | { type: "fail"; message: string }
  | { type: "retry-discovery" }
  | { type: "action"; action: ModelSetupAction }
  | { type: "reset" };

export function createModelSetupState(): ModelSetupState {
  return {
    status: "idle",
    providerId: null,
    providerName: null,
    summary: null,
    error: null,
    actionEffect: null,
    canRetryDiscovery: false,
  };
}

/**
 * Pure state transitions for the connect flow's status panel.
 * `start-using` and `view-models` are only actionable from the done summary.
 */
export function reduceModelSetupState(
  state: ModelSetupState,
  event: ModelSetupEvent,
): ModelSetupState {
  switch (event.type) {
    case "reset":
      return createModelSetupState();
    case "begin":
      return {
        ...createModelSetupState(),
        status: "connecting",
        providerId: event.providerId,
        providerName: event.providerName,
      };
    case "retry-discovery":
      if (!state.providerId) return state;
      return {
        ...state,
        status: "connecting",
        summary: null,
        error: null,
        actionEffect: null,
        canRetryDiscovery: false,
      };
    case "done":
      return {
        status: "done",
        providerId: event.summary.providerId,
        providerName: event.summary.providerName,
        summary: event.summary,
        error: null,
        actionEffect: null,
        canRetryDiscovery: event.summary.canRetryDiscovery,
      };
    case "fail":
      return {
        ...state,
        status: "error",
        error: event.message,
        actionEffect: null,
        canRetryDiscovery: false,
      };
    case "action": {
      if (state.status !== "done" || !state.summary) return state;
      if (event.action === "start-using") {
        return {
          ...state,
          status: "starting",
          actionEffect: {
            type: "close-settings",
            refreshModels: true,
            providerId: state.summary.providerId,
          },
        };
      }
      return {
        ...state,
        status: "viewing",
        actionEffect: {
          type: "open-provider-detail",
          providerId: state.summary.providerId,
        },
      };
    }
  }
}

// ── Executor ──────────────────────────────────────────────────────────────────

export interface RunModelSetupOptions {
  providerId: string;
  providerName: string;
  cwd?: string | null;
  /** Injectable fetch for tests; defaults to the global fetch. */
  fetch?: ModelSetupFetch;
  /** Bounded timeout for the discovery request; default 10s. */
  discoveryTimeoutMs?: number;
  /** Bounded timeout for the enabled/models/default requests; default 10s. */
  requestTimeoutMs?: number;
  /** Explicit recommendation override; defaults to the static catalog. */
  recommendedModels?: readonly string[];
}

interface JsonResult {
  response: ModelSetupHttpResponse;
  data: unknown;
}

function hasFetchInitSignal(init: RequestInit): RequestInit {
  return init;
}

async function requestJson(
  fetchImpl: ModelSetupFetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  stage: ModelSetupStage,
): Promise<JsonResult> {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = (async (): Promise<JsonResult> => {
    const response = await fetchImpl(url, hasFetchInitSignal({
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
    }));
    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    return { response, data };
  })();
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller?.abort();
      reject(new ModelSetupRequestError("Request timed out", { stage, timeout: true }));
    }, timeoutMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } catch (error) {
    if (error instanceof ModelSetupRequestError) throw error;
    if (error instanceof Error && error.name === "AbortError") {
      throw new ModelSetupRequestError("Request timed out", { stage, timeout: true });
    }
    throw new ModelSetupRequestError(
      error instanceof Error ? error.message : String(error),
      { stage },
    );
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function responseError(data: unknown): string | undefined {
  if (!data || typeof data !== "object" || !("error" in data)) return undefined;
  const error = (data as { error?: unknown }).error;
  return typeof error === "string" && error.trim() ? error.trim() : undefined;
}

async function assertOk(result: JsonResult, stage: ModelSetupStage): Promise<void> {
  const detail = responseError(result.data);
  if (!result.response.ok || detail) {
    throw new ModelSetupRequestError(
      detail ?? `HTTP ${result.response.status}`,
      { stage, status: result.response.status },
    );
  }
}

function jsonHeaders(): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  };
}

interface RefreshPayload {
  completed?: boolean;
  changed?: boolean;
  reason?: string;
  error?: string;
  models?: number;
}

async function discoverModels(
  fetchImpl: ModelSetupFetch,
  providerId: string,
  timeoutMs: number,
): Promise<ModelDiscoveryWarning | null> {
  try {
    const result = await requestJson(
      fetchImpl,
      "/api/models/refresh",
      {
        ...jsonHeaders(),
        body: JSON.stringify({ provider: providerId }),
      },
      timeoutMs,
      "discovery",
    );
    const data = (result.data && typeof result.data === "object"
      ? result.data
      : {}) as RefreshPayload;
    const detail = responseError(result.data) ?? (typeof data.error === "string" ? data.error : undefined);
    if (!result.response.ok) {
      return {
        kind: "discovery",
        retryable: true,
        reason: "http",
        detail: detail ?? `HTTP ${result.response.status}`,
      };
    }
    if (detail) {
      return { kind: "discovery", retryable: true, reason: "http", detail };
    }
    if (data.reason === "offline") {
      return { kind: "discovery", retryable: true, reason: "offline" };
    }
    if (data.reason === "runtime") {
      return { kind: "discovery", retryable: true, reason: "runtime" };
    }
    if (data.completed === false) {
      return { kind: "discovery", retryable: true, reason: "incomplete" };
    }
    return null;
  } catch (error) {
    if (error instanceof ModelSetupRequestError) {
      return {
        kind: "discovery",
        retryable: true,
        reason: error.timeout ? "timeout" : "network",
        ...(error.message ? { detail: error.message } : {}),
      };
    }
    return {
      kind: "discovery",
      retryable: true,
      reason: "network",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

function isProviderEnabled(view: EnabledModelsView | null | undefined, model: EnabledModelsModelView): boolean {
  return view?.allEnabled === true || model.enabled === true;
}

function findProviderView(
  view: EnabledModelsView | null | undefined,
  providerId: string,
): EnabledModelsProviderView | undefined {
  const providers = Array.isArray(view?.providers) ? view.providers : [];
  return providers.find((provider) => provider.id === providerId);
}

/**
 * Deterministic default-model choice: the first enabled model matching the
 * static catalog's `recommendedModels` order, else the first enabled model in
 * the provider's own list order (the API's model list order).
 */
export function selectDefaultModelCandidate(options: {
  providerId: string;
  view: EnabledModelsView | null;
  provider?: EnabledModelsProviderView | null;
  recommendedModels?: readonly string[];
}): EnabledModelsModelView | null {
  const provider = options.provider ?? findProviderView(options.view, options.providerId);
  if (!provider || !Array.isArray(provider.models)) return null;
  const enabledModels = provider.models.filter((model) => isProviderEnabled(options.view, model));
  if (enabledModels.length === 0) return null;

  const recommended = options.recommendedModels ?? providerRecommendedModels(options.providerId);
  for (const modelId of recommended) {
    const match = enabledModels.find((model) => (
      model.id === modelId
      || model.ref === modelId
      || model.ref === `${options.providerId}/${modelId}`
    ));
    if (match) return match;
  }
  return enabledModels[0] ?? null;
}

interface ModelsPayload {
  defaultModel?: { provider?: unknown; modelId?: unknown } | null;
}

function readDefaultModel(data: unknown): { provider: string; modelId: string } | null {
  if (!data || typeof data !== "object") return null;
  const raw = (data as ModelsPayload).defaultModel;
  if (!raw || typeof raw !== "object") return null;
  const provider = typeof raw.provider === "string" ? raw.provider.trim() : "";
  const modelId = typeof raw.modelId === "string" ? raw.modelId.trim() : "";
  if (!provider || !modelId) return null;
  return { provider, modelId };
}

function enabledCountOf(view: EnabledModelsView | null, provider: EnabledModelsProviderView | undefined): number {
  if (!provider) return 0;
  if (typeof provider.enabledCount === "number") return provider.enabledCount;
  if (!Array.isArray(provider.models)) return 0;
  return provider.models.filter((model) => isProviderEnabled(view, model)).length;
}

export async function runModelSetup(options: RunModelSetupOptions): Promise<ModelSetupSummary> {
  const fetchImpl = options.fetch ?? (globalThis.fetch as unknown as ModelSetupFetch | undefined);
  if (!fetchImpl) throw new Error("fetch is unavailable");
  const providerId = options.providerId.trim();
  if (!providerId) throw new Error("providerId is required");
  const providerName = options.providerName.trim() || providerId;
  const cwd = options.cwd?.trim() ?? "";
  const discoveryTimeoutMs = options.discoveryTimeoutMs ?? 10_000;
  const requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
  const withCwd = (url: string) => (cwd ? `${url}${url.includes("?") ? "&" : "?"}cwd=${encodeURIComponent(cwd)}` : url);
  const withCwdBody = <T extends Record<string, unknown>>(body: T): T & { cwd?: string } => (
    cwd ? { ...body, cwd } : body
  );

  // 1. Refresh/discover. Failure never fails the saved credential.
  const discoveryWarning = await discoverModels(fetchImpl, providerId, discoveryTimeoutMs);

  // 2. Read the enabled scope and only open this provider when it is hidden.
  const enabledResult = await requestJson(
    fetchImpl,
    withCwd("/api/models/enabled"),
    { method: "GET" },
    requestTimeoutMs,
    "enabled",
  );
  await assertOk(enabledResult, "enabled");
  let enabledView = enabledResult.data as EnabledModelsView;
  let providerView = findProviderView(enabledView, providerId);
  let enabledScopeAdjusted = false;
  const knownModels = Array.isArray(providerView?.models) ? providerView!.models.length : 0;
  const hiddenByScope = enabledView?.allEnabled !== true
    && knownModels > 0
    && enabledCountOf(enabledView, providerView) === 0;
  if (hiddenByScope && enabledView?.editable !== false) {
    const putResult = await requestJson(
      fetchImpl,
      "/api/models/enabled",
      {
        ...jsonHeaders(),
        method: "PUT",
        body: JSON.stringify(withCwdBody({
          op: "provider",
          provider: providerId,
          enabled: true,
        })),
      },
      requestTimeoutMs,
      "enable-provider",
    );
    await assertOk(putResult, "enable-provider");
    enabledScopeAdjusted = true;
    if (putResult.data && typeof putResult.data === "object") {
      enabledView = putResult.data as EnabledModelsView;
      providerView = findProviderView(enabledView, providerId) ?? providerView;
    }
  }

  // 3. Read the current default. Non-null means an existing (or resolved)
  // default and is never replaced; see the module comment about the API
  // fallback when no explicit default setting exists.
  const modelsResult = await requestJson(
    fetchImpl,
    withCwd("/api/models"),
    { method: "GET" },
    requestTimeoutMs,
    "models",
  );
  await assertOk(modelsResult, "models");
  const existingDefault = readDefaultModel(modelsResult.data);
  let defaultModel: ModelSetupDefaultModel | null = existingDefault
    ? { provider: existingDefault.provider, modelId: existingDefault.modelId, autoSet: false }
    : null;

  if (!existingDefault) {
    const candidate = selectDefaultModelCandidate({
      providerId,
      view: enabledView,
      provider: providerView,
      recommendedModels: options.recommendedModels ?? providerRecommendedModels(providerId),
    });
    if (candidate) {
      const putResult = await requestJson(
        fetchImpl,
        "/api/models/default",
        {
          ...jsonHeaders(),
          method: "PUT",
          body: JSON.stringify(withCwdBody({
            provider: providerId,
            modelId: candidate.id,
          })),
        },
        requestTimeoutMs,
        "default-model",
      );
      await assertOk(putResult, "default-model");
      defaultModel = { provider: providerId, modelId: candidate.id, autoSet: true };
    }
  }

  const discoveredCount = Array.isArray(providerView?.models) ? providerView!.models.length : 0;
  const enabledCount = enabledCountOf(enabledView, providerView);
  return {
    providerId,
    providerName,
    discoveredCount,
    enabledCount,
    defaultModel,
    discoveryWarning,
    enabledScopeAdjusted,
    canRetryDiscovery: discoveryWarning !== null,
    hasAvailableModels: enabledCount > 0,
  };
}

/**
 * Retry only the discovery/setup sequence after a failed model-list fetch.
 * The credential is already saved; the flow is idempotent, so enabled-scope
 * correction and default selection are not repeated when already satisfied.
 */
export function retryModelSetupDiscovery(options: RunModelSetupOptions): Promise<ModelSetupSummary> {
  return runModelSetup(options);
}
