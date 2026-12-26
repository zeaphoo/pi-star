"use client";

import type { MessageKey } from "@/lib/i18n/types";
import { useState, useEffect, useCallback, useId, useRef, type ButtonHTMLAttributes, type DragEvent } from "react";
import { useBackToClose } from "@/hooks/useBackToClose";
import { useI18n } from "@/hooks/useI18n";
import type { ModelCatalogPreset, ModelCatalogRecommendation } from "@/lib/model-catalog";
import { parseDiscoveredModels, type DiscoveredModel } from "@/lib/model-discovery";
import { ContextWindowError, normalizeContextWindowOverrides, withContextWindowOverride } from "@/lib/model-context";
import { checkProviderEntries, isOverridesOnly, ProviderEntryError, type ProviderEntryProblem } from "@/lib/model-provider-check";
import { checkImageMaxBytes, DEFAULT_IMAGE_MAX_BYTES, formatImageBytes, ImageMaxBytesError, imageMaxBytes, parseImageMaxBytes, withImageMaxBytes } from "@/lib/model-image-limits";
import { checkSamplingParams, parseSamplingParamsText, samplingParamsApply, SamplingParamsError, samplingParamsText, syncSamplingParamsText, validSamplingParams, type SamplingParamsField } from "@/lib/model-sampling-params";
import { isRecord } from "@/lib/is-record";
import type { ModelContextSettings } from "./ModelContextWindow";
import {
  getLastSettingsSelection,
  setLastSettingsSelection,
} from "@/lib/settings-navigation";
import {
  hasModelCostDraftValue,
  modelCostToDraft,
  modelDropIndex,
  modelsConfigDirty,
  modelSidebarLabel,
  moveModelEntry,
  parseCompleteModelCost,
  providerSidebarLabel,
  savedModelIds,
  serializeHeaderRows,
  setCompatBool,
  setCompatFlag,
  sortModelEntries,
  trackAddedModels,
  collectModelRenames,
  deleteProviderEntry,
  renameProviderEntry,
  updateHeaderRow,
  type HeaderRow,
  type ModelCostDraft,
  type ModelCostKey,
  type ModelOrderChange,
} from "./models-config-helpers";
import {
  ConfigButton,
  ConfigDetail,
  ConfigDetailActions,
  ConfigDetailHeader,
  ConfigDetailHeaderInfo,
  ConfigDetailStack,
  ConfigEmptyState,
  ConfigField,
  ConfigFooter,
  ConfigListAction,
  ConfigPanelShell,
  ConfigSectionTitle,
  ConfigSidebar,
  ConfigSidebarItem,
  ConfigSidebarList,
  ConfigSidebarText,
  ConfigSplitView,
  useConfigDetailNavigation,
} from "./SettingsUi";
import {
  EnabledModelsProviderSwitch,
  EnabledModelsProviderSwitchNote,
  EnabledModelsSection,
  useEnabledModels,
  type EnabledModelsController,
} from "./EnabledModelsSection";
import { providerBadgeLabel } from "./enabled-models-helpers";
import { ProviderIcon } from "./ProviderIcon";
import {
  buildProviderCatalogView,
  loadProviderRegionPreference,
  saveProviderRegionPreference,
  type ProviderRegionPreference,
} from "@/lib/provider-catalog";
import { buildModelOverview } from "@/lib/model-overview";
import {
  backAddFlow,
  createAddFlowState,
  defaultAddSegmentForView,
  leaveAddFlow,
  openAddFlow,
  reduceAddFlow,
  type AddFlowAuthType,
  type AddFlowSegment,
  type AddFlowState,
} from "@/lib/model-add-flow";
import { runModelSetup } from "@/lib/model-setup";
import { onModelsRefreshed } from "@/lib/model-refresh";
import { AddModelService } from "./AddModelService";
import { ModelsOverview } from "./ModelsOverview";
import { ApiKeyDetail, OAuthDetail, type ApiKeyProvider, type OAuthProvider } from "./ModelAuthPanels";
import { SecretTextInput } from "./ModelFormFields";

// ── Types ─────────────────────────────────────────────────────────────────────

interface ModelEntry {
  id: string;
  type?: string;
  name?: string;
  api?: string;
  baseUrl?: string;
  reasoning?: boolean;
  thinkingLevelMap?: Record<string, string | null>;
  input?: string[];
  inputLimits?: Record<string, unknown>;
  contextWindow?: number;
  maxTokens?: number;
  cost?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; tiers?: unknown };
  /** An object, or the typed text while it is not one (Save refuses it). */
  samplingParams?: unknown;
  samplingParamsByThinkingLevel?: unknown;
  headers?: Record<string, string>;
  compat?: Record<string, unknown>;
}

interface ProviderEntry {
  name?: string;
  baseUrl?: string;
  api?: string;
  apiKey?: string;
  headers?: Record<string, string>;
  compat?: Record<string, unknown>;
  models?: ModelEntry[];
  modelOverrides?: Record<string, unknown>;
  imageModelOverrides?: Record<string, unknown>;
  classifierModelOverrides?: Record<string, unknown>;
}

interface ModelsJson {
  providers?: Record<string, ProviderEntry>;
}

type ModelTestState =
  | { phase: "idle" }
  | { phase: "testing" }
  | { phase: "success"; latencyMs?: number; status?: number; responseText?: string }
  | { phase: "error"; message: string; latencyMs?: number; status?: number };

type ModelDiscoveryState =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "success"; models: DiscoveredModel[]; endpoint: string }
  | { phase: "error"; message: string };

type ModelCatalogState =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "success"; recommendation: ModelCatalogRecommendation; appliedCount: number }
  | { phase: "error"; message: string };

type Selection =
  | { type: "provider"; name: string }
  | { type: "model"; providerName: string; index: number }
  | { type: "oauth"; providerId: string }
  | { type: "apikey"; providerId: string };

type ModelsScreen = "overview" | "detail" | "advanced" | "add";

function readRememberedSelection(): Selection | null {
  const raw = getLastSettingsSelection("models");
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== "object") return null;
    const selection = value as Record<string, unknown>;
    if (selection.type === "provider" && typeof selection.name === "string") {
      return { type: "provider", name: selection.name };
    }
    if (selection.type === "model"
      && typeof selection.providerName === "string"
      && typeof selection.index === "number"
      && Number.isInteger(selection.index)
      && selection.index >= 0) {
      return { type: "model", providerName: selection.providerName, index: selection.index };
    }
    if ((selection.type === "oauth" || selection.type === "apikey")
      && typeof selection.providerId === "string") {
      return { type: selection.type, providerId: selection.providerId };
    }
  } catch {
    // Ignore malformed browser state.
  }
  return null;
}

function customSelectionExists(config: ModelsJson, selection: Selection): boolean {
  if (selection.type === "provider") return Boolean(config.providers?.[selection.name]);
  if (selection.type !== "model") return true;
  return Boolean(config.providers?.[selection.providerName]?.models?.[selection.index]);
}

const API_OPTIONS = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"] as const;

const PROVIDER_ENTRY_MESSAGES: Record<ProviderEntryProblem, MessageKey> = {
  empty: "models.providerIncomplete",
  baseUrl: "models.providerNeedsBaseUrl",
};

// ── Form field helpers ────────────────────────────────────────────────────────

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <ConfigField label={label}>{children}</ConfigField>;
}

const inputStyle = {
  padding: "6px 9px",
  background: "var(--bg-panel)",
  border: "1px solid var(--border)",
  borderRadius: 5,
  color: "var(--text)",
  fontSize: 12,
  outline: "none",
  width: "100%",
  boxSizing: "border-box" as const,
};

function TextInput({ value, onChange, placeholder, mono }: { value: string; onChange: (v: string) => void; placeholder?: string; mono?: boolean }) {
  return <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
    style={{ ...inputStyle, fontFamily: mono ? "var(--font-mono)" : "inherit" }} />;
}

function NumInput({ value, onChange, placeholder, invalid }: { value: string; onChange: (v: string) => void; placeholder?: string; invalid?: boolean }) {
  return <input type="number" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
    aria-invalid={invalid || undefined} style={invalid ? { ...inputStyle, borderColor: "var(--danger)" } : inputStyle} />;
}

function Select({ value, onChange, options, required }: { value: string; onChange: (v: string) => void; options: readonly string[]; required?: boolean }) {
  const { t } = useI18n();
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}
      style={{ ...inputStyle, color: value ? "var(--text)" : "var(--text-dim)" }}>
       {!required && <option value="">— {t("i18n.default")} / none —</option>}
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", fontSize: 12, color: "var(--text-muted)" }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)}
        style={{ width: 13, height: 13, accentColor: "var(--accent)", cursor: "pointer" }} />
      {label}
    </label>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <ConfigSectionTitle>{children}</ConfigSectionTitle>;
}

// ── Provider detail ───────────────────────────────────────────────────────────

function ProviderDetail({ name, editingName, provider, onChange, onEditingNameChange, onDelete, onAddModels, enabledModels }: {
  name: string; editingName: string; provider: ProviderEntry;
  onChange: (p: ProviderEntry) => void; onEditingNameChange: (n: string) => void;
  onDelete: () => void;
  onAddModels: (models: DiscoveredModel[]) => void; enabledModels: EnabledModelsController;
}) {
  const { t } = useI18n();
  const [discoveryState, setDiscoveryState] = useState<ModelDiscoveryState>({ phase: "idle" });
  const [discoveryQuery, setDiscoveryQuery] = useState("");
  const [selectedModelIds, setSelectedModelIds] = useState<string[]>([]);
  const discoveryRequestIdRef = useRef(0);
  const selectShownRef = useRef<HTMLInputElement>(null);
  const switchNoteId = useId();
  const set = <K extends keyof ProviderEntry>(k: K, v: ProviderEntry[K]) => onChange({ ...provider, [k]: v });

  useEffect(() => {
    discoveryRequestIdRef.current += 1;
    setDiscoveryState({ phase: "idle" });
    setDiscoveryQuery("");
    setSelectedModelIds([]);
  }, [name, provider.baseUrl, provider.api, provider.apiKey]);

  const handleDiscoverModels = useCallback(async () => {
    if (discoveryState.phase === "loading") return;
    const requestId = ++discoveryRequestIdRef.current;
    setDiscoveryState({ phase: "loading" });
    setSelectedModelIds([]);
    try {
      const res = await fetch("/api/models-config/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerName: name, provider: { ...provider, models: undefined } }),
      });
      const data = await res.json() as { listing?: unknown; endpoint?: string; error?: string };
      if (requestId !== discoveryRequestIdRef.current) return;
      if (!res.ok || data.error || data.listing === undefined) {
        setDiscoveryState({ phase: "error", message: data.error ?? `HTTP ${res.status}` });
        return;
      }
      // The upstream listing arrives whole; every gateway's spelling of a
      // capability is read here, where the models.json fields are written.
      const models = parseDiscoveredModels(data.listing);
      if (models.length === 0) {
        setDiscoveryState({ phase: "error", message: t("i18n.noResults") });
        return;
      }
      setDiscoveryState({ phase: "success", models, endpoint: data.endpoint ?? provider.baseUrl ?? "" });
    } catch (error) {
      if (requestId !== discoveryRequestIdRef.current) return;
      setDiscoveryState({ phase: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }, [discoveryState.phase, name, provider]);

  const existingModelIds = new Set((provider.models ?? []).map((model) => model.id));
  const discoveredModels = discoveryState.phase === "success" ? discoveryState.models : [];
  const normalizedDiscoveryQuery = discoveryQuery.trim().toLocaleLowerCase();
  const filteredDiscoveredModels = discoveredModels.filter((model) => !normalizedDiscoveryQuery
    || model.id.toLocaleLowerCase().includes(normalizedDiscoveryQuery)
    || model.name?.toLocaleLowerCase().includes(normalizedDiscoveryQuery));
  const shownDiscoveredModels = filteredDiscoveredModels.slice(0, 300);
  const selectableShownIds = shownDiscoveredModels
    .filter((model) => !existingModelIds.has(model.id))
    .map((model) => model.id);
  const selectedCount = selectedModelIds.filter((id) => !existingModelIds.has(id)).length;
  const allShownSelected = selectableShownIds.length > 0
    && selectableShownIds.every((id) => selectedModelIds.includes(id));
  const someShownSelected = !allShownSelected
    && selectableShownIds.some((id) => selectedModelIds.includes(id));

  useEffect(() => {
    if (selectShownRef.current) selectShownRef.current.indeterminate = someShownSelected;
  }, [someShownSelected]);

  const toggleDiscoveredModel = (id: string) => {
    setSelectedModelIds((current) => current.includes(id)
      ? current.filter((entry) => entry !== id)
      : [...current, id]);
  };

  const toggleShownModels = () => {
    const shownIds = new Set(selectableShownIds);
    setSelectedModelIds((current) => allShownSelected
      ? current.filter((id) => !shownIds.has(id))
      : Array.from(new Set([...current, ...selectableShownIds])));
  };

  const addSelectedModels = () => {
    if (discoveryState.phase !== "success") return;
    const selected = new Set(selectedModelIds);
    const additions = discoveryState.models.filter((model) => selected.has(model.id) && !existingModelIds.has(model.id));
    if (additions.length === 0) return;
    onAddModels(additions);
    setSelectedModelIds([]);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="config-detail-heading">
        <ConfigDetailHeader>
          <ConfigDetailHeaderInfo>
            <SectionTitle>{t("i18n.provider")}</SectionTitle>
          </ConfigDetailHeaderInfo>
          <ConfigDetailActions>
            <EnabledModelsProviderSwitch providerId={name} controller={enabledModels} noteId={switchNoteId} />
            <ConfigButton variant="danger" size="small" onClick={onDelete}>{t("i18n.delete")}</ConfigButton>
          </ConfigDetailActions>
        </ConfigDetailHeader>
        <EnabledModelsProviderSwitchNote providerId={name} controller={enabledModels} id={switchNoteId} />
      </div>

       <Field label={t("i18n.providerName")}>
        <TextInput value={editingName} onChange={onEditingNameChange} placeholder="provider-name" mono />
      </Field>

      <Field label="Base URL">
        <TextInput value={provider.baseUrl ?? ""} onChange={(v) => set("baseUrl", v || undefined)}
          placeholder="https://api.example.com/v1" mono />
      </Field>

      <Field label="API Key">
        <SecretTextInput value={provider.apiKey ?? ""} onChange={(v) => set("apiKey", v || undefined)}
          placeholder={t("models.apiKeyPlaceholder")} mono />
      </Field>

      <Field label="API">
        <Select value={provider.api ?? ""} onChange={(v) => set("api", v || undefined)} options={API_OPTIONS} />
      </Field>

      <Field label="Headers">
        <HeaderListEditor
          headers={provider.headers}
          onChange={(headers) => set("headers", headers)}
        />
      </Field>

      <Field label={t("models.compatibility")}>
        <div>
          <label className="models-form-checkbox-row">
            <input
              type="checkbox"
              checked={provider.compat?.sendSessionAffinityHeaders === true}
              onChange={(event) => onChange(setCompatFlag(provider, "sendSessionAffinityHeaders", event.target.checked))}
            />
            {t("models.sendSessionAffinityHeaders")}
          </label>
          <p className="models-form-note">{t("models.sendSessionAffinityHeadersHelp")}</p>
        </div>
      </Field>

      <div style={{ borderTop: "1px solid var(--border)", paddingTop: 14, display: "flex", flexDirection: "column", gap: 10 }}>
        {discoveryState.phase !== "success" && (
          <button
            onClick={handleDiscoverModels}
            disabled={discoveryState.phase === "loading"}
            style={{
              alignSelf: "flex-start", height: 30, padding: "0 12px", border: "1px solid var(--border)", borderRadius: 5,
              background: "var(--bg-panel)", color: discoveryState.phase === "loading" ? "var(--text-dim)" : "var(--text-muted)",
              cursor: discoveryState.phase === "loading" ? "not-allowed" : "pointer", fontSize: 11,
            }}
          >
            {discoveryState.phase === "loading" ? t("models.discoveryFetching") : t("models.discoveryFetch")}
          </button>
        )}

        {discoveryState.phase === "error" && (
          <div style={{ padding: "7px 9px", border: "1px solid rgba(239,68,68,0.3)", borderRadius: 5, color: "var(--danger)", fontSize: 11, lineHeight: 1.4 }}>
            {discoveryState.message}
          </div>
        )}

        {discoveryState.phase === "success" && (
          <>
            <input
              value={discoveryQuery}
              onChange={(event) => setDiscoveryQuery(event.target.value)}
              placeholder={t("models.discoveryFilterPlaceholder", { count: discoveryState.models.length })}
              aria-label={t("models.discoveryFilter")}
              style={{ ...inputStyle, width: "100%", minWidth: 0 }}
            />

            <div style={{ maxHeight: 220, overflowY: "auto", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-panel)" }}>
              <label
                style={{
                  minHeight: 32, padding: "5px 9px", display: "flex", alignItems: "center", gap: 8,
                  position: "sticky", top: 0, zIndex: 1, borderBottom: "1px solid var(--border)",
                  background: "var(--bg)", cursor: selectableShownIds.length ? "pointer" : "default",
                  color: "var(--text-muted)", fontSize: 10, fontWeight: 600,
                }}
              >
                <input
                  ref={selectShownRef}
                  type="checkbox"
                  checked={allShownSelected}
                  disabled={selectableShownIds.length === 0}
                  onChange={toggleShownModels}
                  style={{ width: 13, height: 13, accentColor: "var(--accent)", flexShrink: 0 }}
                />
                {t("models.discoverySelectShown")}
              </label>
              {shownDiscoveredModels.length === 0 ? (
                <div style={{ padding: 12, color: "var(--text-dim)", fontSize: 11 }}>{t("models.discoveryNoMatches")}</div>
              ) : shownDiscoveredModels.map((model, index) => {
                const alreadyAdded = existingModelIds.has(model.id);
                const checked = selectedModelIds.includes(model.id);
                return (
                  <label
                    key={model.id}
                    style={{
                      minHeight: 36, padding: "6px 9px", display: "flex", alignItems: "center", gap: 8,
                      borderTop: index === 0 ? "none" : "1px solid var(--border)", cursor: alreadyAdded ? "default" : "pointer",
                      opacity: alreadyAdded ? 0.65 : 1,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked || alreadyAdded}
                      disabled={alreadyAdded}
                      onChange={() => toggleDiscoveredModel(model.id)}
                      style={{ width: 13, height: 13, accentColor: "var(--accent)", flexShrink: 0 }}
                    />
                    <span style={{ minWidth: 0, flex: 1 }}>
                      <span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--text)", fontSize: 11 }}>{model.name ?? model.id}</span>
                      {model.name && <code style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--text-dim)", fontSize: 10, fontFamily: "var(--font-mono)" }}>{model.id}</code>}
                    </span>
                    {alreadyAdded && <span style={{ color: "var(--text-dim)", fontSize: 10 }}>{t("models.discoveryAdded")}</span>}
                  </label>
                );
              })}
            </div>

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <span title={discoveryState.endpoint} style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--text-dim)", fontSize: 10 }}>
                {filteredDiscoveredModels.length > shownDiscoveredModels.length
                  ? t("models.discoveryShowing", { shown: shownDiscoveredModels.length, total: filteredDiscoveredModels.length })
                  : t("models.discoveryFetched", { count: discoveryState.models.length })}
              </span>
              <button
                onClick={addSelectedModels}
                disabled={selectedCount === 0}
                style={{ height: 28, padding: "0 11px", border: "none", borderRadius: 5, background: selectedCount ? "var(--accent)" : "var(--bg-panel)", color: selectedCount ? "var(--accent-contrast)" : "var(--text-dim)", cursor: selectedCount ? "pointer" : "not-allowed", fontSize: 11, fontWeight: 600, whiteSpace: "nowrap" }}
              >
                {selectedCount
                  ? t("models.discoveryAddSelectedCount", { count: selectedCount })
                  : t("models.discoveryAddSelected")}
              </button>
            </div>
          </>
        )}
      </div>

    </div>
  );
}

// ── ThinkingLevelMap editor ───────────────────────────────────────────────────

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type ThinkingLevel = typeof THINKING_LEVELS[number];

const LEVEL_COLORS: Record<ThinkingLevel, string> = {
  off:     "var(--text-dim)",
  minimal: "#6b7280",
  low:     "#60a5fa",
  medium:  "#a78bfa",
  high:    "#f472b6",
  xhigh:   "#fb923c",
  max:     "#ef4444",
};

function ThinkingLevelMapEditor({
  value,
  onChange,
}: {
  value: Record<string, string | null> | undefined;
  onChange: (v: Record<string, string | null> | undefined) => void;
}) {
  const { t } = useI18n();
  const map = value ?? {};

  const setLevel = (level: ThinkingLevel, entry: string | null | "omit") => {
    const next = { ...map };
    if (entry === "omit") {
      delete next[level];
    } else {
      next[level] = entry;
    }
    onChange(Object.keys(next).length ? next : undefined);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {THINKING_LEVELS.map((level) => {
        const raw = map[level];
        const state: "omit" | "null" | "string" =
          !(level in map) ? "omit" : raw === null ? "null" : "string";
        const strVal = typeof raw === "string" ? raw : "";
        const color = LEVEL_COLORS[level];

        const btnBase: React.CSSProperties = {
          padding: "4px 10px",
          fontSize: 10,
          border: "none",
          cursor: "pointer",
          fontWeight: 400,
          transition: "background 0.1s, color 0.1s",
          whiteSpace: "nowrap",
          background: "var(--bg-panel)",
          color: "var(--text-dim)",
        };
        const btnActive: React.CSSProperties = {
          background: "var(--accent)",
          color: "var(--accent-contrast)",
          fontWeight: 600,
        };
        const btnActiveDisabled: React.CSSProperties = {
          background: "#ef4444",
          color: "#fff",
          fontWeight: 600,
        };

        return (
          <div
            key={level}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "5px 4px",
              borderRadius: 6,
              background: "transparent",
              border: "1px solid transparent",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 5, width: 68, flexShrink: 0 }}>
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: color, flexShrink: 0, opacity: state === "null" ? 0.3 : 1 }} />
              <span style={{
                fontSize: 11,
                fontFamily: "var(--font-mono)",
                color: state === "null" ? "var(--text-dim)" : "var(--text-muted)",
                textDecoration: state === "null" ? "line-through" : "none",
              }}>
                {level}
              </span>
            </div>

            <div style={{ display: "flex", borderRadius: 5, border: "1px solid var(--border)", overflow: "hidden", flexShrink: 0 }}>
              <button
                onClick={() => setLevel(level, "omit")}
                style={{ ...btnBase, ...(state === "omit" ? btnActive : {}) }}
              >
                {t("i18n.default")}
              </button>
              <button
                onClick={() => setLevel(level, null)}
                style={{ ...btnBase, borderLeft: "1px solid var(--border)", ...(state === "null" ? btnActiveDisabled : {}) }}
              >
                {t("i18n.disabled")}
              </button>
            </div>

            <div style={{ display: "flex", borderRadius: 5, border: `1px solid ${state === "string" ? "var(--accent)" : "var(--border)"}`, overflow: "hidden", transition: "border-color 0.1s" }}>
              <button
                onClick={() => setLevel(level, strVal || level)}
                style={{ ...btnBase, ...(state === "string" ? btnActive : {}), borderRight: "1px solid var(--border)", flexShrink: 0 }}
              >
                {t("i18n.custom")}
              </button>
              <input
                value={strVal}
                onChange={(e) => setLevel(level, e.target.value)}
                onFocus={() => { if (state !== "string") setLevel(level, strVal || level); }}
                placeholder={level}
                maxLength={10}
                style={{
                  width: "12ch",
                  background: state === "string" ? "var(--bg)" : "var(--bg-panel)",
                  border: "none",
                  outline: "none",
                  color: state === "string" ? "var(--text)" : "var(--text-dim)",
                  fontFamily: "var(--font-mono)",
                  fontSize: 11,
                  padding: "4px 7px",
                  transition: "background 0.1s, color 0.1s",
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── Sampling params editor ────────────────────────────────────────────────────

// JSON text for `samplingParams` / `samplingParamsByThinkingLevel`. The text
// stays local while it parses to the stored object, so typing is never
// reformatted; a change from outside (Clear, catalog undo) replaces it.
function SamplingParamsEditor({ field, label, placeholder, value, onChange }: {
  field: SamplingParamsField;
  label: string;
  placeholder: string;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [text, setText] = useState(() => samplingParamsText(value));
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    setText(syncSamplingParamsText(text, value));
  }
  const invalid = !validSamplingParams(field, value);

  return (
    <div className="config-field">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
        <label htmlFor={id} className="config-field-label">{label}</label>
        {value !== undefined && (
          <button
            type="button"
            onClick={() => onChange(undefined)}
            style={{ fontSize: 10, padding: "2px 5px", background: "none", border: "none", color: "var(--text-dim)", cursor: "pointer" }}
          >
            {t("models.clearAll")}
          </button>
        )}
      </div>
      <textarea
        id={id}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onChange(parseSamplingParamsText(e.target.value));
        }}
        placeholder={placeholder}
        spellCheck={false}
        rows={Math.min(10, Math.max(3, text.split("\n").length))}
        aria-invalid={invalid || undefined}
        style={{
          ...inputStyle,
          fontFamily: "var(--font-mono)",
          fontSize: 11,
          resize: "vertical",
          ...(invalid ? { borderColor: "var(--danger)" } : {}),
        }}
      />
      <code style={{ fontSize: 10, color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>{field}</code>
    </div>
  );
}

// ── Model detail ──────────────────────────────────────────────────────────────

const DEEPSEEK_COMPAT = {
  thinkingFormat: "deepseek",
  requiresReasoningContentOnAssistantMessages: true,
} as const;

function hasDeepseekCompat(model: ModelEntry): boolean {
  return model.compat?.thinkingFormat === "deepseek";
}

function setDeepseekCompat(model: ModelEntry, enabled: boolean): ModelEntry {
  if (enabled) {
    return { ...model, compat: { ...(model.compat ?? {}), ...DEEPSEEK_COMPAT } };
  }
  if (!model.compat) return model;
  const rest = { ...model.compat };
  delete rest.thinkingFormat;
  delete rest.requiresReasoningContentOnAssistantMessages;
  return { ...model, compat: Object.keys(rest).length ? rest : undefined };
}

// Compat can be configured at the provider or model level; provider-composer
// merges them (model wins) at runtime. The UI reads the effective value so
// hand-edited models.json settings are reflected correctly, while toggles
// write to the model entry so a per-model override is explicit.
function effectiveCompat(provider: ProviderEntry, model: ModelEntry): Record<string, unknown> {
  return { ...(provider.compat ?? {}), ...(model.compat ?? {}) };
}

// Editable key/value request-header list for a provider or model. Rows stay
// local so a blank draft is never persisted as an invalid HTTP header name.
function HeaderListEditor({ headers, onChange }: {
  headers: Record<string, string> | undefined;
  onChange: (h: Record<string, string> | undefined) => void;
}) {
  const { t } = useI18n();
  const [rows, setRows] = useState<HeaderRow[]>(() => Object.entries(headers ?? {}).map(
    ([name, value], id) => ({ id, name, value }),
  ));
  const nextRowIdRef = useRef(rows.length);

  const applyRows = (next: HeaderRow[]): void => {
    setRows(next);
    onChange(serializeHeaderRows(next));
  };
  const setEntry = (id: number, changes: Partial<Pick<HeaderRow, "name" | "value">>): void => {
    applyRows(updateHeaderRow(rows, id, changes));
  };
  const removeEntry = (id: number): void => {
    applyRows(rows.filter((row) => row.id !== id));
  };
  const rowBtnStyle = {
    padding: "6px 9px",
    background: "none",
    border: "1px solid rgba(239,68,68,0.3)",
    borderRadius: 4,
    color: "var(--danger)",
    cursor: "pointer",
    fontSize: 11,
    lineHeight: 1,
  } satisfies React.CSSProperties;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {rows.map((row) => (
        <div key={row.id} style={{ display: "flex", gap: 6 }}>
          <input value={row.name} onChange={(e) => setEntry(row.id, { name: e.target.value })}
            placeholder="Header-Name" style={{ ...inputStyle, fontFamily: "var(--font-mono)", flex: 1 }} />
          <input value={row.value} onChange={(e) => setEntry(row.id, { value: e.target.value })}
            placeholder="value" style={{ ...inputStyle, fontFamily: "var(--font-mono)", flex: 1 }} />
          <button onClick={() => removeEntry(row.id)} style={rowBtnStyle}>✕</button>
        </div>
      ))}
      <button onClick={() => setRows((current) => [
        ...current,
        { id: nextRowIdRef.current++, name: "", value: "" },
      ])}
        style={{ padding: "5px 9px", background: "none", border: "1px solid var(--border)", borderRadius: 4, color: "var(--text-muted)", cursor: "pointer", fontSize: 11, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 5, alignSelf: "flex-start" }}>
        + {t("models.addHeader")}
      </button>
    </div>
  );
}

function fillEmptyModelFields(
  model: ModelEntry,
  preset: ModelCatalogPreset,
): { model: ModelEntry; appliedCount: number } {
  const next = { ...model };
  let appliedCount = 0;
  if (!model.name?.trim() && preset.name) {
    next.name = preset.name;
    appliedCount += 1;
  }
  if (model.reasoning === undefined && preset.reasoning === true) {
    next.reasoning = true;
    appliedCount += 1;
  }
  if (!model.input?.length && preset.input?.length) {
    next.input = [...preset.input];
    appliedCount += 1;
  }
  if (model.contextWindow === undefined && preset.contextWindow !== undefined) {
    next.contextWindow = preset.contextWindow;
    appliedCount += 1;
  }
  if (model.maxTokens === undefined && preset.maxTokens !== undefined) {
    next.maxTokens = preset.maxTokens;
    appliedCount += 1;
  }

  if (preset.cost) {
    const cost = { ...(model.cost ?? {}) };
    let filledCostCount = 0;
    for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) {
      if (cost[key] === undefined && preset.cost[key] !== undefined) {
        cost[key] = preset.cost[key];
        filledCostCount += 1;
      }
    }
    const completeCost = parseCompleteModelCost(modelCostToDraft(cost));
    if (filledCostCount > 0 && completeCost) {
      next.cost = { ...cost, ...completeCost };
      appliedCount += filledCostCount;
    }
  }
  return { model: next, appliedCount };
}

function ModelDetail({
  providerName,
  provider,
  model,
  onChange,
  onDelete,
}: {
  providerName: string;
  provider: ProviderEntry;
  model: ModelEntry;
  onChange: (m: ModelEntry) => void;
  onDelete: () => void;
}) {
  const [testState, setTestState] = useState<ModelTestState>({ phase: "idle" });
  const { t } = useI18n();
  const [catalogState, setCatalogState] = useState<ModelCatalogState>({ phase: "idle" });
  const [costEditing, setCostEditing] = useState(false);
  const [costDraft, setCostDraft] = useState<ModelCostDraft>(() => modelCostToDraft(model.cost));
  const costDraftRef = useRef(costDraft);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const testRequestIdRef = useRef(0);
  const effectiveBaseUrl = model.baseUrl ?? provider.baseUrl;
  const catalogRequestIdRef = useRef(0);
  const catalogUndoRef = useRef<ModelEntry | null>(null);
  const costTemplateRef = useRef(model.cost);
  const set = <K extends keyof ModelEntry>(k: K, v: ModelEntry[K]) => onChange({ ...model, [k]: v });
  const setCost = (key: ModelCostKey, value: string) => {
    const nextDraft = { ...costDraftRef.current, [key]: value };
    const completeCost = parseCompleteModelCost(nextDraft);
    const nextModel = { ...model };
    costDraftRef.current = nextDraft;
    setCostDraft(nextDraft);
    if (completeCost) {
      nextModel.cost = { ...(costTemplateRef.current ?? {}), ...completeCost };
      costTemplateRef.current = nextModel.cost;
    } else {
      delete nextModel.cost;
    }
    onChange(nextModel);
  };
  const toggleCostEditing = () => {
    if (costEditing) {
      setCostEditing(false);
      return;
    }
    costTemplateRef.current = model.cost;
    const nextDraft = modelCostToDraft(model.cost);
    costDraftRef.current = nextDraft;
    setCostDraft(nextDraft);
    setCostEditing(true);
  };
  const testSummary = (() => {
    if (testState.phase === "idle") return null;
     if (testState.phase === "testing") return t("i18n.testingModel");
    const meta = [
      testState.latencyMs !== undefined ? `${testState.latencyMs}ms` : null,
      testState.status !== undefined ? `HTTP ${testState.status}` : null,
    ].filter(Boolean);
    if (testState.phase === "success") {
       return [t("i18n.connected"), ...meta, testState.responseText || null].filter(Boolean).join(" · ");
    }
     return [t("i18n.failed"), ...meta, testState.message].filter(Boolean).join(" · ");
  })();

  useEffect(() => {
    testRequestIdRef.current += 1;
    setTestState({ phase: "idle" });
    // An in-flight result belongs to the old draft, including after unmount.
    return () => { testRequestIdRef.current += 1; };
  }, [providerName, provider, model]);

  useEffect(() => {
    catalogRequestIdRef.current += 1;
    setCatalogState({ phase: "idle" });
    catalogUndoRef.current = null;
  }, [providerName, effectiveBaseUrl, model.id]);

  const handleTest = useCallback(async () => {
    if (!model.id.trim() || testState.phase === "testing") return;
    const requestId = ++testRequestIdRef.current;
    setTestState({ phase: "testing" });
    try {
      const res = await fetch("/api/models-config/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerName, provider, model }),
      });
      const d = await res.json() as {
        ok?: boolean;
        error?: string;
        latencyMs?: number;
        status?: number;
        responseText?: string;
      };
      if (requestId !== testRequestIdRef.current) return;
      if (!res.ok || !d.ok) {
        setTestState({
          phase: "error",
          message: d.error ?? `HTTP ${res.status}`,
          latencyMs: d.latencyMs,
          status: d.status,
        });
        return;
      }
      setTestState({
        phase: "success",
        latencyMs: d.latencyMs,
        status: d.status,
        responseText: d.responseText,
      });
    } catch (e) {
      if (requestId !== testRequestIdRef.current) return;
      setTestState({ phase: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }, [model, provider, providerName, testState.phase]);

  const handleCatalogFill = useCallback(async () => {
    const query = model.id.trim();
    if (!query || catalogState.phase === "loading") return;
    const requestId = ++catalogRequestIdRef.current;
    setCatalogState({ phase: "loading" });
    try {
      const params = new URLSearchParams({ q: query, provider: providerName, limit: "50" });
      if (effectiveBaseUrl?.trim()) params.set("baseUrl", effectiveBaseUrl.trim());
      const res = await fetch(`/api/models-config/catalog?${params}`);
      const data = await res.json() as { recommendation?: ModelCatalogRecommendation; error?: string };
      if (requestId !== catalogRequestIdRef.current) return;
      if (!res.ok || data.error || !data.recommendation) {
        setCatalogState({ phase: "error", message: data.error ?? `HTTP ${res.status}` });
        return;
      }
      const filled = fillEmptyModelFields(model, data.recommendation.preset);
      if (filled.appliedCount > 0) {
        catalogUndoRef.current = model;
        onChange(filled.model);
      }
      setCostEditing(false);
      setCatalogState({
        phase: "success",
        recommendation: data.recommendation,
        appliedCount: filled.appliedCount,
      });
    } catch (error) {
      if (requestId !== catalogRequestIdRef.current) return;
      setCatalogState({ phase: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }, [catalogState.phase, model, onChange, effectiveBaseUrl, providerName]);

  const undoCatalogFill = () => {
    const previous = catalogUndoRef.current;
    if (!previous) return;
    catalogUndoRef.current = null;
    onChange(previous);
    setCatalogState({ phase: "idle" });
  };

  const catalogResultSummary = (() => {
    if (catalogState.phase !== "success") return null;
    const { recommendation, appliedCount } = catalogState;
    const applied = appliedCount > 0
      ? t("models.catalogFilled", { count: appliedCount })
      : t("models.catalogNoEmptyFields");
    if (recommendation.price.status === "unreliable") {
      const price = recommendation.price.reason === "no-exact-match"
        ? t("models.catalogNoExactMatch")
        : t("models.catalogPriceUnreliable");
      return `${applied} · ${price}`;
    }
    const price = recommendation.price.method === "provider"
      ? t("models.catalogPriceProvider", { provider: recommendation.price.providerName ?? recommendation.price.providerId ?? providerName })
      : recommendation.price.method === "base-url"
        ? t("models.catalogPriceBaseUrl", { provider: recommendation.price.providerName ?? recommendation.price.providerId ?? providerName })
        : t("models.catalogPriceConsensus", {
            support: recommendation.price.support,
            total: recommendation.price.total,
          });
    return `${applied} · ${price}`;
  })();
  const catalogStatusText = catalogState.phase === "error"
    ? catalogState.message
    : catalogResultSummary;
  const catalogStatusColor = catalogState.phase === "error"
    ? "var(--danger)"
    : catalogState.phase === "success" && catalogState.recommendation.price.status === "unreliable"
      ? "var(--warning)"
      : "var(--text-dim)";
  const costFields = [
    { key: "input", label: t("models.costInput") },
    { key: "output", label: t("models.costOutput") },
    { key: "cacheRead", label: t("models.costCacheRead") },
    { key: "cacheWrite", label: t("models.costCacheWrite") },
  ] as const;
  const formatCost = (key: ModelCostKey): string => {
    const value = model.cost?.[key];
    return value === undefined ? t("models.notProvided") : `$${String(value)}`;
  };
  const remainingCompatKeys = new Set(Object.keys(model.compat ?? {}));
  let compatibilityOverrideCount = 0;
  if (hasDeepseekCompat(model)) {
    compatibilityOverrideCount += 1;
    remainingCompatKeys.delete("thinkingFormat");
    remainingCompatKeys.delete("requiresReasoningContentOnAssistantMessages");
  }
  if (Object.prototype.hasOwnProperty.call(model.compat ?? {}, "supportsDeveloperRole")) {
    compatibilityOverrideCount += 1;
    remainingCompatKeys.delete("supportsDeveloperRole");
  }
  compatibilityOverrideCount += remainingCompatKeys.size;
  const imageLimit = imageMaxBytes(model);
  const parsedImageLimit = parseImageMaxBytes(imageLimit);
  const advancedSummaryParts = [
    model.baseUrl ? t("models.baseUrlOverride") : null,
    model.api ? `API: ${model.api}` : null,
    Object.keys(model.headers ?? {}).length
      ? t("models.headersSummary", { count: Object.keys(model.headers ?? {}).length })
      : null,
    compatibilityOverrideCount
      ? t("models.compatSummary", { count: compatibilityOverrideCount })
      : null,
    Object.keys(model.thinkingLevelMap ?? {}).length
      ? t("models.thinkingSummary", { count: Object.keys(model.thinkingLevelMap ?? {}).length })
      : null,
    parsedImageLimit !== undefined
      ? t("models.imageMaxBytesSummary", { size: formatImageBytes(parsedImageLimit) })
      : null,
    isRecord(model.samplingParams) && Object.keys(model.samplingParams).length
      ? t("models.samplingSummary", { count: Object.keys(model.samplingParams).length })
      : null,
    isRecord(model.samplingParamsByThinkingLevel) && Object.keys(model.samplingParamsByThinkingLevel).length
      ? t("models.samplingByLevelSummary", { count: Object.keys(model.samplingParamsByThinkingLevel).length })
      : null,
  ].filter((part): part is string => Boolean(part));
  // pi sends sampling params only on OpenAI-compatible APIs; a value already set stays editable.
  // The per-level overrides show only once models.json sets them, so the section keeps one field.
  const showSampling = samplingParamsApply(model.api ?? provider.api) || model.samplingParams !== undefined;
  const showSamplingByLevel = model.samplingParamsByThinkingLevel !== undefined;
  const advancedSummary = advancedSummaryParts.length
    ? advancedSummaryParts.join(" · ")
    : t("models.providerDefaults");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <ConfigDetailHeader>
        <ConfigDetailHeaderInfo>
          <SectionTitle>{t("i18n.model")}</SectionTitle>
        </ConfigDetailHeaderInfo>
        <ConfigDetailActions>
          {testSummary && (
            <span
              title={testSummary}
              style={{
                maxWidth: 260,
                height: 28,
                padding: "0 8px",
                border: `1px solid ${testState.phase === "error" ? "#fecaca" : testState.phase === "success" ? "#bbf7d0" : "var(--border)"}`,
                borderRadius: 4,
                background: testState.phase === "error" ? "#fee2e2" : testState.phase === "success" ? "#dcfce7" : "#e5e7eb",
                color: "#111827",
                fontSize: 11,
                display: "inline-flex",
                alignItems: "center",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
                boxSizing: "border-box",
              }}
            >
              {testSummary}
            </span>
          )}
          <ConfigButton
            size="small"
            variant={testState.phase === "success" ? "primary" : "secondary"}
            onClick={testState.phase === "success" ? () => setTestState({ phase: "idle" }) : handleTest}
            disabled={!model.id.trim() || testState.phase === "testing"}
            title={t("i18n.testConnection")}
            className={testState.phase === "success" ? "is-success" : undefined}
          >
            {testState.phase === "success" && (
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
             {testState.phase === "testing" ? t("i18n.checking") : testState.phase === "success" ? t("common.ok") : t("i18n.test")}
          </ConfigButton>
          <ConfigButton variant="danger" size="small" onClick={onDelete}>{t("i18n.remove")}</ConfigButton>
        </ConfigDetailActions>
      </ConfigDetailHeader>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <Field label="ID *"><TextInput value={model.id} onChange={(v) => set("id", v)} placeholder="model-id" mono /></Field>
        <Field label="Name"><TextInput value={model.name ?? ""} onChange={(v) => set("name", v || undefined)} placeholder={t("models.displayNamePlaceholder")} /></Field>
      </div>

      <div style={{ padding: "2px 0" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <button
            onClick={() => void handleCatalogFill()}
            disabled={!model.id.trim() || catalogState.phase === "loading"}
            style={{
              height: 28, padding: "0 10px", border: "1px solid var(--border)", borderRadius: 5,
              background: "var(--bg-panel)",
              color: !model.id.trim() || catalogState.phase === "loading" ? "var(--text-dim)" : "var(--text-muted)",
              cursor: !model.id.trim() || catalogState.phase === "loading" ? "not-allowed" : "pointer",
              fontSize: 11,
            }}
          >
            {catalogState.phase === "loading" ? t("models.catalogFilling") : t("models.catalogFill")}
          </button>
          <a
            href="https://github.com/anomalyco/models.dev"
            target="_blank"
            rel="noreferrer"
            style={{ marginLeft: "auto", color: "var(--text-dim)", fontSize: 10, textDecoration: "none" }}
          >
            {t("models.catalogSource")}
          </a>
        </div>

        {catalogStatusText && (
          <div
            aria-live="polite"
            style={{
              marginTop: 8, display: "flex", alignItems: "center",
              justifyContent: "space-between", gap: 8, color: catalogStatusColor, fontSize: 10,
            }}
          >
            <span
              title={catalogStatusText}
              style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
            >
              {catalogStatusText}
            </span>
            {catalogUndoRef.current && (
              <button
                onClick={undoCatalogFill}
                style={{ flexShrink: 0, padding: "0 2px", border: "none", background: "none", color: "var(--accent)", cursor: "pointer", fontSize: 10 }}
              >
                {t("models.catalogUndo")}
              </button>
            )}
          </div>
        )}
      </div>

      <div>
        <SectionTitle>{t("models.capabilities")}</SectionTitle>
        <div style={{ display: "flex", gap: 20, flexWrap: "wrap", marginTop: 8 }}>
          <Check label={t("models.reasoning")} checked={model.reasoning ?? false} onChange={(v) => set("reasoning", v || undefined)} />
          <Check label={t("models.imageInput")} checked={model.input?.includes("image") ?? false}
            onChange={(v) => set("input", v ? ["text", "image"] : undefined)} />
        </div>
      </div>

      <section>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <SectionTitle>{t("models.modelSpecs")}</SectionTitle>
          <button
            type="button"
            onClick={toggleCostEditing}
            aria-expanded={costEditing}
            style={{ padding: "2px 4px", border: "none", background: "transparent", color: "var(--accent)", cursor: "pointer", fontSize: 10 }}
          >
            {costEditing ? t("models.finishEditingCosts") : t("models.editCosts")}
          </button>
        </div>

        <div style={{ marginTop: 10, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 10 }}>
          <Field label={t("models.contextWindow")}>
            <NumInput value={model.contextWindow !== undefined ? String(model.contextWindow) : ""}
              onChange={(v) => set("contextWindow", v ? parseInt(v) : undefined)} placeholder="128000" />
          </Field>
          <Field label={t("models.maxOutputTokens")}>
            <NumInput value={model.maxTokens !== undefined ? String(model.maxTokens) : ""}
              onChange={(v) => set("maxTokens", v ? parseInt(v) : undefined)} placeholder="16384" />
          </Field>
        </div>

        <div style={{ marginTop: 16 }}>
          <div style={{ fontSize: 10, color: "var(--text-dim)", fontWeight: 600, textTransform: "uppercase" }}>
            {t("models.costPerMillion")}
          </div>
          {costEditing ? (
            <div style={{ marginTop: 8, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))", gap: 8 }}>
              {costFields.map(({ key, label }) => (
                <Field key={key} label={label}>
                  <NumInput value={costDraft[key]} onChange={(v) => setCost(key, v)} placeholder="0" />
                </Field>
              ))}
              {hasModelCostDraftValue(costDraft) && !parseCompleteModelCost(costDraft) && (
                <div aria-live="polite" style={{ gridColumn: "1 / -1", color: "var(--warning)", fontSize: 10 }}>
                  {t("models.costAllRequired")}
                </div>
              )}
            </div>
          ) : (
            <div style={{ marginTop: 8, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(105px, 1fr))", gap: "8px 16px" }}>
              {costFields.map(({ key, label }) => {
                const missing = model.cost?.[key] === undefined;
                return (
                  <div key={key} style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 10, color: "var(--text-dim)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{label}</div>
                    <div style={{ marginTop: 3, color: missing ? "var(--text-dim)" : "var(--text)", fontSize: 12, fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums" }}>
                      {formatCost(key)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <section style={{ borderTop: "1px solid var(--border)", paddingTop: 4 }}>
        <button
          type="button"
          onClick={() => setAdvancedOpen((open) => !open)}
          aria-expanded={advancedOpen}
          aria-controls="model-advanced-settings"
          style={{
            width: "100%", minHeight: 48, padding: "8px 0", border: "none", background: "transparent",
            display: "grid", gridTemplateColumns: "minmax(0, 1fr) 18px", alignItems: "center", gap: 10,
            color: "var(--text)", cursor: "pointer", textAlign: "left",
          }}
        >
          <span style={{ minWidth: 0 }}>
            <span style={{ display: "block", fontSize: 11, fontWeight: 600 }}>{t("models.advancedSettings")}</span>
            <span style={{ display: "block", marginTop: 3, color: "var(--text-dim)", fontSize: 10, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {advancedSummary}
            </span>
          </span>
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            style={{ color: "var(--text-dim)", transform: advancedOpen ? "rotate(180deg)" : "none", transition: "transform 0.15s ease" }}
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>

        {advancedOpen && (
          <div id="model-advanced-settings" style={{ display: "flex", flexDirection: "column", gap: 14, padding: "4px 0 16px" }}>
            <Field label={t("models.baseUrlOverride")}>
              <TextInput value={model.baseUrl ?? ""} onChange={(v) => set("baseUrl", v.trim() || undefined)}
                placeholder={provider.baseUrl ?? t("models.providerDefaults")} mono />
            </Field>

            <Field label={t("models.apiOverride")}>
              <Select value={model.api ?? ""} onChange={(v) => set("api", v || undefined)} options={API_OPTIONS} />
            </Field>

            <Field label={t("models.headers")}>
              <HeaderListEditor
                headers={model.headers}
                onChange={(headers) => set("headers", headers)}
              />
              <span style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2 }}>
                {t("models.headersHelp")}
              </span>
            </Field>

            {(model.input?.includes("image") || imageLimit !== undefined) && (
              <Field label={t("models.imageMaxBytes")}>
                <NumInput
                  value={imageLimit === undefined ? "" : String(imageLimit)}
                  onChange={(v) => onChange(withImageMaxBytes(model, v.trim() || undefined))}
                  placeholder={String(DEFAULT_IMAGE_MAX_BYTES)}
                  invalid={parsedImageLimit === undefined && imageLimit !== undefined}
                />
                <span style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2 }}>
                  {parsedImageLimit !== undefined && `${formatImageBytes(parsedImageLimit)} · `}
                  {t("models.imageMaxBytesHelp", { size: formatImageBytes(DEFAULT_IMAGE_MAX_BYTES) })}
                </span>
                <code style={{ fontSize: 10, color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
                  inputLimits.images.resize.maxBytes
                </code>
              </Field>
            )}

            {model.reasoning && (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <SectionTitle>{t("models.compatibility")}</SectionTitle>
                <Check
                  label={t("models.deepSeekThinkingCompat")}
                  checked={hasDeepseekCompat(model)}
                  onChange={(v) => onChange(setDeepseekCompat(model, v))}
                />
                <Check
                  label={t("models.developerRole")}
                  checked={effectiveCompat(provider, model)["supportsDeveloperRole"] !== false}
                  onChange={(v) => onChange(setCompatBool(model, "supportsDeveloperRole", v))}
                />
                {(model.api ?? provider.api) === "anthropic-messages" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <Check
                      label={t("models.adaptiveThinking")}
                      checked={effectiveCompat(provider, model)["forceAdaptiveThinking"] === true}
                      onChange={(v) => onChange(setCompatFlag(model, "forceAdaptiveThinking", v, provider.compat?.["forceAdaptiveThinking"] === true))}
                    />
                    <code style={{ fontSize: 10, color: "var(--text-dim)", fontFamily: "var(--font-mono)", paddingLeft: 19 }}>
                      compat.forceAdaptiveThinking
                    </code>
                  </div>
                )}
                <div style={{ marginTop: 4 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 8 }}>
                    <SectionTitle>{t("models.thinkingLevelMap")}</SectionTitle>
                    {model.thinkingLevelMap && (
                      <button
                        type="button"
                        onClick={() => set("thinkingLevelMap", undefined)}
                        style={{ fontSize: 10, padding: "2px 5px", background: "none", border: "none", color: "var(--text-dim)", cursor: "pointer" }}
                      >
                        {t("models.clearAll")}
                      </button>
                    )}
                  </div>
                  <ThinkingLevelMapEditor
                    value={model.thinkingLevelMap}
                    onChange={(v) => set("thinkingLevelMap", v)}
                  />
                </div>

                {showSampling && (
                  <SamplingParamsEditor
                    field="samplingParams"
                    label={t("models.samplingParams")}
                    placeholder={'{ "temperature": 0.7, "top_p": 0.8 }'}
                    value={model.samplingParams}
                    onChange={(v) => set("samplingParams", v as ModelEntry["samplingParams"])}
                  />
                )}
                {showSamplingByLevel && (
                  <SamplingParamsEditor
                    field="samplingParamsByThinkingLevel"
                    label={t("models.samplingByLevel")}
                    placeholder={'{ "off": { "temperature": 0.7 }, "high": { "top_k": 20 } }'}
                    value={model.samplingParamsByThinkingLevel}
                    onChange={(v) => set("samplingParamsByThinkingLevel", v as ModelEntry["samplingParamsByThinkingLevel"])}
                  />
                )}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function ModelsConfig({ onClose, embedded = false, cwd = null, initialView = "overview" }: {
  onClose: () => void; embedded?: boolean; cwd?: string | null;
  /** One-shot landing view: onboarding asks for the add flow, ordinary opens stay on the overview. */
  initialView?: "overview" | "add";
}) {
  const { t, locale } = useI18n();
  const { closeDetail } = useConfigDetailNavigation();
  // `enabledModels` lives in pi's settings, not models.json, so these switches
  // apply immediately instead of waiting for this panel's Save button.
  const enabledModels = useEnabledModels(cwd);
  const [config, setConfig] = useState<ModelsJson>({ providers: {} });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Set when models.json could not be read. Saving stays disabled: the draft
  // would not contain the file's providers, and a save replaces the whole file.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savedOk, setSavedOk] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(readRememberedSelection);
  const [oauthProviders, setOauthProviders] = useState<OAuthProvider[]>([]);
  const [apiKeyProviders, setApiKeyProviders] = useState<ApiKeyProvider[]>([]);
  /** Runtime display names of every provider, including ones with no chat models. */
  const [providerNames, setProviderNames] = useState<Record<string, string>>({});
  /** Set once the provider lists have answered; until then an overrides-only entry may be a managed provider's. */
  const [authListed, setAuthListed] = useState(false);
  const [defaultModel, setDefaultModel] = useState<{ provider: string; modelId: string } | null>(null);
  const [screen, setScreen] = useState<ModelsScreen>(initialView === "add" ? "add" : "overview");
  const [addFlow, setAddFlow] = useState<AddFlowState>(() => createAddFlowState(loadProviderRegionPreference()));
  const initialAddViewRef = useRef(initialView === "add");
  const addReturnScreenRef = useRef<"overview" | "advanced">("overview");
  const addRequestIdRef = useRef(0);
  const overviewAddButtonRef = useRef<HTMLButtonElement>(null);
  const advancedAddButtonRef = useRef<HTMLButtonElement>(null);
  const pendingFocusRef = useRef<"overview-add" | "advanced-add" | null>(null);
  /** The models.json draft as last read or written; the footer Save acts on a diff from it. */
  const savedConfigRef = useRef("");
  /** Provider ids as models.json has them on disk, and where renames moved them. */
  const savedProvidersRef = useRef<Set<string>>(new Set());
  const renamesRef = useRef<Map<string, string>>(new Map());
  /**
   * Per provider, the model id saved at each slot, or null for a model added
   * since. Mirroring the draft's array moves is what lets a save tell a rename
   * from an unrelated edit without guessing.
   */
  const savedModelIdsRef = useRef<Map<string, (string | null)[]>>(new Map());
  /** Sidebar row keys by model object: a moved row stays mounted, and keeps focus. */
  const modelKeysRef = useRef(new WeakMap<ModelEntry, string>());
  const modelKeySequenceRef = useRef(0);
  /** The model row being dragged, and the row its drop line is on. */
  const draggedModelRef = useRef<{ providerName: string; index: number } | null>(null);
  const [modelDrop, setModelDrop] = useState<{ providerName: string; index: number; after: boolean } | null>(null);
  // Selecting several models of one custom provider to delete them in one go.
  // Delete changes the draft only; Save writes models.json.
  const [bulkProvider, setBulkProvider] = useState<string | null>(null);
  const [bulkIndices, setBulkIndices] = useState<number[]>([]);
  const bulkAnchorRef = useRef<number | null>(null);

  const stopBulk = useCallback(() => {
    setBulkProvider(null);
    setBulkIndices([]);
    bulkAnchorRef.current = null;
  }, []);
  /** The provider name field while it differs from the provider's id. */
  const [providerNameDraft, setProviderNameDraft] = useState<{ provider: string; name: string } | null>(null);
  const dirty = !loading
    && !loadError
    && modelsConfigDirty(
      config,
      savedConfigRef.current,
      providerNameDraft?.name.trim(),
      providerNameDraft?.provider,
    );
  const footerVisible = dirty || saving || savedOk || saveError !== null || loadError !== null;

  const refreshAuthProviders = useCallback(() => fetch("/api/auth/providers")
    .then((r) => r.json())
    .then((d: { oauthProviders?: OAuthProvider[]; apiKeyProviders?: ApiKeyProvider[]; providerNames?: Record<string, string> }) => {
      if (Array.isArray(d.oauthProviders)) setOauthProviders(d.oauthProviders);
      if (Array.isArray(d.apiKeyProviders)) setApiKeyProviders(d.apiKeyProviders);
      setProviderNames(d.providerNames ?? {});
    })
    .catch(() => {})
    .finally(() => setAuthListed(true)), []);

  const refreshDefaultModel = useCallback(() => fetch("/api/models")
    .then((r) => (r.ok ? r.json() : null))
    .then((d: { defaultModel?: { provider?: unknown; modelId?: unknown } | null } | null) => {
      const provider = typeof d?.defaultModel?.provider === "string" ? d.defaultModel.provider : "";
      const modelId = typeof d?.defaultModel?.modelId === "string" ? d.defaultModel.modelId : "";
      setDefaultModel(provider && modelId ? { provider, modelId } : null);
    })
    .catch(() => {}), []);

  // A connect route wrote one provider straight into models.json; re-read it so
  // the overview and the next local/custom visit know the stored entries.
  const refreshStoredConfig = useCallback(() => fetch("/api/models-config")
    .then(async (r) => {
      const d = await r.json() as ModelsJson & { error?: string };
      if (!r.ok || d.error) throw new Error(d.error ?? `HTTP ${r.status}`);
      return d;
    })
    .then((d) => {
      const normalized = d.providers ? d : { ...d, providers: {} };
      setConfig(normalized);
      savedConfigRef.current = JSON.stringify(normalized);
      savedProvidersRef.current = new Set(Object.keys(normalized.providers ?? {}));
      savedModelIdsRef.current = savedModelIds(normalized);
    })
    .catch(() => {}), []);

  // Follow background refreshes started elsewhere (launch, refocus, online),
  // but opening this panel never starts a network refresh or waits on one: the
  // cached models.json and model snapshot render first, and any completed
  // background refresh updates them in place.
  useEffect(() => onModelsRefreshed(() => {
    void refreshAuthProviders();
    void refreshDefaultModel();
    void refreshStoredConfig();
  }), [refreshAuthProviders, refreshDefaultModel, refreshStoredConfig]);

  // pi lists a provider's models only once it can authenticate them, so a
  // login, an API key or a disconnect changes this view too — reloading the
  // auth list alone would leave the panel saying "sign in to this provider".
  const reloadAfterAuthChange = useCallback(() => {
    void refreshAuthProviders();
    void refreshDefaultModel();
    enabledModels.refresh();
  }, [refreshAuthProviders, refreshDefaultModel, enabledModels.refresh]);

  // A credential just arrived: the embedded catalog answers at once, and the
  // provider's own `/models` list — the models that key can actually use —
  // replaces it a moment later. No button press, as pi does on login.
  const syncProviderCatalog = useCallback((providerId: string) => {
    reloadAfterAuthChange();
    void fetch("/api/models/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: providerId }),
    })
      .catch(() => {})
      .finally(() => reloadAfterAuthChange());
  }, [reloadAfterAuthChange]);

  useEffect(() => {
    fetch("/api/models-config")
      .then(async (r) => {
        const d = await r.json() as ModelsJson & { error?: string };
        if (!r.ok || d.error) throw new Error(d.error ?? `HTTP ${r.status}`);
        return d;
      })
      .then((d) => {
        const normalized = d.providers ? d : { ...d, providers: {} };
        setConfig(normalized);
        savedConfigRef.current = JSON.stringify(normalized);
        savedProvidersRef.current = new Set(Object.keys(normalized.providers ?? {}));
        savedModelIdsRef.current = savedModelIds(normalized);
        const keys = Object.keys(normalized.providers ?? {});
        setSelection((current) => current && customSelectionExists(normalized, current)
          ? current
          : keys[0]
            ? { type: "provider", name: keys[0] }
            : null);
      })
      .catch((e: unknown) => setLoadError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
    void refreshAuthProviders();
    void refreshDefaultModel();
  }, [refreshAuthProviders, refreshDefaultModel]);

  useEffect(() => {
    if (selection) setLastSettingsSelection("models", JSON.stringify(selection));
  }, [selection]);

  // An overrides-only entry belongs to its managed provider, not a duplicate custom provider.
  useEffect(() => {
    if (selection?.type !== "provider") return;
    const entry = config.providers?.[selection.name];
    if (!entry || !isOverridesOnly(entry)) return;
    if (oauthProviders.some((provider) => provider.id === selection.name)) {
      setSelection({ type: "oauth", providerId: selection.name });
    } else if (apiKeyProviders.some((provider) => provider.id === selection.name)) {
      setSelection({ type: "apikey", providerId: selection.name });
    }
  }, [apiKeyProviders, config.providers, oauthProviders, selection]);

  const contextSettings = (providerId: string): ModelContextSettings => ({
    overrides: config.providers?.[providerId]?.modelOverrides,
    disabled: loading || saving || loadError !== null,
    onChange: (modelId, value) => {
      try {
        setConfig(withContextWindowOverride(config, providerId, modelId, value));
        setSavedOk(false);
        setSaveError(null);
      } catch (error) {
        setSaveError(String(error));
      }
    },
  });

  const updateProvider = useCallback((name: string, p: ProviderEntry) => {
    setConfig((prev) => ({ ...prev, providers: { ...(prev.providers ?? {}), [name]: p } }));
  }, []);

  /** Moves a provider in `draft`; returns the moved config, or null when the id is taken. */
  const applyProviderRename = useCallback((draft: ModelsJson, oldName: string, newName: string): ModelsJson | null => {
    // Remember where each saved provider ended up, so the enabledModels entries
    // can follow it on save instead of pointing at an id that no longer exists.
    const next = renameProviderEntry(draft, {
      savedProviders: savedProvidersRef.current,
      renames: renamesRef.current,
      slots: savedModelIdsRef.current,
    }, oldName, newName);
    if (!next) return null;
    setConfig(next);
    setProviderNameDraft(null);
    setSelection((prev) => {
      if (!prev) return prev;
      if (prev.type === "provider" && prev.name === oldName) return { type: "provider", name: newName };
      if (prev.type === "model" && prev.providerName === oldName) return { ...prev, providerName: newName };
      return prev;
    });
    return next;
  }, []);

  const discardChanges = useCallback(() => {
    if (!savedConfigRef.current) return;
    let saved: ModelsJson;
    try {
      saved = JSON.parse(savedConfigRef.current) as ModelsJson;
    } catch {
      return;
    }
    setConfig(saved);
    savedProvidersRef.current = new Set(Object.keys(saved.providers ?? {}));
    savedModelIdsRef.current = savedModelIds(saved);
    renamesRef.current.clear();
    setProviderNameDraft(null);
    setSaveError(null);
    setSavedOk(false);
    setModelDrop(null);
    draggedModelRef.current = null;
    const keys = Object.keys(saved.providers ?? {});
    setSelection((current) => current && customSelectionExists(saved, current)
      ? current
      : keys[0]
        ? { type: "provider", name: keys[0] }
        : null);
  }, []);

  const deleteProvider = useCallback((name: string) => {
    const next = deleteProviderEntry(config, {
      savedProviders: savedProvidersRef.current,
      renames: renamesRef.current,
      slots: savedModelIdsRef.current,
    }, name);
    const remaining = Object.keys(next.providers ?? {});
    setProviderNameDraft((prev) => prev?.provider === name ? null : prev);
    setConfig(next);
    setSelection(remaining.length > 0 ? { type: "provider", name: remaining[0] } : null);
    // A phone goes back to the list the provider left, not to another provider's detail.
    closeDetail();
  }, [config, closeDetail]);

  const addModel = useCallback((providerName: string) => {
    trackAddedModels(savedModelIdsRef.current, providerName, 1);
    setConfig((prev) => {
      const provider = prev.providers?.[providerName] ?? {};
      const models = [...(provider.models ?? []), { id: "" }];
      return { ...prev, providers: { ...(prev.providers ?? {}), [providerName]: { ...provider, models } } };
    });
    setConfig((prev) => {
      const idx = (prev.providers?.[providerName]?.models?.length ?? 1) - 1;
      setSelection({ type: "model", providerName, index: idx });
      return prev;
    });
  }, []);

  const addDiscoveredModels = useCallback((providerName: string, discovered: DiscoveredModel[]) => {
    setConfig((prev) => {
      const known = new Set((prev.providers?.[providerName]?.models ?? []).map((model) => model.id));
      trackAddedModels(
        savedModelIdsRef.current,
        providerName,
        discovered.filter((model) => !known.has(model.id)).length,
      );
      const provider = prev.providers?.[providerName] ?? {};
      const models = [...(provider.models ?? [])];
      const existingIds = new Set(models.map((model) => model.id));
      for (const discoveredModel of discovered) {
        if (existingIds.has(discoveredModel.id)) continue;
        existingIds.add(discoveredModel.id);
        // Keeps the capabilities the upstream published (#856).
        models.push({ ...discoveredModel });
      }
      return { ...prev, providers: { ...(prev.providers ?? {}), [providerName]: { ...provider, models } } };
    });
  }, []);

  const updateModel = useCallback((providerName: string, index: number, m: ModelEntry) => {
    setConfig((prev) => {
      const provider = prev.providers?.[providerName] ?? {};
      const models = [...(provider.models ?? [])];
      // The edited model keeps its row key, so its sidebar row is not remounted on every keystroke.
      const key = modelKeysRef.current.get(models[index]);
      if (key) modelKeysRef.current.set(m, key);
      models[index] = m;
      return { ...prev, providers: { ...(prev.providers ?? {}), [providerName]: { ...provider, models } } };
    });
  }, []);

  const applyModelOrder = useCallback((change: ModelOrderChange<ModelsJson> | null) => {
    if (!change) return;
    setConfig(change.config);
    setSavedOk(false);
    setSaveError(null);
    setSelection((current) => current?.type === "model" && current.providerName === change.providerName
      ? { ...current, index: change.order.indexOf(current.index) }
      : current);
  }, []);

  const moveModel = useCallback((providerName: string, from: number, to: number) => {
    if (saving || loadError) return;
    applyModelOrder(moveModelEntry(config, savedModelIdsRef.current, providerName, from, to));
  }, [applyModelOrder, config, loadError, saving]);

  /**
   * Native drag and drop of a model row within its provider, as the right
   * panel's tabs do: desktop only (iOS never starts it from a touch), with the
   * browser's own edge scrolling.
   */
  const modelDragProps = (providerName: string, index: number, modelId: string): ButtonHTMLAttributes<HTMLButtonElement> => {
    const target = (event: DragEvent<HTMLButtonElement>) => {
      const dragged = draggedModelRef.current;
      if (dragged?.providerName !== providerName) return null;
      const rect = event.currentTarget.getBoundingClientRect();
      const after = event.clientY >= rect.top + rect.height / 2;
      return { from: dragged.index, to: modelDropIndex(dragged.index, index, after), after };
    };
    const endDrag = () => {
      draggedModelRef.current = null;
      setModelDrop(null);
    };
    return {
      draggable: !saving && !loadError,
      onDragStart: (event) => {
        draggedModelRef.current = { providerName, index };
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", modelId);
      },
      onDragOver: (event) => {
        const drop = target(event);
        if (!drop) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        // No line where the drop would leave the order as it is.
        const next = drop.to === drop.from ? null : { providerName, index, after: drop.after };
        setModelDrop((prev) => prev?.providerName === next?.providerName && prev?.index === next?.index && prev?.after === next?.after ? prev : next);
      },
      onDragLeave: (event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setModelDrop((prev) => prev?.providerName === providerName && prev.index === index ? null : prev);
      },
      onDrop: (event) => {
        const drop = target(event);
        if (!drop) return;
        event.preventDefault();
        moveModel(providerName, drop.from, drop.to);
        endDrag();
      },
      onDragEnd: endDrag,
    };
  };

  const sortModels = useCallback((providerName: string) => {
    if (saving || loadError) return;
    applyModelOrder(sortModelEntries(config, savedModelIdsRef.current, providerName));
  }, [applyModelOrder, config, loadError, saving]);

  /** Delete several models of one provider from the draft; Save writes it. */
  const deleteModels = useCallback((providerName: string, indices: number[]) => {
    const drop = new Set(indices);
    setConfig((prev) => {
      const provider = prev.providers?.[providerName] ?? {};
      const models = (provider.models ?? []).filter((_, index) => !drop.has(index));
      return { ...prev, providers: { ...(prev.providers ?? {}), [providerName]: { ...provider, models: models.length ? models : undefined } } };
    });
    setSavedOk(false);
    setSaveError(null);
    setSelection((current) => (current?.type === "model" && current.providerName === providerName && drop.has(current.index)
      ? { type: "provider", name: providerName }
      : current));
  }, []);

  const removeModel = useCallback((providerName: string, index: number) => {
    savedModelIdsRef.current.get(providerName)?.splice(index, 1);
    setConfig((prev) => {
      const provider = prev.providers?.[providerName] ?? {};
      const models = [...(provider.models ?? [])];
      models.splice(index, 1);
      return { ...prev, providers: { ...(prev.providers ?? {}), [providerName]: { ...provider, models: models.length ? models : undefined } } };
    });
    setSelection({ type: "provider", name: providerName });
    closeDetail();
  }, [closeDetail]);

  const handleSave = useCallback(async () => {
    if (loadError) return;
    setSaving(true);
    setSaveError(null);
    setSavedOk(false);
    // A provider name typed but not yet applied is still a visible edit:
    // move the provider before writing, like every other field.
    let draft = config;
    if (providerNameDraft) {
      const pendingName = providerNameDraft.name.trim();
      if (!pendingName) {
        setSaveError(t("models.providerNameRequired"));
        setSaving(false);
        return;
      }
      if (config.providers?.[providerNameDraft.provider]) {
        const renamed = applyProviderRename(config, providerNameDraft.provider, pendingName);
        if (!renamed) {
          setSaveError(t("models.providerNameTaken", { name: pendingName }));
          setSaving(false);
          return;
        }
        draft = renamed;
      }
    }
    try {
      draft = normalizeContextWindowOverrides(draft);
      checkProviderEntries(draft);
      checkImageMaxBytes(draft);
      checkSamplingParams(draft);
      const res = await fetch("/api/models-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      const d = await res.json() as { success?: boolean; error?: string };
      if (!res.ok || d.error) setSaveError(d.error ?? `HTTP ${res.status}`);
      else {
        setConfig(draft);
        savedConfigRef.current = JSON.stringify(draft);
        setSavedOk(true);
        setTimeout(() => setSavedOk(false), 2000);
        // models.json just changed under the switches: providers may have been
        // renamed, models added, deleted or renamed. Re-verify the stored
        // patterns against the new catalog and re-read.
        const renames = [...renamesRef.current].map(([from, to]) => ({ from, to }));
        const modelRenames = collectModelRenames(draft, savedModelIdsRef.current, renamesRef.current);
        savedProvidersRef.current = new Set(Object.keys(draft.providers ?? {}));
        savedModelIdsRef.current = savedModelIds(draft);
        renamesRef.current.clear();
        enabledModels.resync(renames, modelRenames);
      }
    } catch (e) {
      if (e instanceof ProviderEntryError) {
        setSaveError(t(PROVIDER_ENTRY_MESSAGES[e.problem], { provider: e.provider }));
        // pi would not load the entry: show it, to be filled in or deleted.
        setSelection({ type: "provider", name: e.provider });
      } else if (e instanceof ContextWindowError) setSaveError(t("models.contextInvalid", { model: e.model }));
      else if (e instanceof SamplingParamsError) {
        setSaveError(t(e.field === "samplingParams" ? "models.samplingParamsInvalid" : "models.samplingByLevelInvalid", { model: e.model }));
      } else setSaveError(e instanceof ImageMaxBytesError ? t("models.imageMaxBytesInvalid", { model: e.model }) : String(e));
    } finally {
      setSaving(false);
    }
  }, [applyProviderRename, config, enabledModels, loadError, providerNameDraft, t]);

  const providers = Object.entries(config.providers ?? {}).filter(([id, entry]) => {
    if (!isOverridesOnly(entry)) return true;
    const managed = oauthProviders.some((provider) => provider.id === id) || apiKeyProviders.some((provider) => provider.id === id);
    return authListed && !managed;
  });
  // `12/40` next to a provider makes a narrowed selector visible at a glance.
  const scopeBadge = (providerId: string) => {
    const label = providerBadgeLabel(enabledModels.view, providerId);
    return label ? <span className="models-sidebar-badge">{label}</span> : null;
  };
  const activeOAuth = oauthProviders.filter((p) => p.loggedIn);
  const activeApiKey = apiKeyProviders.filter((p) => p.configured || p.unresolved);

  const overviewView = buildModelOverview({
    oauthProviders,
    apiKeyProviders,
    providerNames,
    providers: config.providers ?? {},
    enabledView: enabledModels.view,
    defaultModel,
    preference: addFlow.regionPreference,
    locale,
  });
  const providersLoading = loading || !authListed;
  const isEmptyOverview = !providersLoading && overviewView.services.length === 0;
  const addVisible = screen === "add"
    || (screen === "overview" && (addFlow.step !== "choose" || isEmptyOverview));
  const embeddedAddRoot = screen === "overview"
    && isEmptyOverview
    && addFlow.step === "choose"
    && !addFlow.showAll
    && !addFlow.revealedMore;
  const wasAddVisibleRef = useRef(false);

  // An onboarding entry lands on the add view. Once the provider lists answer,
  // keep Recommended when it has available cards, otherwise fall back to Local.
  useEffect(() => {
    if (!initialAddViewRef.current || !authListed || loading) return;
    initialAddViewRef.current = false;
    const catalog = buildProviderCatalogView(
      { oauthProviders, apiKeyProviders, providerNames },
      {
        preference: addFlow.regionPreference,
        locale,
        connectedIds: overviewView.services.map((service) => service.id),
      },
    );
    const segment = defaultAddSegmentForView(catalog.recommended.length > 0);
    if (segment === "local") {
      setAddFlow((current) => current.step === "choose"
        && current.segment === "recommended"
        && !current.showAll
        && !current.revealedMore
        ? reduceAddFlow(current, { type: "segment", segment })
        : current);
    }
  }, [
    authListed,
    loading,
    oauthProviders,
    apiKeyProviders,
    providerNames,
    addFlow.regionPreference,
    locale,
    overviewView.services,
  ]);

  const changeRegionPreference = useCallback((preference: ProviderRegionPreference) => {
    setAddFlow((current) => reduceAddFlow(current, { type: "region", preference }));
    saveProviderRegionPreference(preference);
  }, []);

  const performSetup = useCallback(async (
    providerId: string,
    providerName: string,
    authType?: AddFlowAuthType,
  ) => {
    const requestId = ++addRequestIdRef.current;
    setAddFlow((current) => reduceAddFlow(current, {
      type: "begin-connect",
      providerId,
      providerName,
      authType,
    }));
    try {
      const summary = await runModelSetup({ providerId, providerName, cwd });
      if (requestId !== addRequestIdRef.current) return;
      await Promise.all([refreshAuthProviders(), refreshDefaultModel(), refreshStoredConfig()]);
      enabledModels.refresh();
      if (requestId !== addRequestIdRef.current) return;
      setAddFlow((current) => reduceAddFlow(current, { type: "connected", summary }));
    } catch (error) {
      if (requestId !== addRequestIdRef.current) return;
      setAddFlow((current) => reduceAddFlow(current, {
        type: "failed",
        message: error instanceof Error ? error.message : String(error),
      }));
    }
  }, [cwd, refreshAuthProviders, refreshDefaultModel, refreshStoredConfig, enabledModels.refresh]);

  const handleSelectAuth = useCallback((
    providerId: string,
    providerName: string,
    authType: "oauth" | "apikey",
  ) => {
    setAddFlow((current) => reduceAddFlow(current, {
      type: "select-auth",
      providerId,
      providerName,
      authType,
    }));
  }, []);

  const handleRetrySetup = useCallback(() => {
    const providerId = addFlow.summary?.providerId ?? addFlow.selection?.providerId;
    const providerName = addFlow.summary?.providerName ?? addFlow.selection?.providerName;
    if (!providerId) return;
    void performSetup(providerId, providerName ?? providerId, addFlow.selection?.authType);
  }, [addFlow.selection, addFlow.summary, performSetup]);

  const handleAddBack = useCallback(() => {
    const result = backAddFlow(addFlow);
    // Any pending setup result belongs to the step the user just left.
    addRequestIdRef.current += 1;
    if (result.exitTo) {
      const target = result.exitTo === "overview" ? "overview" : addReturnScreenRef.current;
      // An empty overview is the add entry itself: leaving the add view closes
      // Settings rather than landing on a root with no other content.
      if (target === "overview" && isEmptyOverview) {
        onClose();
        return;
      }
      pendingFocusRef.current = target === "advanced" ? "advanced-add" : "overview-add";
      setAddFlow(result.state);
      setScreen(target);
    } else {
      setAddFlow(result.state);
    }
  }, [addFlow, isEmptyOverview, onClose]);

  const openAddFrom = useCallback((returnTo: "overview" | "advanced") => {
    addReturnScreenRef.current = returnTo;
    setAddFlow((current) => openAddFlow(current));
    setScreen("add");
  }, []);

  const openServiceDetail = useCallback((providerId: string) => {
    addRequestIdRef.current += 1;
    setAddFlow((current) => leaveAddFlow(current));
    const service = overviewView.services.find((entry) => entry.id === providerId);
    let next: Selection | null = null;
    if (service?.kind === "oauth") next = { type: "oauth", providerId };
    else if (service?.kind === "apiKey") next = { type: "apikey", providerId };
    else if (service?.kind === "custom" && config.providers?.[providerId]) next = { type: "provider", name: providerId };
    else if (oauthProviders.some((provider) => provider.id === providerId && provider.loggedIn)) next = { type: "oauth", providerId };
    else if (apiKeyProviders.some((provider) => provider.id === providerId && (provider.configured || provider.unresolved))) {
      next = { type: "apikey", providerId };
    } else if (config.providers?.[providerId]) next = { type: "provider", name: providerId };
    else if (oauthProviders.some((provider) => provider.id === providerId)) next = { type: "oauth", providerId };
    else if (apiKeyProviders.some((provider) => provider.id === providerId)) next = { type: "apikey", providerId };
    if (next) setSelection(next);
    setScreen("detail");
  }, [overviewView.services, config.providers, oauthProviders, apiKeyProviders]);

  const openAdvanced = useCallback(() => {
    addRequestIdRef.current += 1;
    setAddFlow((current) => leaveAddFlow(current));
    setScreen("advanced");
  }, []);

  const openAdvancedForProvider = useCallback((providerId: string) => {
    addRequestIdRef.current += 1;
    setAddFlow((current) => leaveAddFlow(current));
    setSelection({ type: "provider", name: providerId });
    setScreen("advanced");
  }, []);

  const handleAddModelsManually = useCallback((providerId: string) => {
    const service = overviewView.services.find((entry) => entry.id === providerId);
    if (service?.kind === "custom" || config.providers?.[providerId]) {
      openAdvancedForProvider(providerId);
    } else {
      openServiceDetail(providerId);
    }
  }, [overviewView.services, config.providers, openAdvancedForProvider, openServiceDetail]);

  useEffect(() => {
    if (wasAddVisibleRef.current && !addVisible) {
      const target = pendingFocusRef.current === "advanced-add"
        ? advancedAddButtonRef.current
        : pendingFocusRef.current === "overview-add"
          ? overviewAddButtonRef.current
          : null;
      pendingFocusRef.current = null;
      if (target && target.isConnected) target.focus();
    }
    wasAddVisibleRef.current = addVisible;
  }, [addVisible, screen]);

  useEffect(() => {
    // On an empty overview the add view is the root itself: let Escape reach
    // Settings' own dialog handler instead of capturing it for a no-op back.
    if (addVisible && !embeddedAddRoot) {
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        if (event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        handleAddBack();
      };
      document.addEventListener("keydown", onKeyDown, true);
      return () => document.removeEventListener("keydown", onKeyDown, true);
    }
    if (screen === "detail" || screen === "advanced") {
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        if (event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        setScreen("overview");
      };
      document.addEventListener("keydown", onKeyDown, true);
      return () => document.removeEventListener("keydown", onKeyDown, true);
    }
  }, [addVisible, embeddedAddRoot, handleAddBack, screen]);

  // Android's Back follows the same steps as Escape: back through the add
  // flow, then a detail or editor back to the overview.
  useBackToClose(addVisible && !embeddedAddRoot, handleAddBack);
  useBackToClose(!addVisible && (screen === "detail" || screen === "advanced"), () => setScreen("overview"));

  // Resolve current detail
  const detailContent = (() => {
    if (!selection) return null;
    if (selection.type === "oauth") {
      const p = oauthProviders.find((p) => p.id === selection.providerId);
      if (!p) return null;
      return <OAuthDetail key={p.id} provider={p} onRefresh={reloadAfterAuthChange} onConnected={() => syncProviderCatalog(p.id)} enabledModels={enabledModels} contextSettings={contextSettings(p.id)} />;
    }
    if (selection.type === "apikey") {
      const p = apiKeyProviders.find((p) => p.id === selection.providerId);
      if (!p) return null;
      return <ApiKeyDetail key={p.id} provider={p} onRefresh={reloadAfterAuthChange} onConnected={() => syncProviderCatalog(p.id)} enabledModels={enabledModels} contextSettings={contextSettings(p.id)} />;
    }
    if (selection.type === "provider") {
      const provider = config.providers?.[selection.name];
      // Only an entry the list shows as custom: an overrides-only one waits for the provider lists.
      if (!provider || !providers.some(([id]) => id === selection.name)) return null;
      return (
        <ProviderDetail
          key={selection.name}
          name={selection.name}
          editingName={providerNameDraft?.provider === selection.name ? providerNameDraft.name : selection.name}
          provider={provider}
          onChange={(p) => updateProvider(selection.name, p)}
          onEditingNameChange={(n) => setProviderNameDraft(n === selection.name ? null : { provider: selection.name, name: n })}
          onDelete={() => deleteProvider(selection.name)}
          onAddModels={(models) => addDiscoveredModels(selection.name, models)}
          enabledModels={enabledModels}
        />
      );
    }
    const provider = config.providers?.[selection.providerName];
    const model = provider?.models?.[selection.index];
    if (!model) return null;
    return (
      <ModelDetail
        key={`${selection.providerName}-${selection.index}`}
        providerName={selection.providerName}
        provider={provider}
        model={model}
        onChange={(m) => updateModel(selection.providerName, selection.index, m)}
        onDelete={() => removeModel(selection.providerName, selection.index)}
      />
    );
  })();

  const detailTitle = (() => {
    if (!selection) return "";
    if (selection.type === "oauth") {
      return oauthProviders.find((provider) => provider.id === selection.providerId)?.name ?? selection.providerId;
    }
    if (selection.type === "apikey") {
      return apiKeyProviders.find((provider) => provider.id === selection.providerId)?.displayName ?? selection.providerId;
    }
    if (selection.type === "provider") {
      return providerSidebarLabel(selection.name, config.providers?.[selection.name] ?? {}, providerNames[selection.name]);
    }
    const model = config.providers?.[selection.providerName]?.models?.[selection.index];
    return model ? modelSidebarLabel(model) : selection.providerName;
  })();

  // Both the advanced editor and a provider/model detail opened from the
  // overview edit the same models.json draft, so both need the Save/Discard
  // bar whenever that draft is dirty.
  const footer = footerVisible && (
    <ConfigFooter status={(loadError || saveError) ? (
      <span style={{ color: "var(--danger)" }}>
        {loadError ? t("models.configUnreadable", { error: loadError }) : saveError}
      </span>
    ) : saving ? t("i18n.saving")
      : dirty ? <>{t("models.unsavedChanges")} {t("models.applyHelp")}</>
        : savedOk ? t("i18n.saved")
          : null}>
      {(dirty || saving || saveError !== null) ? (
        <>
          <ConfigButton onClick={discardChanges} disabled={saving || loadError !== null}>
            {t("models.discardChanges")}
          </ConfigButton>
          <ConfigButton
            variant="primary"
            onClick={handleSave}
            disabled={saving || loadError !== null}
          >
            <span>{saving ? t("i18n.saving") : t("models.saveChanges")}</span>
          </ConfigButton>
        </>
      ) : (
        !embedded && <ConfigButton onClick={onClose}>{t("i18n.close")}</ConfigButton>
      )}
    </ConfigFooter>
  );

  return (
    <ConfigPanelShell embedded={embedded} title={t("common.models")} subtitle="~/.pi/agent/models.json" closeLabel={t("i18n.close")} onClose={onClose}>
      {screen === "advanced" ? (
        <>
          <div className="models-topbar">
            <button type="button" className="models-topbar-back" onClick={() => setScreen("overview")}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m15 18-6-6 6-6" />
              </svg>
              <span>{t("models.overview.backToOverview")}</span>
            </button>
            <h2 className="models-topbar-title">{t("models.overview.advancedEdit")}</h2>
          </div>
          <ConfigSplitView>

          {/* Left: tree */}
          <ConfigSidebar>
            <ConfigSidebarList>
              {/* Active OAuth subscriptions */}
              {activeOAuth.map((p) => {
                const isSelected = selection?.type === "oauth" && selection.providerId === p.id;
                return (
                  <ConfigSidebarItem
                    key={p.id}
                    active={isSelected}
                    onClick={() => setSelection({ type: "oauth", providerId: p.id })}
                  >
                    <ProviderIcon id={p.id} size={16} />
                    <ConfigSidebarText className="is-grow">{p.name}</ConfigSidebarText>
                    {scopeBadge(p.id)}
                  </ConfigSidebarItem>
                );
              })}

              {/* Active API key providers */}
              {activeApiKey.map((p) => {
                const isSelected = selection?.type === "apikey" && selection.providerId === p.id;
                return (
                  <ConfigSidebarItem
                    key={p.id}
                    active={isSelected}
                    onClick={() => setSelection({ type: "apikey", providerId: p.id })}
                  >
                    <ProviderIcon id={p.id} size={16} />
                    <ConfigSidebarText className="is-grow">{p.displayName}</ConfigSidebarText>
                    {p.unresolved && (
                      <span
                        title={t("models.storedKeyUnresolved")}
                        style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--danger)", flexShrink: 0 }}
                      />
                    )}
                    {scopeBadge(p.id)}
                  </ConfigSidebarItem>
                );
              })}

              {/* Divider before custom providers, only when there are active managed providers */}
              {(activeOAuth.length > 0 || activeApiKey.length > 0) && providers.length > 0 && (
                <div style={{ margin: "4px 8px", borderTop: "1px solid var(--border)" }} />
              )}

              {/* Custom providers */}
              {loading ? (
                 <div style={{ padding: "10px 8px", fontSize: 12, color: "var(--text-muted)" }}>{t("i18n.loading")}</div>
              ) : providers.map(([pName, pData]) => {
                const isProviderSelected = selection?.type === "provider" && selection.name === pName;
                const models = pData.models ?? [];
                return (
                  <div key={pName} style={{ marginBottom: 2 }}>
                    {/* Provider row */}
                    <ConfigSidebarItem
                      onClick={() => setSelection({ type: "provider", name: pName })}
                      active={isProviderSelected}
                    >
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--text-dim)", flexShrink: 0 }}>
                        <rect x="4" y="4" width="16" height="16" rx="2" /><rect x="9" y="9" width="6" height="6" />
                        <line x1="9" y1="1" x2="9" y2="4" /><line x1="15" y1="1" x2="15" y2="4" />
                        <line x1="9" y1="20" x2="9" y2="23" /><line x1="15" y1="20" x2="15" y2="23" />
                        <line x1="20" y1="9" x2="23" y2="9" /><line x1="20" y1="14" x2="23" y2="14" />
                        <line x1="1" y1="9" x2="4" y2="9" /><line x1="1" y1="14" x2="4" y2="14" />
                      </svg>
                      <ConfigSidebarText className="is-grow">
                        {providerSidebarLabel(
                          pName,
                          pData,
                          providerNames[pName]
                            ?? enabledModels.view?.providers.find((provider) => provider.id === pName)?.name,
                        )}
                      </ConfigSidebarText>
                      {scopeBadge(pName)}
                    </ConfigSidebarItem>

                    {/* Model rows */}
                    {models.map((m, i) => {
                      const isModelSelected = selection?.type === "model" && selection.providerName === pName && selection.index === i;
                      let modelKey = modelKeysRef.current.get(m);
                      if (!modelKey) {
                        modelKey = `model-${++modelKeySequenceRef.current}`;
                        modelKeysRef.current.set(m, modelKey);
                      }
                      const drop = modelDrop?.providerName === pName && modelDrop.index === i ? modelDrop : null;
                      return (
                        <ConfigSidebarItem
                          key={modelKey}
                          active={bulkProvider === pName ? bulkIndices.includes(i) : isModelSelected}
                          className="models-sidebar-indented-item"
                          style={drop ? { boxShadow: `inset 0 ${drop.after ? "-2px" : "2px"} 0 var(--accent)` } : undefined}
                          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                          onClick={(event) => {
                            if (bulkProvider !== pName) {
                              setSelection({ type: "model", providerName: pName, index: i });
                              return;
                            }
                            // Click, Shift-click a range, Ctrl/Cmd-click one.
                            const shift = event.shiftKey;
                            const toggleOne = event.ctrlKey || event.metaKey;
                            setBulkIndices((current) => {
                              if (shift && bulkAnchorRef.current !== null) {
                                const from = Math.min(bulkAnchorRef.current, i);
                                const to = Math.max(bulkAnchorRef.current, i);
                                const range = Array.from({ length: to - from + 1 }, (_, step) => from + step);
                                return Array.from(new Set([...current, ...range]));
                              }
                              bulkAnchorRef.current = i;
                              if (toggleOne) {
                                return current.includes(i) ? current.filter((entry) => entry !== i) : [...current, i];
                              }
                              return current.includes(i) ? current.filter((entry) => entry !== i) : [...current, i];
                            });
                          }}
                          onKeyDown={(event) => {
                            if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                            const direction = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : null;
                            if (direction === null) return;
                            event.preventDefault();
                            moveModel(pName, i, i + direction);
                          }}
                          {...modelDragProps(pName, i, m.id)}
                        >
                          <ConfigSidebarText className="is-grow" style={{ color: m.id ? "var(--text-muted)" : "var(--text-dim)" }}>
                            {modelSidebarLabel(m) || t("i18n.newModel")}
                          </ConfigSidebarText>
                          {m.reasoning && (
                            <span style={{ fontSize: 9, padding: "1px 4px", background: "rgba(99,102,241,0.12)", color: "rgba(99,102,241,0.8)", borderRadius: 3, flexShrink: 0 }}>T</span>
                          )}
                        </ConfigSidebarItem>
                      );
                    })}

                    {bulkProvider === pName ? (
                      <div className="models-sidebar-model-footer">
                        <ConfigSidebarItem
                          className="models-sidebar-indented-item models-sidebar-add-item"
                          onClick={() => setBulkIndices(models.map((_, index) => index))}
                        >
                          <ConfigSidebarText>{t("models.bulkSelectAll")}</ConfigSidebarText>
                        </ConfigSidebarItem>
                        <button
                          type="button"
                          className="models-sidebar-sort-button"
                          disabled={bulkIndices.length === 0}
                          onClick={() => setBulkIndices([])}
                        >
                          {t("models.bulkClear")}
                        </button>
                      </div>
                    ) : (
                      <div className="models-sidebar-model-footer">
                        <ConfigSidebarItem
                          className="models-sidebar-indented-item models-sidebar-add-item"
                          onClick={(e) => { e.stopPropagation(); addModel(pName); }}
                        >
                          <ConfigSidebarText>+ {t("i18n.model")}</ConfigSidebarText>
                        </ConfigSidebarItem>
                        <button
                          type="button"
                          className="models-sidebar-sort-button"
                          aria-label={t("models.sortByName")}
                          title={t("models.sortByName")}
                          disabled={saving || loadError !== null || models.length < 2}
                          onClick={() => sortModels(pName)}
                        >
                          A–Z
                        </button>
                      </div>
                    )}
                    {/* Select, Delete (n), Done — the delete changes the draft only. */}
                    <div className="models-sidebar-model-footer">
                      {bulkProvider === pName ? (
                        <>
                          <button
                            type="button"
                            className="models-sidebar-sort-button"
                            disabled={bulkIndices.length === 0}
                            onClick={() => {
                              deleteModels(pName, bulkIndices);
                              stopBulk();
                            }}
                          >
                            {t("models.bulkDelete", { count: bulkIndices.length })}
                          </button>
                          <button type="button" className="models-sidebar-sort-button" onClick={stopBulk}>
                            {t("models.bulkDone")}
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="models-sidebar-sort-button"
                          disabled={models.length === 0}
                          onClick={() => {
                            setBulkProvider(pName);
                            setBulkIndices([]);
                            bulkAnchorRef.current = null;
                          }}
                        >
                          {t("models.bulkSelect")}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </ConfigSidebarList>

            {/* Adding a service now happens in the shared in-panel add view. */}
            <ConfigListAction ref={advancedAddButtonRef} onClick={(event) => { event.preventDefault(); openAddFrom("advanced"); }}>{t("models.overview.addService")}</ConfigListAction>
          </ConfigSidebar>

          {/* Right: detail */}
          <ConfigDetail>
            <ConfigDetailStack className="is-fill">
              {loading ? null : detailContent ?? (
                <ConfigEmptyState>{t("i18n.selectProviderModel")}</ConfigEmptyState>
              )}
            </ConfigDetailStack>
          </ConfigDetail>
        </ConfigSplitView>

        {/* Only models.json drafts need this bar; built-in provider details
            save their credentials and model switches on their own. */}
        {footer}
        </>
      ) : screen === "detail" ? (
        <>
          <div className="models-topbar">
            <button type="button" className="models-topbar-back" onClick={() => setScreen("overview")}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m15 18-6-6 6-6" />
              </svg>
              <span>{t("models.overview.backToOverview")}</span>
            </button>
            <h2 className="models-topbar-title">{detailTitle}</h2>
          </div>
          <ConfigDetail>
            <ConfigDetailStack className="is-fill">
              {loading ? null : detailContent ?? (
                <ConfigEmptyState>{t("i18n.selectProviderModel")}</ConfigEmptyState>
              )}
            </ConfigDetailStack>
          </ConfigDetail>
          {footer}
        </>
      ) : addVisible ? (
        <AddModelService
          state={addFlow}
          oauthProviders={oauthProviders}
          apiKeyProviders={apiKeyProviders}
          providerNames={providerNames}
          connectedIds={overviewView.services.map((service) => service.id)}
          existingProviders={Object.entries(config.providers ?? {}).map(([id, provider]) => ({
            id,
            name: provider.name,
            baseUrl: provider.baseUrl,
            api: provider.api,
          }))}
          locale={locale}
          embeddedEmpty={screen === "overview" && isEmptyOverview && addFlow.step === "choose"}
          loading={providersLoading}
          onBack={handleAddBack}
          onSegment={(segment) => setAddFlow((current) => reduceAddFlow(current, { type: "segment", segment }))}
          onQueryChange={(query) => setAddFlow((current) => reduceAddFlow(current, { type: "query", query }))}
          onRegionPreferenceChange={changeRegionPreference}
          onOpenAll={() => setAddFlow((current) => reduceAddFlow(current, { type: "open-all" }))}
          onSelectAuth={handleSelectAuth}
          onConnected={(providerId, providerName, authType) => void performSetup(providerId, providerName, authType)}
          onManageProvider={openServiceDetail}
          onOpenAdvanced={openAdvanced}
          onStartUsing={onClose}
          onViewProvider={openServiceDetail}
          onAddModelsManually={handleAddModelsManually}
          onRetrySetup={handleRetrySetup}
          onScrollTop={(scrollTop) => setAddFlow((current) => reduceAddFlow(current, { type: "scroll", scrollTop }))}
        />
      ) : (
        <ModelsOverview
          overview={overviewView}
          loading={providersLoading}
          loadError={loadError}
          enabledModels={enabledModels}
          regionPreference={addFlow.regionPreference}
          onRegionPreferenceChange={changeRegionPreference}
          onAddService={() => openAddFrom("overview")}
          onOpenAdvanced={openAdvanced}
          onManageProvider={openServiceDetail}
          addButtonRef={overviewAddButtonRef}
        />
      )}
    </ConfigPanelShell>
  );
}
