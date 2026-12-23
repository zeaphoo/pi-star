"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { MessageKey } from "@/lib/i18n/types";
import {
  CUSTOM_API_OPTIONS,
  buildCustomConnectRequest,
  createManualModelDraft,
  findReusableCustomProvider,
  isBlankManualModelDraft,
  sanitizeEndpointErrorMessage,
  validateCustomEndpoint,
  type CustomEndpointInput,
  type CustomField,
  type CustomFieldError,
  type ManualModelDraft,
} from "@/lib/custom-endpoint";
import {
  EndpointRequestError,
  connectEndpointProvider,
  discoverEndpointModels,
  isEndpointAbort,
} from "@/lib/model-connect-api";
import type { DiscoveredModel } from "@/lib/model-discovery";
import {
  analyzeBaseUrl,
  defaultProviderNameFromUrl,
  uniqueProviderName,
  type ExistingProviderInfo,
} from "@/lib/provider-endpoint";
import { SecretTextInput } from "./ModelFormFields";
import { ConfigButton } from "./SettingsUi";

export interface CustomEndpointConnectionResult {
  providerId: string;
  providerName: string;
}

export interface CustomEndpointPanelProps {
  query: string;
  existingProviders?: readonly ExistingProviderInfo[];
  onConnected: (result: CustomEndpointConnectionResult) => void;
  onOpenAdvanced: () => void;
}

const FIELD_ERROR_KEYS: Record<CustomFieldError, MessageKey> = {
  baseUrlRequired: "models.setup.custom.baseUrlRequired",
  baseUrlInvalid: "models.setup.custom.baseUrlInvalid",
  apiRequired: "models.setup.custom.apiRequired",
  apiInvalid: "models.setup.custom.apiInvalid",
  nameConflict: "models.setup.custom.nameConflict",
  contextWindowInvalid: "models.setup.custom.contextOverrideInvalid",
  samplingParamsInvalid: "models.setup.custom.samplingParamsInvalid",
  modelIdRequired: "models.setup.custom.modelIdRequired",
  modelRequired: "models.setup.custom.modelRequired",
  modelDuplicate: "models.setup.custom.modelDuplicate",
  modelNumberInvalid: "models.setup.custom.modelNumberInvalid",
};

interface HeaderDraft {
  id: number;
  name: string;
  value: string;
}

function headersToRecord(rows: readonly HeaderDraft[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const row of rows) {
    const name = row.name.trim();
    if (!name) continue;
    result[name] = row.value;
  }
  return result;
}

type BusyStage = "discovering" | "connecting" | null;
type ErrorStage = "discovery" | "connect" | null;

function FieldError({ code, id }: { code?: CustomFieldError; id?: string }) {
  const { t } = useI18n();
  if (!code) return null;
  return (
    <p id={id} className="models-form-error" role="alert">
      {t(FIELD_ERROR_KEYS[code], { id: "?" })}
    </p>
  );
}

export function CustomEndpointPanel({
  existingProviders = [],
  onConnected,
  onOpenAdvanced,
}: CustomEndpointPanelProps) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [api, setApi] = useState<string>("openai-completions");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [envCommandOpen, setEnvCommandOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [headerRows, setHeaderRows] = useState<HeaderDraft[]>([]);
  const nextHeaderIdRef = useRef(1);
  const [deepseekCompat, setDeepseekCompat] = useState(false);
  const [sendSessionAffinityHeaders, setSendSessionAffinityHeaders] = useState(false);
  const [contextOverride, setContextOverride] = useState("");
  const [samplingText, setSamplingText] = useState("");
  const [manualModels, setManualModels] = useState<ManualModelDraft[]>([]);
  const [manualMode, setManualMode] = useState(false);
  const [busy, setBusy] = useState<BusyStage>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorStage, setErrorStage] = useState<ErrorStage>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<CustomField, CustomFieldError>>>({});

  const aliveRef = useRef(true);
  const busyRef = useRef(false);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      controllerRef.current?.abort();
    };
  }, []);

  const urlAnalysis = useMemo(() => analyzeBaseUrl(baseUrl), [baseUrl]);
  const defaultName = useMemo(() => (
    urlAnalysis.ok
      ? uniqueProviderName(defaultProviderNameFromUrl(urlAnalysis.info.normalized), existingProviders)
      : ""
  ), [urlAnalysis, existingProviders]);
  const reusable = useMemo(() => (
    urlAnalysis.ok
      ? findReusableCustomProvider(existingProviders, urlAnalysis.info.normalized, api)
      : undefined
  ), [urlAnalysis, existingProviders, api]);

  const clearFieldError = (field: CustomField) => {
    setFieldErrors((current) => {
      if (!current[field]) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });
  };

  const currentInput = (): CustomEndpointInput => ({
    name,
    api,
    baseUrl,
    apiKey,
    headers: headersToRecord(headerRows),
    deepseekCompat,
    sendSessionAffinityHeaders,
    contextWindowOverride: contextOverride,
    samplingParamsText: samplingText,
    manualModels,
  });

  const handleSubmit = async (forceDiscovery: boolean) => {
    if (busyRef.current) return;
    const input = currentInput();
    const validation = validateCustomEndpoint(input, existingProviders);
    const nextErrors: Partial<Record<CustomField, CustomFieldError>> = { ...validation.fieldErrors };
    if (manualMode && !forceDiscovery && validation.manualModels.length === 0) {
      nextErrors.models = nextErrors.models ?? "modelRequired";
    }
    setFieldErrors(nextErrors);
    if (nextErrors.contextWindow || nextErrors.samplingParams) setAdvancedOpen(true);
    if (Object.keys(nextErrors).length > 0) {
      setErrorMessage(null);
      setErrorStage(null);
      return;
    }
    if (!validation.baseUrl) return;

    busyRef.current = true;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setErrorMessage(null);
    setErrorStage(null);
    let stage: Exclude<ErrorStage, null> = "connect";
    try {
      let models: DiscoveredModel[] = [];
      if (!(manualMode && !forceDiscovery)) {
        stage = "discovery";
        setBusy("discovering");
        try {
          models = await discoverEndpointModels({
            providerName: input.name.trim() || validation.defaultName || "provider",
            baseUrl: validation.baseUrl.normalized,
            api: input.api.trim(),
            apiKey: input.apiKey,
            signal: controller.signal,
            timeoutMs: 12_000,
          });
        } catch (error) {
          if (!aliveRef.current || controller.signal.aborted || isEndpointAbort(error)) return;
          if (error instanceof EndpointRequestError && error.kind === "no-models") {
            if (aliveRef.current) {
              setManualMode(true);
              setFieldErrors({});
            }
            return;
          }
          throw error;
        }
        if (!aliveRef.current || controller.signal.aborted) return;
      }

      stage = "connect";
      setBusy("connecting");
      const built = buildCustomConnectRequest({
        input,
        existingProviders,
        discoveredModels: manualMode && !forceDiscovery ? [] : models,
      });
      if (!built.ok) {
        setFieldErrors(built.validation.fieldErrors);
        if (built.validation.fieldErrors.contextWindow || built.validation.fieldErrors.samplingParams) {
          setAdvancedOpen(true);
        }
        return;
      }
      const result = await connectEndpointProvider(built.request, {
        signal: controller.signal,
        timeoutMs: 20_000,
        apiKey: input.apiKey,
      });
      if (!aliveRef.current || controller.signal.aborted) return;
      const providerName = typeof result.provider?.name === "string" && result.provider.name.trim()
        ? result.provider.name.trim()
        : built.request.name ?? result.providerId;
      busyRef.current = false;
      if (controllerRef.current === controller) controllerRef.current = null;
      if (aliveRef.current) setBusy(null);
      onConnected({ providerId: result.providerId, providerName });
    } catch (error) {
      if (!aliveRef.current || controller.signal.aborted || isEndpointAbort(error)) return;
      const raw = error instanceof Error ? error.message : String(error);
      if (aliveRef.current) {
        setErrorMessage(sanitizeEndpointErrorMessage(raw, input.apiKey));
        setErrorStage(stage);
      }
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
      if (!controller.signal.aborted) {
        busyRef.current = false;
        if (aliveRef.current) setBusy(null);
      }
    }
  };

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleSubmit(false);
  };

  const updateManualModel = (index: number, patch: Partial<ManualModelDraft>) => {
    setManualModels((current) => current.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)));
    clearFieldError("models");
  };

  const renderManualModelsEditor = () => (
    <section className="models-manual-models" aria-labelledby="models-custom-manual-title">
      <div className="models-manual-models-head">
        <div>
          <h3 id="models-custom-manual-title" className="models-section-title">
            {t("models.setup.custom.manualModels")}
          </h3>
          <p className="models-form-note">{t("models.setup.custom.manualModelsHint")}</p>
        </div>
        <ConfigButton
          size="small"
          onClick={() => {
            setManualModels((current) => [...current, createManualModelDraft()]);
            clearFieldError("models");
          }}
        >
          {t("models.setup.custom.addModel")}
        </ConfigButton>
      </div>
      {fieldErrors.models && <FieldError code={fieldErrors.models} />}
      {manualModels.every(isBlankManualModelDraft) && manualMode && (
        <p className="models-form-note">{t("models.setup.custom.manualContinueHint")}</p>
      )}
      <div className="models-manual-models-list">
        {manualModels.map((model, index) => (
          <article key={index} className="models-manual-model-card">
            <div className="models-manual-model-grid">
              <div className="models-form-field">
                <label className="models-form-label" htmlFor={`models-custom-model-${index}-id`}>
                  {t("models.setup.custom.modelIdLabel")}
                </label>
                <input
                  id={`models-custom-model-${index}-id`}
                  className="models-form-input"
                  value={model.id}
                  onChange={(event) => updateManualModel(index, { id: event.target.value })}
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
              <div className="models-form-field">
                <label className="models-form-label" htmlFor={`models-custom-model-${index}-name`}>
                  {t("models.setup.custom.modelNameLabel")}
                </label>
                <input
                  id={`models-custom-model-${index}-name`}
                  className="models-form-input"
                  value={model.name}
                  onChange={(event) => updateManualModel(index, { name: event.target.value })}
                  autoComplete="off"
                />
              </div>
              <div className="models-form-field">
                <label className="models-form-label" htmlFor={`models-custom-model-${index}-context`}>
                  {t("models.setup.custom.modelContextLabel")}
                </label>
                <input
                  id={`models-custom-model-${index}-context`}
                  className="models-form-input"
                  type="number"
                  min={1}
                  step={1}
                  value={model.contextWindow}
                  onChange={(event) => updateManualModel(index, { contextWindow: event.target.value })}
                />
              </div>
              <div className="models-form-field">
                <label className="models-form-label" htmlFor={`models-custom-model-${index}-max`}>
                  {t("models.setup.custom.modelMaxTokensLabel")}
                </label>
                <input
                  id={`models-custom-model-${index}-max`}
                  className="models-form-input"
                  type="number"
                  min={1}
                  step={1}
                  value={model.maxTokens}
                  onChange={(event) => updateManualModel(index, { maxTokens: event.target.value })}
                />
              </div>
            </div>
            <div className="models-manual-model-checks">
              <label className="models-form-checkbox-row">
                <input
                  type="checkbox"
                  checked={model.reasoning}
                  onChange={(event) => updateManualModel(index, { reasoning: event.target.checked })}
                />
                {t("models.reasoning")}
              </label>
              <label className="models-form-checkbox-row">
                <input
                  type="checkbox"
                  checked={model.image}
                  onChange={(event) => updateManualModel(index, { image: event.target.checked })}
                />
                {t("models.imageInput")}
              </label>
              <ConfigButton
                size="small"
                variant="ghost"
                aria-label={t("models.setup.custom.removeModel")}
                onClick={() => {
                  setManualModels((current) => current.filter((_, i) => i !== index));
                  clearFieldError("models");
                }}
              >
                {t("models.setup.custom.removeModel")}
              </ConfigButton>
            </div>
          </article>
        ))}
      </div>
    </section>
  );

  const namePlaceholder = defaultName
    ? t("models.setup.custom.namePlaceholder", { host: defaultName })
    : t("models.setup.custom.namePlaceholderEmpty");

  return (
    <section className="models-custom-panel" aria-label={t("models.setup.customPlaceholderTitle")} aria-busy={busy !== null || undefined}>
      <form className="models-custom-form" onSubmit={handleFormSubmit} noValidate>
        <div className="models-form-card">
          <div className="models-form-field">
            <label className="models-form-label" htmlFor="models-custom-name">
              {t("models.setup.custom.nameLabel")}
            </label>
            <input
              id="models-custom-name"
              className="models-form-input"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                clearFieldError("name");
              }}
              placeholder={namePlaceholder}
              aria-invalid={fieldErrors.name ? true : undefined}
              aria-describedby={fieldErrors.name ? "models-custom-name-error" : undefined}
              autoComplete="off"
            />
            {fieldErrors.name && <FieldError id="models-custom-name-error" code={fieldErrors.name} />}
          </div>

          <div className="models-form-field">
            <label className="models-form-label" htmlFor="models-custom-api">
              {t("models.setup.custom.apiLabel")}
            </label>
            <select
              id="models-custom-api"
              className="models-form-select"
              value={api}
              onChange={(event) => {
                setApi(event.target.value);
                clearFieldError("api");
                clearFieldError("name");
              }}
              aria-invalid={fieldErrors.api ? true : undefined}
              aria-describedby={fieldErrors.api ? "models-custom-api-error" : undefined}
            >
              {CUSTOM_API_OPTIONS.map((option) => (
                <option key={option} value={option}>{option}</option>
              ))}
            </select>
            {fieldErrors.api && <FieldError id="models-custom-api-error" code={fieldErrors.api} />}
          </div>

          <div className="models-form-field">
            <label className="models-form-label" htmlFor="models-custom-base-url">
              {t("models.setup.custom.baseUrlLabel")}
            </label>
            <input
              id="models-custom-base-url"
              className="models-form-input"
              type="url"
              inputMode="url"
              value={baseUrl}
              onChange={(event) => {
                setBaseUrl(event.target.value);
                clearFieldError("baseUrl");
                clearFieldError("name");
              }}
              placeholder={t("models.setup.custom.baseUrlPlaceholder")}
              aria-invalid={fieldErrors.baseUrl ? true : undefined}
              aria-describedby={fieldErrors.baseUrl ? "models-custom-base-url-error" : undefined}
              autoComplete="off"
              spellCheck={false}
            />
            {fieldErrors.baseUrl && <FieldError id="models-custom-base-url-error" code={fieldErrors.baseUrl} />}
            {reusable && (
              <p className="models-form-note" role="status">
                {t("models.setup.custom.reuseHint", { provider: reusable.name?.trim() || reusable.id })}
              </p>
            )}
          </div>

          <div className="models-form-field">
            <span className="models-form-label">{t("models.setup.custom.apiKeyLabel")}</span>
            <SecretTextInput
              value={apiKey}
              onChange={(value) => setApiKey(value)}
              placeholder={t("models.setup.custom.apiKeyPlaceholder")}
              mono
              label={t("models.setup.custom.apiKeyLabel")}
              autoComplete="off"
              spellCheck={false}
            />
          </div>

          <div className="models-disclosure">
            <button
              type="button"
              className="models-disclosure-button"
              aria-expanded={envCommandOpen}
              aria-controls="models-custom-env-panel"
              onClick={() => setEnvCommandOpen((open) => !open)}
            >
              <span className="models-disclosure-text">
                <span className="models-disclosure-title">{t("models.setup.custom.envCommandToggle")}</span>
              </span>
              <svg className={`models-chevron${envCommandOpen ? " is-open" : ""}`} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>
            {envCommandOpen && (
              <div id="models-custom-env-panel" className="models-disclosure-panel">
                <p className="models-form-note">{t("models.setup.custom.envCommandHint")}</p>
                <div className="models-form-field">
                  <label className="models-form-label" htmlFor="models-custom-env-input">
                    {t("models.setup.custom.envCommandLabel")}
                  </label>
                  <input
                    id="models-custom-env-input"
                    className="models-form-input"
                    value={apiKey}
                    onChange={(event) => setApiKey(event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {manualMode && (
          <div className="models-add-alert is-warning" role="status" aria-live="polite">
            <p className="models-add-status-title">{t("models.setup.custom.noModelsTitle")}</p>
            <p>{t("models.setup.custom.noModelsBody")}</p>
            <div className="models-add-alert-actions">
              <ConfigButton
                size="small"
                disabled={busy !== null}
                onClick={() => {
                  setManualMode(false);
                  setErrorMessage(null);
                  setErrorStage(null);
                  void handleSubmit(true);
                }}
              >
                {t("models.setup.custom.retryDiscovery")}
              </ConfigButton>
            </div>
          </div>
        )}

        {manualMode && renderManualModelsEditor()}

        {errorMessage && (
          <div className="models-add-alert is-error" role="alert">
            <p>
              {errorStage === "discovery"
                ? t("models.setup.custom.discoveryFailed", { error: errorMessage })
                : t("models.setup.custom.connectFailed", { error: errorMessage })}
            </p>
            <p className="models-form-note">{t("models.setup.custom.errorRetryHint")}</p>
            <div className="models-add-alert-actions">
              <ConfigButton size="small" disabled={busy !== null} onClick={() => void handleSubmit(false)}>
                {t("models.setup.retrySetup")}
              </ConfigButton>
            </div>
          </div>
        )}

        {busy && (
          <p className="models-custom-status" role="status" aria-live="polite">
            {busy === "discovering"
              ? t("models.setup.custom.discovering")
              : t("models.setup.custom.connecting")}
          </p>
        )}

        <div className="models-disclosure">
          <button
            type="button"
            className="models-disclosure-button"
            aria-expanded={advancedOpen}
            aria-controls="models-custom-advanced"
            onClick={() => setAdvancedOpen((open) => !open)}
          >
            <span className="models-disclosure-text">
              <span className="models-disclosure-title">{t("models.setup.custom.advancedToggle")}</span>
              <span className="models-disclosure-hint">{t("models.setup.custom.advancedHint")}</span>
            </span>
            <svg className={`models-chevron${advancedOpen ? " is-open" : ""}`} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>
          {advancedOpen && (
            <div id="models-custom-advanced" className="models-disclosure-panel">
              <div className="models-form-field">
                <span className="models-form-label">{t("models.headers")}</span>
                <div className="models-headers-editor">
                  {headerRows.map((row) => (
                    <div key={row.id} className="models-header-row">
                      <input
                        className="models-form-input"
                        value={row.name}
                        onChange={(event) => {
                          const value = event.target.value;
                          setHeaderRows((current) => current.map((entry) => (
                            entry.id === row.id ? { ...entry, name: value } : entry
                          )));
                        }}
                        aria-label={t("models.headers")}
                        autoComplete="off"
                        spellCheck={false}
                      />
                      <input
                        className="models-form-input"
                        value={row.value}
                        onChange={(event) => {
                          const value = event.target.value;
                          setHeaderRows((current) => current.map((entry) => (
                            entry.id === row.id ? { ...entry, value } : entry
                          )));
                        }}
                        aria-label={t("models.headers")}
                        autoComplete="off"
                        spellCheck={false}
                      />
                      <ConfigButton
                        size="small"
                        variant="ghost"
                        aria-label={t("models.setup.custom.removeHeader")}
                        onClick={() => setHeaderRows((current) => current.filter((entry) => entry.id !== row.id))}
                      >
                        ✕
                      </ConfigButton>
                    </div>
                  ))}
                  <ConfigButton
                    size="small"
                    onClick={() => {
                      const id = nextHeaderIdRef.current++;
                      setHeaderRows((current) => [...current, { id, name: "", value: "" }]);
                    }}
                  >
                    {t("models.addHeader")}
                  </ConfigButton>
                  <p className="models-form-note">{t("models.headersHelp")}</p>
                </div>
              </div>

              <label className="models-form-checkbox-row">
                <input
                  type="checkbox"
                  checked={deepseekCompat}
                  onChange={(event) => setDeepseekCompat(event.target.checked)}
                />
                {t("models.deepSeekThinkingCompat")}
              </label>

              <div>
                <label className="models-form-checkbox-row">
                  <input
                    type="checkbox"
                    checked={sendSessionAffinityHeaders}
                    onChange={(event) => setSendSessionAffinityHeaders(event.target.checked)}
                  />
                  {t("models.sendSessionAffinityHeaders")}
                </label>
                <p className="models-form-note">{t("models.sendSessionAffinityHeadersHelp")}</p>
              </div>

              <div className="models-form-field">
                <label className="models-form-label" htmlFor="models-custom-context-override">
                  {t("models.setup.custom.contextOverride")}
                </label>
                <input
                  id="models-custom-context-override"
                  className="models-form-input"
                  type="number"
                  min={1}
                  step={1}
                  value={contextOverride}
                  onChange={(event) => {
                    setContextOverride(event.target.value);
                    clearFieldError("contextWindow");
                  }}
                  aria-invalid={fieldErrors.contextWindow ? true : undefined}
                  aria-describedby="models-custom-context-help"
                />
                <p id="models-custom-context-help" className="models-form-note">
                  {t("models.setup.custom.contextOverrideHelp")}
                </p>
                <FieldError code={fieldErrors.contextWindow} />
              </div>

              <div className="models-form-field">
                <label className="models-form-label" htmlFor="models-custom-sampling">
                  {t("models.samplingParams")}
                </label>
                <textarea
                  id="models-custom-sampling"
                  className="models-form-textarea"
                  rows={3}
                  value={samplingText}
                  onChange={(event) => {
                    setSamplingText(event.target.value);
                    clearFieldError("samplingParams");
                  }}
                  placeholder={t("models.setup.custom.samplingParamsPlaceholder")}
                  aria-invalid={fieldErrors.samplingParams ? true : undefined}
                  spellCheck={false}
                />
                <FieldError code={fieldErrors.samplingParams} />
              </div>

              {!manualMode && renderManualModelsEditor()}

              <div className="models-custom-actions">
                <ConfigButton size="small" onClick={onOpenAdvanced}>
                  {t("models.setup.openAdvanced")}
                </ConfigButton>
              </div>
            </div>
          )}
        </div>

        <div className="models-custom-actions">
          <ConfigButton
            type="submit"
            variant="primary"
            disabled={busy !== null}
            aria-busy={busy !== null || undefined}
          >
            {busy === "discovering"
              ? t("models.setup.custom.discovering")
              : busy === "connecting"
                ? t("models.setup.custom.connecting")
                : manualMode
                  ? t("models.setup.custom.connectWithManual")
                  : t("models.setup.custom.connect")}
          </ConfigButton>
        </div>
      </form>
    </section>
  );
}
