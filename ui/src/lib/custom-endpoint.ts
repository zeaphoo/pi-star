import { isRecord } from "./is-record";
import type { DiscoveredModel } from "./model-discovery";
import {
  analyzeBaseUrl,
  defaultProviderNameFromUrl,
  normalizeBaseUrl,
  sanitizeSecretMessage,
  slugifyProviderId,
  uniqueProviderId,
  uniqueProviderName,
  type BaseUrlInfo,
  type ConnectModelEntry,
  type ConnectProviderRequest,
  type ExistingProviderInfo,
} from "./provider-endpoint";

/** The same four API formats the advanced editor offers. */
export const CUSTOM_API_OPTIONS = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
] as const;

export type CustomApiFormat = typeof CUSTOM_API_OPTIONS[number];

export function isCustomApiFormat(value: string): value is CustomApiFormat {
  return (CUSTOM_API_OPTIONS as readonly string[]).includes(value);
}

export interface ManualModelDraft {
  id: string;
  name: string;
  contextWindow: string;
  maxTokens: string;
  reasoning: boolean;
  image: boolean;
}

export function createManualModelDraft(): ManualModelDraft {
  return { id: "", name: "", contextWindow: "", maxTokens: "", reasoning: false, image: false };
}

export function isBlankManualModelDraft(draft: ManualModelDraft): boolean {
  return !draft.id.trim()
    && !draft.name.trim()
    && !draft.contextWindow.trim()
    && !draft.maxTokens.trim()
    && !draft.reasoning
    && !draft.image;
}

export interface CustomEndpointInput {
  name: string;
  api: string;
  baseUrl: string;
  apiKey: string;
  headers?: Record<string, string>;
  deepseekCompat?: boolean;
  sendSessionAffinityHeaders?: boolean;
  contextWindowOverride?: string;
  samplingParamsText?: string;
  manualModels?: readonly ManualModelDraft[];
}

export type CustomField = "name" | "api" | "baseUrl" | "contextWindow" | "samplingParams" | "models";

export type CustomFieldError =
  | "baseUrlRequired"
  | "baseUrlInvalid"
  | "apiRequired"
  | "apiInvalid"
  | "nameConflict"
  | "contextWindowInvalid"
  | "samplingParamsInvalid"
  | "modelIdRequired"
  | "modelRequired"
  | "modelDuplicate"
  | "modelNumberInvalid";

export interface CustomValidationResult {
  fieldErrors: Partial<Record<CustomField, CustomFieldError>>;
  baseUrl?: BaseUrlInfo;
  reuseProvider?: ExistingProviderInfo;
  defaultName?: string;
  contextWindow?: number;
  samplingParams?: Record<string, unknown>;
  manualModels: ConnectModelEntry[];
}

export function parsePositiveIntegerText(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function parseSamplingParamsText(raw: string | undefined): Record<string, unknown> | undefined | null {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!isRecord(parsed) || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function findReusableCustomProvider(
  existingProviders: readonly ExistingProviderInfo[],
  baseUrl: string,
  api: string,
): ExistingProviderInfo | undefined {
  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) return undefined;
  return existingProviders.find((provider) => (
    normalizeBaseUrl(provider.baseUrl ?? "") === normalized
    && (provider.api ?? "openai-completions") === api
  ));
}

function nameConflict(
  name: string,
  baseUrl: BaseUrlInfo | undefined,
  api: string,
  existingProviders: readonly ExistingProviderInfo[],
): boolean {
  if (!name || !baseUrl) return false;
  const derivedId = slugifyProviderId(name).toLocaleLowerCase();
  const lowerName = name.toLocaleLowerCase();
  const match = existingProviders.find((provider) => (
    provider.id.trim().toLocaleLowerCase() === derivedId
    || (provider.name?.trim().toLocaleLowerCase() ?? "") === lowerName
  ));
  if (!match) return false;
  const sameBase = normalizeBaseUrl(match.baseUrl ?? "") === baseUrl.normalized;
  const sameApi = (match.api ?? "openai-completions") === api;
  return !(sameBase && sameApi);
}

function parseManualModels(
  drafts: readonly ManualModelDraft[] | undefined,
  fieldErrors: Partial<Record<CustomField, CustomFieldError>>,
): ConnectModelEntry[] {
  const entries: ConnectModelEntry[] = [];
  const seen = new Set<string>();
  for (const draft of drafts ?? []) {
    if (isBlankManualModelDraft(draft)) continue;
    const id = draft.id.trim();
    if (!id) {
      fieldErrors.models = fieldErrors.models ?? "modelIdRequired";
      continue;
    }
    if (seen.has(id)) {
      fieldErrors.models = fieldErrors.models ?? "modelDuplicate";
      continue;
    }
    seen.add(id);
    const contextWindow = draft.contextWindow.trim() ? parsePositiveIntegerText(draft.contextWindow) : undefined;
    const maxTokens = draft.maxTokens.trim() ? parsePositiveIntegerText(draft.maxTokens) : undefined;
    if ((draft.contextWindow.trim() && contextWindow === undefined)
      || (draft.maxTokens.trim() && maxTokens === undefined)) {
      fieldErrors.models = fieldErrors.models ?? "modelNumberInvalid";
      continue;
    }
    const entry: ConnectModelEntry = { id };
    if (draft.name.trim()) entry.name = draft.name.trim();
    if (contextWindow !== undefined) entry.contextWindow = contextWindow;
    if (maxTokens !== undefined) entry.maxTokens = maxTokens;
    if (draft.reasoning) entry.reasoning = true;
    if (draft.image) entry.input = ["text", "image"];
    entries.push(entry);
  }
  return entries;
}

export function validateCustomEndpoint(
  input: CustomEndpointInput,
  existingProviders: readonly ExistingProviderInfo[] = [],
): CustomValidationResult {
  const fieldErrors: Partial<Record<CustomField, CustomFieldError>> = {};
  const analysis = analyzeBaseUrl(input.baseUrl);
  let baseUrl: BaseUrlInfo | undefined;
  if (!analysis.ok) {
    fieldErrors.baseUrl = analysis.reason === "empty" ? "baseUrlRequired" : "baseUrlInvalid";
  } else {
    baseUrl = analysis.info;
  }

  const api = input.api.trim();
  if (!api) fieldErrors.api = "apiRequired";
  else if (!isCustomApiFormat(api)) fieldErrors.api = "apiInvalid";

  const name = input.name.trim();
  if (name && baseUrl && isCustomApiFormat(api)
    && nameConflict(name, baseUrl, api, existingProviders)) {
    fieldErrors.name = "nameConflict";
  }

  let contextWindow: number | undefined;
  const overrideText = input.contextWindowOverride?.trim() ?? "";
  if (overrideText) {
    contextWindow = parsePositiveIntegerText(overrideText);
    if (contextWindow === undefined) fieldErrors.contextWindow = "contextWindowInvalid";
  }

  const samplingParams = parseSamplingParamsText(input.samplingParamsText);
  if (samplingParams === null) fieldErrors.samplingParams = "samplingParamsInvalid";

  const manualModels = parseManualModels(input.manualModels, fieldErrors);

  const defaultName = baseUrl
    ? uniqueProviderName(defaultProviderNameFromUrl(baseUrl.normalized), existingProviders)
    : undefined;
  const reuseProvider = baseUrl && isCustomApiFormat(api)
    ? findReusableCustomProvider(existingProviders, baseUrl.normalized, api)
    : undefined;

  return {
    fieldErrors,
    ...(baseUrl ? { baseUrl } : {}),
    ...(reuseProvider ? { reuseProvider } : {}),
    ...(defaultName ? { defaultName } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(samplingParams ? { samplingParams } : {}),
    manualModels,
  };
}

export function mergeConnectModels(
  discovered: readonly DiscoveredModel[],
  manual: readonly ConnectModelEntry[],
): ConnectModelEntry[] {
  const merged = new Map<string, ConnectModelEntry>();
  for (const model of discovered) {
    const id = model.id.trim();
    if (!id) continue;
    merged.set(id, { ...model, id });
  }
  for (const model of manual) {
    const rawId = typeof model.id === "string" ? model.id.trim() : "";
    if (!rawId) continue;
    const previous = merged.get(rawId) ?? {};
    merged.set(rawId, { ...previous, ...model, id: rawId });
  }
  return [...merged.values()];
}

export interface BuildCustomConnectOptions {
  input: CustomEndpointInput;
  existingProviders?: readonly ExistingProviderInfo[];
  discoveredModels?: readonly DiscoveredModel[];
}

export function buildCustomConnectRequest(
  options: BuildCustomConnectOptions,
): { ok: true; request: ConnectProviderRequest; validation: CustomValidationResult }
  | { ok: false; validation: CustomValidationResult } {
  const existingProviders = options.existingProviders ?? [];
  const validation = validateCustomEndpoint(options.input, existingProviders);
  if (Object.keys(validation.fieldErrors).length > 0) {
    return { ok: false, validation };
  }
  const baseUrl = validation.baseUrl!.normalized;
  const api = options.input.api.trim();
  const explicitName = options.input.name.trim();
  const name = explicitName || validation.defaultName || defaultProviderNameFromUrl(baseUrl);
  const reuse = validation.reuseProvider;
  const id = reuse
    ? reuse.id
    : uniqueProviderId(
        slugifyProviderId(explicitName || name),
        existingProviders.map((provider) => provider.id),
      );

  const models = mergeConnectModels(options.discoveredModels ?? [], validation.manualModels);
  if (validation.samplingParams) {
    for (const model of models) model.samplingParams = validation.samplingParams;
  }

  const modelOverrides: Record<string, unknown> = {};
  if (validation.contextWindow !== undefined) {
    for (const model of models) {
      const idValue = typeof model.id === "string" ? model.id : "";
      if (!idValue) continue;
      modelOverrides[idValue] = { contextWindow: validation.contextWindow };
    }
  }

  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(options.input.headers ?? {})) {
    if (!key.trim()) continue;
    headers[key.trim()] = value;
  }
  const compat: Record<string, unknown> = {};
  if (options.input.deepseekCompat) {
    compat.thinkingFormat = "deepseek";
    compat.requiresReasoningContentOnAssistantMessages = true;
  }
  if (options.input.sendSessionAffinityHeaders) {
    compat.sendSessionAffinityHeaders = true;
  }

  const apiKey = options.input.apiKey.trim();
  const request: ConnectProviderRequest = {
    intent: "custom",
    id,
    name,
    api,
    baseUrl,
    ...(apiKey ? { apiKey } : {}),
    ...(models.length > 0 ? { models } : {}),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    ...(Object.keys(compat).length > 0 ? { compat } : {}),
    ...(Object.keys(modelOverrides).length > 0 ? { modelOverrides } : {}),
  };
  return { ok: true, request, validation };
}

export function sanitizeEndpointErrorMessage(message: string, apiKey: string | undefined): string {
  return sanitizeSecretMessage(message, [apiKey]);
}
