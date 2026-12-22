import type { MessageKey } from "./i18n/types";

/**
 * Static provider catalog metadata and the pure region/ordering helpers built
 * on top of it.
 *
 * The catalog never decides which providers exist: it only annotates known
 * provider ids with a recommendation tier per region, an order, an optional
 * tagline and links. Every provider the server reports must still be shown and
 * searchable; unknown or newly added ids fall back to the `extended` tier,
 * sorted by name.
 *
 * Region preference is explicit (`auto` / `cn` / `intl`). `auto` derives the
 * region from the interface language alone — never from the IP address,
 * timezone or network — so the ordering is deterministic and testable.
 */

export type ProviderRegion = "cn" | "intl";
export type ProviderRegionPreference = "auto" | "cn" | "intl";
export type ProviderTier = "recommended" | "common" | "extended";

export interface ProviderTierPlacement {
  tier: ProviderTier;
  /** Lower comes first within the same tier in this region. */
  order: number;
}

export interface ProviderCatalogEntry {
  /** Per-region tier and ordering. A missing region means `extended`. */
  tiers: Partial<Record<ProviderRegion, ProviderTierPlacement>>;
  /** Regions where this provider is recommended/featured. */
  regions: readonly ProviderRegion[];
  /** One-line description, always a typed message key. */
  tagline?: MessageKey;
  keyUrl?: string;
  docsUrl?: string;
  /** Preferred model ids for the automatic default-model fallback. */
  recommendedModels: readonly string[];
}

type TierTuple = readonly [tier: ProviderTier, order: number];

interface ProviderCatalogSeed {
  cn?: TierTuple;
  intl?: TierTuple;
  regions: readonly ProviderRegion[];
  tagline?: MessageKey;
  keyUrl?: string;
  docsUrl?: string;
  recommendedModels?: readonly string[];
}

const FALLBACK_ORDER = Number.MAX_SAFE_INTEGER;

const SEEDS: Record<string, ProviderCatalogSeed> = {
  // Mainland China recommendations.
  deepseek: {
    cn: ["recommended", 1],
    intl: ["common", 1],
    regions: ["cn"],
    tagline: "models.providerTagline.deepseek",
    keyUrl: "https://platform.deepseek.com/api_keys",
    docsUrl: "https://api-docs.deepseek.com/",
    recommendedModels: ["deepseek-chat", "deepseek-reasoner"],
  },
  "moonshotai-cn": {
    cn: ["recommended", 2],
    regions: ["cn"],
    tagline: "models.providerTagline.moonshotai-cn",
    keyUrl: "https://platform.moonshot.cn/console/api-keys",
    docsUrl: "https://platform.moonshot.cn/docs",
    recommendedModels: ["kimi-k2.5", "kimi-k2-0905-preview"],
  },
  "kimi-coding": {
    cn: ["recommended", 3],
    intl: ["common", 2],
    regions: ["cn"],
    tagline: "models.providerTagline.kimi-coding",
    keyUrl: "https://platform.moonshot.cn/console/api-keys",
    docsUrl: "https://platform.moonshot.cn/docs",
    recommendedModels: ["kimi-k2.5", "kimi-k2-turbo-preview"],
  },
  "zai-coding-cn": {
    cn: ["recommended", 4],
    regions: ["cn"],
    tagline: "models.providerTagline.zai-coding-cn",
    keyUrl: "https://docs.z.ai/",
    docsUrl: "https://docs.z.ai/",
    recommendedModels: ["glm-4.6", "glm-4.5-air"],
  },
  "qwen-token-plan-cn": {
    cn: ["recommended", 5],
    regions: ["cn"],
    tagline: "models.providerTagline.qwen-token-plan-cn",
    keyUrl: "https://bailian.console.aliyun.com/",
    docsUrl: "https://help.aliyun.com/zh/model-studio/",
    recommendedModels: ["qwen3-coder-plus", "qwen3-max"],
  },
  "minimax-cn": {
    cn: ["recommended", 6],
    regions: ["cn"],
    tagline: "models.providerTagline.minimax-cn",
    keyUrl: "https://platform.minimaxi.com/user-center/basic-information/interface-key",
    docsUrl: "https://platform.minimaxi.com/document/guides",
    recommendedModels: ["MiniMax-M2", "MiniMax-Text-01"],
  },
  "xiaomi-token-plan-cn": {
    cn: ["recommended", 7],
    regions: ["cn"],
    tagline: "models.providerTagline.xiaomi-token-plan-cn",
    keyUrl: "https://platform.xiaomimimo.com/",
    docsUrl: "https://platform.xiaomimimo.com/docs",
    recommendedModels: ["mimo-v2-flash", "mimo-v2-pro"],
  },

  // International recommendations.
  openai: {
    intl: ["recommended", 1],
    cn: ["common", 1],
    regions: ["intl"],
    tagline: "models.providerTagline.openai",
    keyUrl: "https://platform.openai.com/api-keys",
    docsUrl: "https://platform.openai.com/docs",
    recommendedModels: ["gpt-5", "gpt-5-mini"],
  },
  anthropic: {
    intl: ["recommended", 2],
    cn: ["common", 2],
    regions: ["intl"],
    tagline: "models.providerTagline.anthropic",
    keyUrl: "https://console.anthropic.com/settings/keys",
    docsUrl: "https://docs.anthropic.com/",
    recommendedModels: ["claude-sonnet-4-5", "claude-opus-4-1"],
  },
  google: {
    intl: ["recommended", 3],
    cn: ["common", 3],
    regions: ["intl"],
    tagline: "models.providerTagline.google",
    keyUrl: "https://aistudio.google.com/apikey",
    docsUrl: "https://ai.google.dev/gemini-api/docs",
    recommendedModels: ["gemini-2.5-pro", "gemini-2.5-flash"],
  },
  openrouter: {
    intl: ["recommended", 4],
    cn: ["common", 4],
    regions: ["intl"],
    tagline: "models.providerTagline.openrouter",
    keyUrl: "https://openrouter.ai/keys",
    docsUrl: "https://openrouter.ai/docs",
    recommendedModels: ["openai/gpt-5", "anthropic/claude-sonnet-4.5"],
  },
  xai: {
    intl: ["recommended", 5],
    regions: ["intl"],
    tagline: "models.providerTagline.xai",
    keyUrl: "https://console.x.ai/",
    docsUrl: "https://docs.x.ai/",
    recommendedModels: ["grok-4", "grok-code-fast-1"],
  },
  groq: {
    intl: ["recommended", 6],
    regions: ["intl"],
    tagline: "models.providerTagline.groq",
    keyUrl: "https://console.groq.com/keys",
    docsUrl: "https://console.groq.com/docs",
    recommendedModels: ["llama-3.3-70b-versatile", "openai/gpt-oss-120b"],
  },
  mistral: {
    intl: ["recommended", 7],
    regions: ["intl"],
    tagline: "models.providerTagline.mistral",
    keyUrl: "https://console.mistral.ai/api-keys/",
    docsUrl: "https://docs.mistral.ai/",
    recommendedModels: ["mistral-large-latest", "codestral-latest"],
  },
  "github-copilot": {
    intl: ["recommended", 9],
    regions: ["intl"],
    tagline: "models.providerTagline.github-copilot",
    keyUrl: "https://github.com/settings/copilot",
    docsUrl: "https://docs.github.com/en/copilot",
    recommendedModels: ["gpt-4.1", "claude-sonnet-4"],
  },
  cerebras: {
    intl: ["recommended", 10],
    regions: ["intl"],
    tagline: "models.providerTagline.cerebras",
    keyUrl: "https://cloud.cerebras.ai/",
    docsUrl: "https://inference-docs.cerebras.ai/",
    recommendedModels: ["llama-3.3-70b", "qwen-3-32b"],
  },
  "openai-codex": {
    intl: ["recommended", 11],
    regions: ["intl"],
    tagline: "models.providerTagline.openai-codex",
    docsUrl: "https://platform.openai.com/docs/codex",
    recommendedModels: ["gpt-5-codex", "gpt-5"],
  },

  // Common providers in both regions.
  moonshotai: {
    cn: ["common", 5],
    intl: ["common", 3],
    regions: ["cn", "intl"],
    tagline: "models.providerTagline.moonshotai",
    keyUrl: "https://platform.moonshot.ai/console/api-keys",
    docsUrl: "https://platform.moonshot.ai/docs",
    recommendedModels: ["kimi-k2.5", "kimi-k2-0905-preview"],
  },
  minimax: {
    cn: ["common", 6],
    intl: ["common", 4],
    regions: ["cn", "intl"],
    tagline: "models.providerTagline.minimax",
    keyUrl: "https://platform.minimax.io/user-center/basic-information/interface-key",
    docsUrl: "https://platform.minimax.io/docs",
    recommendedModels: ["MiniMax-M2", "MiniMax-Text-01"],
  },
  "qwen-token-plan": {
    cn: ["common", 7],
    intl: ["common", 5],
    regions: ["cn", "intl"],
    tagline: "models.providerTagline.qwen-token-plan",
    keyUrl: "https://bailian.console.aliyun.com/",
    docsUrl: "https://help.aliyun.com/zh/model-studio/",
    recommendedModels: ["qwen3-coder-plus", "qwen3-max"],
  },
  zai: {
    cn: ["common", 8],
    intl: ["common", 6],
    regions: ["cn", "intl"],
    tagline: "models.providerTagline.zai",
    keyUrl: "https://docs.z.ai/",
    docsUrl: "https://docs.z.ai/",
    recommendedModels: ["glm-4.6", "glm-4.5-air"],
  },
  xiaomi: {
    cn: ["common", 9],
    intl: ["common", 7],
    regions: ["cn", "intl"],
    tagline: "models.providerTagline.xiaomi",
    keyUrl: "https://platform.xiaomimimo.com/",
    docsUrl: "https://platform.xiaomimimo.com/docs",
    recommendedModels: ["mimo-v2-flash", "mimo-v2-pro"],
  },
  opencode: {
    cn: ["common", 10],
    intl: ["common", 8],
    regions: ["cn", "intl"],
    tagline: "models.providerTagline.opencode",
    keyUrl: "https://opencode.ai/",
    docsUrl: "https://opencode.ai/docs/",
    recommendedModels: ["gpt-5", "claude-sonnet-4-5"],
  },
  "opencode-go": {
    cn: ["recommended", 8],
    intl: ["recommended", 8],
    regions: ["cn", "intl"],
    tagline: "models.providerTagline.opencode-go",
    keyUrl: "https://opencode.ai/",
    docsUrl: "https://opencode.ai/docs/",
    recommendedModels: ["deepseek-v4.1-flash", "kimi-k3"],
  },
  "vercel-ai-gateway": {
    cn: ["common", 11],
    intl: ["common", 9],
    regions: ["cn", "intl"],
    tagline: "models.providerTagline.vercel-ai-gateway",
    keyUrl: "https://vercel.com/ai-gateway",
    docsUrl: "https://vercel.com/docs/ai-gateway",
    recommendedModels: ["openai/gpt-5", "anthropic/claude-sonnet-4.5"],
  },
  together: {
    cn: ["common", 12],
    intl: ["common", 10],
    regions: ["cn", "intl"],
    tagline: "models.providerTagline.together",
    keyUrl: "https://api.together.xyz/settings/api-keys",
    docsUrl: "https://docs.together.ai/",
    recommendedModels: ["meta-llama/Llama-3.3-70B-Instruct-Turbo"],
  },
  fireworks: {
    cn: ["common", 13],
    intl: ["common", 11],
    regions: ["cn", "intl"],
    tagline: "models.providerTagline.fireworks",
    keyUrl: "https://fireworks.ai/account/api-keys",
    docsUrl: "https://docs.fireworks.ai/",
    recommendedModels: ["accounts/fireworks/models/llama-v3p3-70b-instruct"],
  },
  huggingface: {
    cn: ["common", 14],
    intl: ["common", 12],
    regions: ["cn", "intl"],
    tagline: "models.providerTagline.huggingface",
    keyUrl: "https://huggingface.co/settings/tokens",
    docsUrl: "https://huggingface.co/docs/api-inference/",
    recommendedModels: ["meta-llama/Llama-3.3-70B-Instruct"],
  },
};

function toEntry(seed: ProviderCatalogSeed): ProviderCatalogEntry {
  const tiers: Partial<Record<ProviderRegion, ProviderTierPlacement>> = {};
  if (seed.cn) tiers.cn = { tier: seed.cn[0], order: seed.cn[1] };
  if (seed.intl) tiers.intl = { tier: seed.intl[0], order: seed.intl[1] };
  const entry: ProviderCatalogEntry = {
    tiers,
    regions: [...seed.regions],
    recommendedModels: [...(seed.recommendedModels ?? [])],
  };
  if (seed.tagline) entry.tagline = seed.tagline;
  if (seed.keyUrl) entry.keyUrl = seed.keyUrl;
  if (seed.docsUrl) entry.docsUrl = seed.docsUrl;
  return entry;
}

/** Catalog metadata by provider id. Unknown ids use `fallbackProviderCatalogEntry()`. */
export const PROVIDER_CATALOG: Readonly<Record<string, ProviderCatalogEntry>> = Object.freeze(
  Object.fromEntries(Object.entries(SEEDS).map(([id, seed]) => [id, toEntry(seed)])),
);

const FALLBACK_ENTRY: ProviderCatalogEntry = Object.freeze({
  tiers: {},
  regions: [],
  recommendedModels: [],
});

/** Metadata for a provider id; unknown/new ids are always `extended`. */
export function getProviderCatalogEntry(id: string): ProviderCatalogEntry {
  return PROVIDER_CATALOG[id] ?? FALLBACK_ENTRY;
}

export function hasProviderCatalogEntry(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(PROVIDER_CATALOG, id);
}

export function providerTier(id: string, region: ProviderRegion): ProviderTier {
  return getProviderCatalogEntry(id).tiers[region]?.tier ?? "extended";
}

export function providerOrder(id: string, region: ProviderRegion): number {
  return getProviderCatalogEntry(id).tiers[region]?.order ?? FALLBACK_ORDER;
}

export function providerTagline(id: string): MessageKey | undefined {
  return getProviderCatalogEntry(id).tagline;
}

export function providerRecommendedModels(id: string): readonly string[] {
  return getProviderCatalogEntry(id).recommendedModels;
}

// ── Region preference ─────────────────────────────────────────────────────────

export const PROVIDER_REGION_STORAGE_KEY = "pi-star:provider-region-preference:v1";

export function isProviderRegionPreference(value: unknown): value is ProviderRegionPreference {
  return value === "auto" || value === "cn" || value === "intl";
}

/** Parse a stored preference; corrupt or unknown values fall back to `auto`. */
export function parseProviderRegionPreference(value: string | null | undefined): ProviderRegionPreference {
  return isProviderRegionPreference(value) ? value : "auto";
}

/**
 * Resolve the effective region. `auto` only looks at the interface locale:
 * Simplified Chinese (`zh-CN`) means mainland China, every other locale means
 * international. It never reads the timezone, IP or network.
 */
export function resolveProviderRegion(
  preference: ProviderRegionPreference,
  locale: string,
): ProviderRegion {
  if (preference === "cn" || preference === "intl") return preference;
  return locale.trim().toLocaleLowerCase() === "zh-cn" ? "cn" : "intl";
}

type PreferenceStorage = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): PreferenceStorage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadProviderRegionPreference(storage?: PreferenceStorage | null): ProviderRegionPreference {
  const store = storage === undefined ? defaultStorage() : storage;
  if (!store) return "auto";
  try {
    return parseProviderRegionPreference(store.getItem(PROVIDER_REGION_STORAGE_KEY));
  } catch {
    return "auto";
  }
}

export function saveProviderRegionPreference(
  preference: ProviderRegionPreference,
  storage?: PreferenceStorage | null,
): boolean {
  if (!isProviderRegionPreference(preference)) return false;
  const store = storage === undefined ? defaultStorage() : storage;
  if (!store) return false;
  try {
    store.setItem(PROVIDER_REGION_STORAGE_KEY, preference);
    return true;
  } catch {
    return false;
  }
}

// ── Provider cards, ordering and search ───────────────────────────────────────

/** Shape shared by `/api/auth/providers` OAuth and API-key entries. */
export interface ProviderInput {
  id: string;
  name?: string;
  displayName?: string;
  supportsOAuth?: boolean;
  supportsApiKey?: boolean;
  /** OAuth provider shape. */
  loggedIn?: boolean;
  usesCallbackServer?: boolean;
  /** API-key provider shape. */
  configured?: boolean;
  unresolved?: boolean;
  modelCount?: number;
}

export interface ProviderSourceObject {
  oauthProviders?: readonly ProviderInput[];
  apiKeyProviders?: readonly ProviderInput[];
  providerNames?: Record<string, string>;
}

export type ProviderSource = readonly ProviderInput[] | ProviderSourceObject;

export interface ProviderCard {
  id: string;
  name: string;
  connected: boolean;
  /** Connected providers are managed, never offered for a second connection. */
  action: "connect" | "manage";
  status: "available" | "connected";
  supportsOAuth: boolean;
  supportsApiKey: boolean;
  region: ProviderRegion;
  tier: ProviderTier;
  order: number;
  catalogued: boolean;
  tagline?: MessageKey;
  keyUrl?: string;
  docsUrl?: string;
  recommendedModels: readonly string[];
}

export type ProviderSearchGroupKey =
  | "current-recommended"
  | "current-common"
  | "other-region"
  | "extended";

export interface ProviderSearchGroup {
  key: ProviderSearchGroupKey;
  cards: ProviderCard[];
}

export interface ProviderCatalogViewOptions {
  preference: ProviderRegionPreference;
  locale: string;
  /** Providers already connected; never offered for a new connection. */
  connectedIds?: Iterable<string>;
  /**
   * Keep connected providers inside the recommended/more tiers instead of
   * pulling them out into the separate connected list. Their cards stay marked
   * connected/manage; the add view uses this so every provider lives under its
   * normal tier heading.
   */
  includeConnectedInTiers?: boolean;
  /** Search text. Empty means the grouped recommended/more view. */
  query?: string;
  /** Desktop recommended card cap; defaults to 8. */
  recommendedLimit?: number;
  /** Optional translator for matching localized taglines and UI labels. */
  translate?: (key: MessageKey) => string;
}

export interface ProviderCatalogView {
  region: ProviderRegion;
  preference: ProviderRegionPreference;
  /** Current-region recommended providers, capped (connected ones included when requested). */
  recommended: ProviderCard[];
  /** Every remaining provider, sorted for the "more/all" view. */
  more: ProviderCard[];
  /** Connected providers, marked connected/manage (also inside the tiers when requested). */
  connected: ProviderCard[];
  hasMore: boolean;
  moreCount: number;
  searching: boolean;
  /** Search results covering every provider, grouped by region relevance. */
  search: ProviderSearchGroup[];
}

const TIER_RANK: Record<ProviderTier, number> = {
  recommended: 0,
  common: 1,
  extended: 2,
};

const SEARCH_GROUP_ORDER: readonly ProviderSearchGroupKey[] = [
  "current-recommended",
  "current-common",
  "other-region",
  "extended",
];

function cleanText(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function flattenSource(source: ProviderSource): ProviderInput[] {
  if (Array.isArray(source)) return [...source];
  const value = source as ProviderSourceObject;
  const entries: ProviderInput[] = [];
  for (const provider of value.oauthProviders ?? []) {
    entries.push({
      ...provider,
      supportsOAuth: provider.supportsOAuth ?? true,
      supportsApiKey: provider.supportsApiKey ?? false,
    });
  }
  for (const provider of value.apiKeyProviders ?? []) {
    entries.push({
      ...provider,
      supportsOAuth: provider.supportsOAuth ?? false,
      supportsApiKey: provider.supportsApiKey ?? true,
    });
  }
  return entries;
}

function sourceProviderNames(source: ProviderSource): Record<string, string> {
  if (Array.isArray(source)) return {};
  return (source as ProviderSourceObject).providerNames ?? {};
}

function mergedName(existing: string | undefined, entry: ProviderInput, names: Record<string, string>): string | undefined {
  return cleanText(entry.displayName)
    ?? cleanText(entry.name)
    ?? cleanText(names[entry.id])
    ?? existing;
}

interface MergedProvider {
  id: string;
  name?: string;
  supportsOAuth: boolean;
  supportsApiKey: boolean;
  connected: boolean;
}

function normalizeProviders(
  source: ProviderSource,
  connectedIds: ReadonlySet<string>,
): MergedProvider[] {
  const names = sourceProviderNames(source);
  const merged = new Map<string, MergedProvider>();
  for (const entry of flattenSource(source)) {
    const id = cleanText(entry.id);
    if (!id) continue;
    const hasOauthShape = typeof entry.loggedIn === "boolean" || typeof entry.usesCallbackServer === "boolean";
    const hasApiKeyShape = typeof entry.configured === "boolean"
      || typeof entry.modelCount === "number"
      || typeof entry.displayName === "string";
    const existing = merged.get(id);
    const supportsOAuth = existing?.supportsOAuth
      || entry.supportsOAuth === true
      || hasOauthShape;
    const supportsApiKey = existing?.supportsApiKey
      || entry.supportsApiKey === true
      || hasApiKeyShape;
    const connected = existing?.connected
      || connectedIds.has(id)
      || entry.loggedIn === true
      || entry.configured === true;
    merged.set(id, {
      id,
      name: mergedName(existing?.name, entry, names),
      supportsOAuth,
      supportsApiKey,
      connected,
    });
  }
  return [...merged.values()];
}

function makeCard(provider: MergedProvider, region: ProviderRegion): ProviderCard {
  const entry = getProviderCatalogEntry(provider.id);
  const placement = entry.tiers[region];
  const card: ProviderCard = {
    id: provider.id,
    name: provider.name ?? provider.id,
    connected: provider.connected,
    action: provider.connected ? "manage" : "connect",
    status: provider.connected ? "connected" : "available",
    supportsOAuth: provider.supportsOAuth,
    supportsApiKey: provider.supportsApiKey,
    region,
    tier: placement?.tier ?? "extended",
    order: placement?.order ?? FALLBACK_ORDER,
    catalogued: hasProviderCatalogEntry(provider.id),
    recommendedModels: entry.recommendedModels,
  };
  if (entry.tagline) card.tagline = entry.tagline;
  if (entry.keyUrl) card.keyUrl = entry.keyUrl;
  if (entry.docsUrl) card.docsUrl = entry.docsUrl;
  return card;
}

function makeCollator(locale: string): Intl.Collator {
  try {
    return new Intl.Collator(locale || "en", { sensitivity: "base", numeric: true });
  } catch {
    return new Intl.Collator("en", { sensitivity: "base", numeric: true });
  }
}

interface ProviderPriority {
  id: string;
  name: string;
  tier: ProviderTier;
  order: number;
}

function comparePriority(
  left: ProviderPriority,
  right: ProviderPriority,
  collator: Intl.Collator,
): number {
  const tierDiff = TIER_RANK[left.tier] - TIER_RANK[right.tier];
  if (tierDiff !== 0) return tierDiff;
  const orderDiff = left.order - right.order;
  if (orderDiff !== 0) return orderDiff;
  const nameDiff = collator.compare(left.name, right.name);
  if (nameDiff !== 0) return nameDiff;
  return left.id.localeCompare(right.id);
}

function compareCards(left: ProviderCard, right: ProviderCard, collator: Intl.Collator): number {
  return comparePriority(left, right, collator);
}

/**
 * Compare two provider ids by the current region's recommendation priority and
 * then by their localized display name. Shared by the overview and catalogue so
 * both order services the same way.
 */
export function compareProviderPriority(
  left: { id: string; name?: string },
  right: { id: string; name?: string },
  region: ProviderRegion,
  locale = "en",
): number {
  const collator = makeCollator(locale);
  const leftPlacement = getProviderCatalogEntry(left.id).tiers[region];
  const rightPlacement = getProviderCatalogEntry(right.id).tiers[region];
  return comparePriority(
    {
      id: left.id,
      name: left.name ?? left.id,
      tier: leftPlacement?.tier ?? "extended",
      order: leftPlacement?.order ?? FALLBACK_ORDER,
    },
    {
      id: right.id,
      name: right.name ?? right.id,
      tier: rightPlacement?.tier ?? "extended",
      order: rightPlacement?.order ?? FALLBACK_ORDER,
    },
    collator,
  );
}

function searchGroupFor(card: ProviderCard, region: ProviderRegion): ProviderSearchGroupKey {
  const entry = getProviderCatalogEntry(card.id);
  const placement = entry.tiers[region];
  if (placement?.tier === "recommended") return "current-recommended";
  if (placement?.tier === "common") return "current-common";
  const other: ProviderRegion = region === "cn" ? "intl" : "cn";
  if (entry.tiers[other]?.tier === "recommended") return "other-region";
  if (entry.regions.includes(other) && !entry.regions.includes(region)) return "other-region";
  if (entry.regions.includes(region)) return "current-common";
  return "extended";
}

function matchesProvider(
  card: ProviderCard,
  needle: string,
  translate?: (key: MessageKey) => string,
): boolean {
  if (!needle) return false;
  const tagline = card.tagline
    ? (translate ? translate(card.tagline) : card.tagline)
    : "";
  return `${card.id} ${card.name} ${tagline}`.toLocaleLowerCase().includes(needle);
}

/** Group cards by their relevance to a region, sorted within each group. */
export function groupProviderCardsForRegion(
  cards: readonly ProviderCard[],
  region: ProviderRegion,
  locale = "en",
): ProviderSearchGroup[] {
  const collator = makeCollator(locale);
  const buckets = new Map<ProviderSearchGroupKey, ProviderCard[]>();
  for (const card of cards) {
    const key = searchGroupFor(card, region);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(card);
    else buckets.set(key, [card]);
  }
  return SEARCH_GROUP_ORDER.flatMap((key) => {
    const bucket = buckets.get(key);
    if (!bucket || bucket.length === 0) return [];
    return [{ key, cards: bucket.sort((left, right) => compareCards(left, right, collator)) }];
  });
}

function buildSearchGroups(
  cards: readonly ProviderCard[],
  region: ProviderRegion,
  query: string,
  locale: string,
  translate?: (key: MessageKey) => string,
): ProviderSearchGroup[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  const matched = cards.filter((card) => matchesProvider(card, needle, translate));
  return groupProviderCardsForRegion(matched, region, locale);
}

/** Local/custom search keywords handled outside the provider list. */
export const LOCAL_PROVIDER_SEARCH_TERMS = ["ollama", "local", "本地", "本地模型"] as const;
export const CUSTOM_PROVIDER_SEARCH_TERMS = ["custom", "自定义", "custom endpoint"] as const;

export function matchesLocalProviderSearch(query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return false;
  return LOCAL_PROVIDER_SEARCH_TERMS.some((term) => needle.includes(term.toLocaleLowerCase()));
}

export function matchesCustomProviderSearch(query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return false;
  return CUSTOM_PROVIDER_SEARCH_TERMS.some((term) => needle.includes(term.toLocaleLowerCase()));
}

/**
 * Build the deterministic provider view: recommended cards, the "more"
 * ordering, connected cards and grouped search results.
 *
 * Providers are never filtered out by region. Connected providers leave the
 * available lists and appear once in `connected` with `action: "manage"`.
 */
export function buildProviderCatalogView(
  source: ProviderSource,
  options: ProviderCatalogViewOptions,
): ProviderCatalogView {
  const region = resolveProviderRegion(options.preference, options.locale);
  const connectedSet = new Set(options.connectedIds ?? []);
  const collator = makeCollator(options.locale);
  const cards = normalizeProviders(source, connectedSet)
    .map((provider) => makeCard(provider, region))
    .sort((left, right) => compareCards(left, right, collator));
  const limit = Math.max(0, Math.floor(options.recommendedLimit ?? 8));
  const available = cards.filter((card) => !card.connected);
  const connected = cards.filter((card) => card.connected);
  const tiered = options.includeConnectedInTiers ? cards : available;
  const recommended = tiered
    .filter((card) => card.tier === "recommended")
    .slice(0, limit);
  const recommendedIds = new Set(recommended.map((card) => card.id));
  const more = tiered.filter((card) => !recommendedIds.has(card.id));
  const query = options.query ?? "";

  return {
    region,
    preference: options.preference,
    recommended,
    more,
    connected,
    hasMore: more.length > 0,
    moreCount: more.length,
    searching: query.trim().length > 0,
    search: buildSearchGroups(cards, region, query, options.locale ?? "en", options.translate),
  };
}

/** Convenience wrapper for callers that only need the "more/all services" order. */
export function sortProvidersForRegion(
  source: ProviderSource,
  options: ProviderCatalogViewOptions,
): ProviderCard[] {
  const view = buildProviderCatalogView(source, { ...options, query: "" });
  return [...view.recommended, ...view.more, ...view.connected];
}
