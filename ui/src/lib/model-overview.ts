import type { EnabledModelsProviderView, EnabledModelsView } from "./enabled-models";
import {
  compareProviderPriority,
  resolveProviderRegion,
  type ProviderRegion,
  type ProviderRegionPreference,
} from "./provider-catalog";

/**
 * The connected-services overview's pure model.
 *
 * It joins the three places a connected service can come from (OAuth
 * subscriptions, API-key providers and models.json entries) into one card
 * per provider, then orders them by the same catalog priority used by the
 * "add service" flow. The default-model holder always comes first.
 */

export interface OverviewOAuthProvider {
  id: string;
  name: string;
  loggedIn: boolean;
  supportsApiKey?: boolean;
}

export interface OverviewApiKeyProvider {
  id: string;
  displayName: string;
  configured: boolean;
  unresolved?: boolean;
  modelCount?: number;
  supportsOAuth?: boolean;
}

export interface OverviewProviderEntry {
  name?: string;
  baseUrl?: string;
  apiKey?: string;
  api?: string;
  models?: readonly { id?: string }[];
  modelOverrides?: Record<string, unknown>;
  imageModelOverrides?: Record<string, unknown>;
  classifierModelOverrides?: Record<string, unknown>;
}

export interface OverviewDefaultModel {
  provider: string;
  modelId: string;
}

export interface ModelOverviewInput {
  oauthProviders?: readonly OverviewOAuthProvider[];
  apiKeyProviders?: readonly OverviewApiKeyProvider[];
  providerNames?: Record<string, string>;
  providers?: Record<string, OverviewProviderEntry>;
  enabledView?: EnabledModelsView | null;
  defaultModel?: OverviewDefaultModel | null;
  preference: ProviderRegionPreference;
  locale: string;
}

export type OverviewProviderKind = "oauth" | "apiKey" | "custom";
export type OverviewAccessType = "subscription" | "apiKey" | "local" | "custom";
export type OverviewServiceStatus = "available" | "disabled" | "unresolved";

export interface OverviewService {
  id: string;
  name: string;
  kind: OverviewProviderKind;
  accessType: OverviewAccessType;
  status: OverviewServiceStatus;
  enabledCount: number;
  totalCount: number;
  isDefault: boolean;
  defaultModelId: string | null;
}

export interface ModelOverviewView {
  region: ProviderRegion;
  services: OverviewService[];
}

const LOCAL_PROVIDER_IDS = new Set([
  "ollama",
  "lm-studio",
  "llama-cpp",
  "vllm",
  "sglang",
  "localai",
]);

function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost"
    || host === "::1"
    || host === "0.0.0.0"
    || host === "host.docker.internal"
    || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/** Whether a provider entry points at a local runtime rather than a remote endpoint. */
export function isLocalProviderEntry(id: string, entry: OverviewProviderEntry): boolean {
  if (LOCAL_PROVIDER_IDS.has(id)) return true;
  const baseUrl = entry.baseUrl?.trim();
  if (!baseUrl) return false;
  try {
    return isLoopbackHostname(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

function isOverridesOnly(entry: OverviewProviderEntry): boolean {
  const fields = ["modelOverrides", "imageModelOverrides", "classifierModelOverrides"] as const;
  const keys = Object.keys(entry);
  return keys.length === 1
    && (fields as readonly string[]).includes(keys[0])
    && Object.keys(entry[fields.find((field) => field === keys[0])!] ?? {}).length > 0;
}

function providerViewOf(view: EnabledModelsView | null | undefined, id: string): EnabledModelsProviderView | undefined {
  return view?.providers?.find((provider) => provider.id === id);
}

function nameOf(
  id: string,
  explicit: string | undefined,
  providerNames: Record<string, string>,
): string {
  const candidates = [explicit, providerNames[id], id];
  for (const value of candidates) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return id;
}

function countsFor(
  providerView: EnabledModelsProviderView | undefined,
  enabledView: EnabledModelsView | null | undefined,
  fallbackTotal: number,
): { enabledCount: number; totalCount: number } {
  const totalCount = providerView ? providerView.models.length : fallbackTotal;
  const enabledCount = providerView
    ? providerView.enabledCount
    : (totalCount > 0 && enabledView?.allEnabled === true ? totalCount : 0);
  return { enabledCount: Math.min(enabledCount, totalCount), totalCount };
}

function overviewServiceStatus(
  unresolved: boolean,
  enabledView: EnabledModelsView | null | undefined,
  counts: { enabledCount: number; totalCount: number },
): OverviewServiceStatus {
  if (unresolved) return "unresolved";
  if (enabledView && counts.enabledCount === 0) return "disabled";
  return "available";
}

/**
 * Sort connected services: the holder of the current default model first,
 * then the current region's recommendation priority (shared with the catalog),
 * then the localized name.
 */
export function sortOverviewServices(
  services: readonly OverviewService[],
  region: ProviderRegion,
  locale: string,
): OverviewService[] {
  return [...services].sort((left, right) => {
    const defaultDiff = Number(right.isDefault) - Number(left.isDefault);
    if (defaultDiff !== 0) return defaultDiff;
    return compareProviderPriority(left, right, region, locale);
  });
}

export function buildModelOverview(input: ModelOverviewInput): ModelOverviewView {
  const enabledView = input.enabledView ?? null;
  const providerNames = input.providerNames ?? {};
  const oauthProviders = input.oauthProviders ?? [];
  const apiKeyProviders = input.apiKeyProviders ?? [];
  const configProviders = input.providers ?? {};
  const region = resolveProviderRegion(input.preference, input.locale);

  const managedIds = new Set<string>();
  const authIds = new Set<string>();
  for (const provider of oauthProviders) authIds.add(provider.id);
  for (const provider of apiKeyProviders) authIds.add(provider.id);

  const services = new Map<string, OverviewService>();

  for (const provider of oauthProviders) {
    if (!provider.loggedIn) continue;
    managedIds.add(provider.id);
    const providerView = providerViewOf(enabledView, provider.id);
    const counts = countsFor(providerView, enabledView, 0);
    const defaultModelId = input.defaultModel?.provider === provider.id
      ? input.defaultModel.modelId
      : null;
    services.set(provider.id, {
      id: provider.id,
      name: nameOf(provider.id, provider.name, providerNames),
      kind: "oauth",
      accessType: "subscription",
      status: overviewServiceStatus(false, enabledView, counts),
      enabledCount: counts.enabledCount,
      totalCount: counts.totalCount,
      isDefault: defaultModelId !== null,
      defaultModelId,
    });
  }

  for (const provider of apiKeyProviders) {
    const connected = provider.configured || provider.unresolved === true;
    if (!connected) continue;
    if (services.has(provider.id)) continue;
    managedIds.add(provider.id);
    const providerView = providerViewOf(enabledView, provider.id);
    const counts = countsFor(providerView, enabledView, provider.modelCount ?? 0);
    const defaultModelId = input.defaultModel?.provider === provider.id
      ? input.defaultModel.modelId
      : null;
    services.set(provider.id, {
      id: provider.id,
      name: nameOf(provider.id, provider.displayName, providerNames),
      kind: "apiKey",
      accessType: "apiKey",
      status: overviewServiceStatus(provider.unresolved === true, enabledView, counts),
      enabledCount: counts.enabledCount,
      totalCount: counts.totalCount,
      isDefault: defaultModelId !== null,
      defaultModelId,
    });
  }

  for (const [id, entry] of Object.entries(configProviders)) {
    if (managedIds.has(id)) continue;
    // An overrides-only block belongs to its managed provider, not a second service.
    if (isOverridesOnly(entry) && authIds.has(id)) continue;
    const providerView = providerViewOf(enabledView, id);
    const fallbackModels = Array.isArray(entry.models) ? entry.models.length : 0;
    const counts = countsFor(providerView, enabledView, fallbackModels);
    const defaultModelId = input.defaultModel?.provider === id
      ? input.defaultModel.modelId
      : null;
    const accessType: OverviewAccessType = isLocalProviderEntry(id, entry) ? "local" : "custom";
    services.set(id, {
      id,
      name: nameOf(id, entry.name, providerNames),
      kind: "custom",
      accessType,
      status: overviewServiceStatus(false, enabledView, counts),
      enabledCount: counts.enabledCount,
      totalCount: counts.totalCount,
      isDefault: defaultModelId !== null,
      defaultModelId,
    });
  }

  return {
    region,
    services: sortOverviewServices([...services.values()], region, input.locale),
  };
}
