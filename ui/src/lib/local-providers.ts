import type { MessageKey } from "./i18n/types";
import type { DiscoveredModel } from "./model-discovery";
import { isRecord } from "./is-record";
import {
  analyzeBaseUrl,
  defaultProviderNameFromUrl,
  findProviderByBaseUrl,
  normalizeBaseUrl,
  slugifyProviderId,
  uniqueProviderId,
  uniqueProviderName,
  type ConnectModelEntry,
  type ConnectProviderRequest,
  type ExistingProviderInfo,
} from "./provider-endpoint";

/** Fixed local runtime presets displayed and used for one-click connections. */
export interface LocalProviderPreset {
  kind: string;
  providerId: string;
  nameKey: MessageKey;
  docsUrl: string;
  commands: readonly string[];
}

export const LOCAL_PROVIDER_PRESETS: readonly LocalProviderPreset[] = [
  {
    kind: "ollama",
    providerId: "ollama",
    nameKey: "models.setup.local.presetOllama",
    docsUrl: "https://docs.ollama.com/",
    commands: ["ollama serve"],
  },
  {
    kind: "lm-studio",
    providerId: "lm-studio",
    nameKey: "models.setup.local.presetLmStudio",
    docsUrl: "https://lmstudio.ai/docs/developer/core/server",
    commands: ["lms server start"],
  },
  {
    kind: "llama-cpp",
    providerId: "llama-cpp",
    nameKey: "models.setup.local.presetLlamaCpp",
    docsUrl: "https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md",
    commands: ["llama-server -m model.gguf --port 8080"],
  },
  {
    kind: "vllm",
    providerId: "vllm",
    nameKey: "models.setup.local.presetVllm",
    docsUrl: "https://docs.vllm.ai/",
    commands: ["vllm serve <model> --port 8000"],
  },
  {
    kind: "sglang",
    providerId: "sglang",
    nameKey: "models.setup.local.presetSglang",
    docsUrl: "https://docs.sglang.ai/",
    commands: ["python -m sglang.launch_server --model-path <model> --port 30000"],
  },
  {
    kind: "localai",
    providerId: "localai",
    nameKey: "models.setup.local.presetLocalAi",
    docsUrl: "https://localai.io/",
    commands: ["local-ai run"],
  },
  {
    kind: "openai-compatible",
    providerId: "openai-compatible",
    nameKey: "models.setup.local.presetOpenAiCompatible",
    docsUrl: "https://platform.openai.com/docs/api-reference/models",
    commands: [],
  },
];

const FALLBACK_PRESET = LOCAL_PROVIDER_PRESETS[LOCAL_PROVIDER_PRESETS.length - 1];

export function localPresetForKind(kind: string): LocalProviderPreset {
  return LOCAL_PROVIDER_PRESETS.find((preset) => preset.kind === kind) ?? FALLBACK_PRESET;
}

/** The three runtimes shown in the not-found start hints (per spec). */
export const LOCAL_START_HINT_KINDS = ["ollama", "lm-studio", "llama-cpp"] as const;

export function localStartHintPresets(): LocalProviderPreset[] {
  return LOCAL_START_HINT_KINDS.map((kind) => localPresetForKind(kind));
}

export interface LocalProbeCandidate {
  kind: string;
  name: string;
  baseUrl: string;
  modelCount: number;
  models: string[];
}

export interface LocalProbeResult {
  kind: string;
  name: string;
  baseUrl: string;
  reachable: boolean;
  error: string | null;
}

export interface LocalProbeResponse {
  candidates: LocalProbeCandidate[];
  results: LocalProbeResult[];
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function parseLocalProbeResponse(value: unknown): LocalProbeResponse {
  if (!isRecord(value)) return { candidates: [], results: [] };
  const rawCandidates = Array.isArray(value.candidates) ? value.candidates : [];
  const candidates: LocalProbeCandidate[] = [];
  for (const raw of rawCandidates) {
    if (!isRecord(raw)) continue;
    const kind = stringValue(raw.kind);
    const baseUrl = stringValue(raw.baseUrl);
    const name = stringValue(raw.name) || kind;
    if (!kind || !baseUrl) continue;
    const models = Array.isArray(raw.models)
      ? raw.models.map(stringValue).filter(Boolean)
      : [];
    const modelCount = typeof raw.modelCount === "number" && Number.isFinite(raw.modelCount) && raw.modelCount >= 0
      ? Math.floor(raw.modelCount)
      : models.length;
    candidates.push({ kind, name, baseUrl, modelCount, models });
  }
  const rawResults = Array.isArray(value.results) ? value.results : [];
  const results: LocalProbeResult[] = [];
  for (const raw of rawResults) {
    if (!isRecord(raw)) continue;
    const kind = stringValue(raw.kind);
    const baseUrl = stringValue(raw.baseUrl);
    if (!kind || !baseUrl) continue;
    results.push({
      kind,
      name: stringValue(raw.name) || kind,
      baseUrl,
      reachable: raw.reachable === true,
      error: typeof raw.error === "string" ? raw.error : null,
    });
  }
  return { candidates, results };
}

/**
 * Default provider id for a one-click local connection:
 * same normalized Base URL reuses its existing provider; a taken id at another
 * address gets `-2`, `-3`, …; otherwise the preset's own id.
 */
export function localProviderIdFor(
  kind: string,
  baseUrl: string,
  existingProviders: readonly ExistingProviderInfo[],
): string {
  const existingMatch = findProviderByBaseUrl(existingProviders, baseUrl);
  if (existingMatch) return existingMatch.id;
  const base = localPresetForKind(kind).providerId;
  return uniqueProviderId(base, existingProviders.map((provider) => provider.id));
}

export function manualLocalIdentity(
  baseUrl: string,
  existingProviders: readonly ExistingProviderInfo[],
): { id: string; name: string } {
  const analysis = analyzeBaseUrl(baseUrl);
  if (!analysis.ok) {
    return { id: uniqueProviderId("local", existingProviders.map((provider) => provider.id)), name: "local" };
  }
  const existingMatch = findProviderByBaseUrl(existingProviders, analysis.info.normalized);
  if (existingMatch) {
    return { id: existingMatch.id, name: existingMatch.name?.trim() || existingMatch.id };
  }
  const name = uniqueProviderName(defaultProviderNameFromUrl(analysis.info.normalized), existingProviders);
  const id = uniqueProviderId(slugifyProviderId(name), existingProviders.map((provider) => provider.id));
  return { id, name };
}

function localModelEntries(
  models: readonly (DiscoveredModel | string | ConnectModelEntry)[] | undefined,
): ConnectModelEntry[] {
  const entries: ConnectModelEntry[] = [];
  const seen = new Set<string>();
  for (const model of models ?? []) {
    const entry: ConnectModelEntry = typeof model === "string"
      ? { id: model.trim() }
      : { ...model };
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    entries.push({ ...entry, id });
  }
  return entries;
}

export interface LocalConnectRequestInput {
  kind: string;
  name?: string;
  baseUrl: string;
  apiKey?: string;
  models?: readonly (DiscoveredModel | string | ConnectModelEntry)[];
  existingProviders?: readonly ExistingProviderInfo[];
}

/** Body for POST /api/models-config/connect for a probed local runtime. */
export function buildLocalConnectRequest(input: LocalConnectRequestInput): ConnectProviderRequest | null {
  const analysis = analyzeBaseUrl(input.baseUrl);
  if (!analysis.ok) return null;
  const existing = input.existingProviders ?? [];
  const id = localProviderIdFor(input.kind, analysis.info.normalized, existing);
  const preset = localPresetForKind(input.kind);
  const name = input.name?.trim() || uniqueProviderName(preset.providerId, existing);
  const models = localModelEntries(input.models);
  const apiKey = input.apiKey?.trim();
  return {
    intent: "local",
    id,
    name,
    api: "openai-completions",
    baseUrl: analysis.info.normalized,
    ...(apiKey ? { apiKey } : {}),
    ...(models.length > 0 ? { models } : {}),
  };
}

export interface ManualLocalConnectRequestInput {
  baseUrl: string;
  apiKey?: string;
  name?: string;
  models?: readonly (DiscoveredModel | string | ConnectModelEntry)[];
  existingProviders?: readonly ExistingProviderInfo[];
}

/** Body for POST /api/models-config/connect for a manually entered address. */
export function buildManualLocalConnectRequest(
  input: ManualLocalConnectRequestInput,
): ConnectProviderRequest | null {
  const analysis = analyzeBaseUrl(input.baseUrl);
  if (!analysis.ok) return null;
  const existing = input.existingProviders ?? [];
  const identity = manualLocalIdentity(analysis.info.normalized, existing);
  const models = localModelEntries(input.models);
  const apiKey = input.apiKey?.trim();
  return {
    intent: "local",
    id: identity.id,
    name: input.name?.trim() || identity.name,
    api: "openai-completions",
    baseUrl: analysis.info.normalized,
    ...(apiKey ? { apiKey } : {}),
    ...(models.length > 0 ? { models } : {}),
  };
}

/** Fallback model entries from probe sample names when discovery cannot run. */
export function probeSampleModels(candidate: LocalProbeCandidate): ConnectModelEntry[] {
  return candidate.models
    .map((id) => id.trim())
    .filter(Boolean)
    .map((id) => ({ id }));
}

export function normalizeProbeBaseUrl(raw: string): string | null {
  return normalizeBaseUrl(raw);
}
