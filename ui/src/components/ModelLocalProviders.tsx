"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useI18n } from "@/hooks/useI18n";
import {
  buildLocalConnectRequest,
  buildManualLocalConnectRequest,
  localPresetForKind,
  localStartHintPresets,
  probeSampleModels,
  type LocalProbeCandidate,
  type LocalProbeResponse,
} from "@/lib/local-providers";
import {
  connectEndpointProvider,
  discoverEndpointModels,
  isEndpointAbort,
  probeLocalProviders,
} from "@/lib/model-connect-api";
import type { DiscoveredModel } from "@/lib/model-discovery";
import {
  analyzeBaseUrl,
  findProviderByBaseUrl,
  sanitizeSecretMessage,
  type ConnectModelEntry,
  type ExistingProviderInfo,
} from "@/lib/provider-endpoint";
import { SecretTextInput } from "./ModelFormFields";
import { ConfigButton } from "./SettingsUi";

export interface LocalProviderConnectionResult {
  providerId: string;
  providerName: string;
}

export interface LocalProvidersPanelProps {
  query: string;
  connectedProviderIds: readonly string[];
  existingProviders?: readonly ExistingProviderInfo[];
  onConnected: (result: LocalProviderConnectionResult) => void;
  onOpenProvider: (providerId: string) => void;
  onOpenAdvanced: () => void;
}

/** One probed runtime: shows either Connect or Connected · Manage. */
export function LocalCandidateCard({
  candidate,
  existingProvider,
  busy = false,
  disabled = false,
  onConnect,
  onManage,
}: {
  candidate: LocalProbeCandidate;
  existingProvider?: ExistingProviderInfo;
  busy?: boolean;
  disabled?: boolean;
  onConnect: (candidate: LocalProbeCandidate) => void;
  onManage: (providerId: string) => void;
}) {
  const { t } = useI18n();
  const preset = localPresetForKind(candidate.kind);
  const name = candidate.name.trim() || t(preset.nameKey);
  const countLabel = candidate.modelCount === 1
    ? t("models.modelCountOne")
    : t("models.modelCount", { count: candidate.modelCount });
  const sample = candidate.models.filter(Boolean).slice(0, 5);
  const connected = Boolean(existingProvider);
  return (
    <article
      className="models-provider-card models-local-card"
      data-local-kind={candidate.kind}
      data-local-state={connected ? "connected" : "discovered"}
      data-base-url={candidate.baseUrl}
    >
      <div className="models-provider-card-head">
        <span className="models-provider-icon-box" aria-hidden="true">
          <span className="models-local-fallback-mark">{name.slice(0, 1).toUpperCase()}</span>
        </span>
        <div className="models-provider-card-text">
          <div className="models-provider-card-name">{name}</div>
          <div className="models-local-card-url">{candidate.baseUrl}</div>
        </div>
      </div>
      <div className="models-local-card-meta">
        <span className="models-tag">{countLabel}</span>
        {connected && <span className="models-tag models-tag-default">{t("models.setup.local.connectedBadge")}</span>}
      </div>
      {sample.length > 0 && (
        <p className="models-local-card-samples">
          {t("models.setup.local.sampleModels", { models: sample.join(", ") })}
        </p>
      )}
      <div className="models-provider-card-actions">
        {existingProvider ? (
          <ConfigButton
            className="models-provider-card-action"
            onClick={() => onManage(existingProvider.id)}
          >
            {t("models.setup.connectedManage")}
          </ConfigButton>
        ) : (
          <ConfigButton
            className="models-provider-card-action"
            variant="primary"
            disabled={disabled || busy}
            aria-busy={busy || undefined}
            onClick={() => onConnect(candidate)}
          >
            {busy ? t("models.setup.local.connecting") : t("models.setup.connect")}
          </ConfigButton>
        )}
      </div>
    </article>
  );
}

/** Startup hints with copy-only commands and documentation links; never runs a command. */
export function LocalStartHints({ onCopyComplete }: { onCopyComplete?: (kind: string) => void } = {}) {
  const { t } = useI18n();
  const [copiedKind, setCopiedKind] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);
  const copy = async (kind: string, command: string) => {
    try {
      await navigator.clipboard?.writeText(command);
      setCopiedKind(kind);
      onCopyComplete?.(kind);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopiedKind(null), 2000);
    } catch {
      // Clipboard is optional; the command stays visible and selectable.
    }
  };
  return (
    <section className="models-local-hints" aria-labelledby="models-local-hints-title">
      <h3 id="models-local-hints-title" className="models-search-group-title">
        {t("models.setup.local.startHints")}
      </h3>
      <div className="models-local-hints-list">
        {localStartHintPresets().map((preset) => {
          const command = preset.commands[0] ?? "";
          const kindName = t(preset.nameKey);
          return (
            <article key={preset.kind} className="models-local-hint-card" data-local-kind={preset.kind}>
              <h4 className="models-local-hint-title">{kindName}</h4>
              {command && (
                <div className="models-command-row">
                  <code className="models-command-code">{command}</code>
                  <ConfigButton
                    size="small"
                    className="models-command-copy"
                    onClick={() => void copy(preset.kind, command)}
                  >
                    {t("models.setup.local.copyCommand")}
                  </ConfigButton>
                </div>
              )}
              <div className="models-local-hint-footer">
                <a
                  className="models-auth-external-link"
                  href={preset.docsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={t("models.provider.externalLink")}
                >
                  {t("models.provider.docs")}
                </a>
                <span role="status" aria-live="polite" className="models-copy-status">
                  {copiedKind === preset.kind ? t("models.setup.local.copied") : ""}
                </span>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

type ProbeState =
  | { phase: "probing" }
  | { phase: "done"; response: LocalProbeResponse }
  | { phase: "error" };

export function LocalProvidersPanel({
  existingProviders = [],
  onConnected,
  onOpenProvider,
}: LocalProvidersPanelProps) {
  const { t } = useI18n();
  const [probe, setProbe] = useState<ProbeState>({ phase: "probing" });
  const [manualUrl, setManualUrl] = useState("");
  const [manualApiKey, setManualApiKey] = useState("");
  const [manualFieldError, setManualFieldError] = useState<
    "models.setup.local.manualUrlRequired" | "models.setup.local.manualUrlInvalid" | null
  >(null);
  const [connectBusy, setConnectBusy] = useState<string | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);

  const aliveRef = useRef(true);
  const probeControllerRef = useRef<AbortController | null>(null);
  const probeRequestRef = useRef(0);
  const connectControllerRef = useRef<AbortController | null>(null);
  const connectBusyRef = useRef(false);

  const runProbe = useCallback(() => {
    probeControllerRef.current?.abort();
    const controller = new AbortController();
    probeControllerRef.current = controller;
    const requestId = ++probeRequestRef.current;
    setProbe({ phase: "probing" });
    void probeLocalProviders({ signal: controller.signal, timeoutMs: 8_000 })
      .then((response) => {
        if (!aliveRef.current || controller.signal.aborted || requestId !== probeRequestRef.current) return;
        setProbe({ phase: "done", response });
      })
      .catch((error: unknown) => {
        if (!aliveRef.current || controller.signal.aborted || requestId !== probeRequestRef.current) return;
        if (isEndpointAbort(error)) return;
        setProbe({ phase: "error" });
      });
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    runProbe();
    return () => {
      aliveRef.current = false;
      probeRequestRef.current += 1;
      probeControllerRef.current?.abort();
      connectControllerRef.current?.abort();
    };
  }, [runProbe]);

  const manualAnalysis = useMemo(() => analyzeBaseUrl(manualUrl), [manualUrl]);

  const beginConnect = (key: string): AbortController | null => {
    if (connectBusyRef.current) return null;
    connectBusyRef.current = true;
    connectControllerRef.current?.abort();
    const controller = new AbortController();
    connectControllerRef.current = controller;
    setConnectBusy(key);
    setConnectError(null);
    return controller;
  };

  const endConnect = (controller: AbortController, key: string) => {
    if (connectControllerRef.current === controller) connectControllerRef.current = null;
    if (!controller.signal.aborted) {
      connectBusyRef.current = false;
      if (aliveRef.current) setConnectBusy((current) => (current === key ? null : current));
    }
  };

  const handleConnectCandidate = async (candidate: LocalProbeCandidate) => {
    const existing = findProviderByBaseUrl(existingProviders, candidate.baseUrl);
    if (existing) {
      onOpenProvider(existing.id);
      return;
    }
    const key = `candidate:${candidate.kind}:${candidate.baseUrl}`;
    const controller = beginConnect(key);
    if (!controller) return;
    const preset = localPresetForKind(candidate.kind);
    const providerName = candidate.name.trim() || t(preset.nameKey);
    try {
      let models: Array<DiscoveredModel | ConnectModelEntry> = probeSampleModels(candidate);
      try {
        models = await discoverEndpointModels({
          providerName,
          baseUrl: candidate.baseUrl,
          api: "openai-completions",
          signal: controller.signal,
          timeoutMs: 10_000,
        });
      } catch (error) {
        if (isEndpointAbort(error)) throw error;
        // The probe already confirmed the runtime; keep its sample model names
        // when the full listing request fails.
        models = probeSampleModels(candidate);
      }
      const request = buildLocalConnectRequest({
        kind: candidate.kind,
        name: providerName,
        baseUrl: candidate.baseUrl,
        models,
        existingProviders,
      });
      if (!request) throw new Error(t("models.setup.local.manualUrlInvalid"));
      const result = await connectEndpointProvider(request, {
        signal: controller.signal,
        timeoutMs: 20_000,
      });
      if (!aliveRef.current || controller.signal.aborted) return;
      const storedName = typeof result.provider?.name === "string" && result.provider.name.trim()
        ? result.provider.name.trim()
        : providerName;
      endConnect(controller, key);
      onConnected({ providerId: result.providerId, providerName: storedName });
    } catch (error) {
      if (!aliveRef.current || controller.signal.aborted || isEndpointAbort(error)) return;
      setConnectError(t("models.setup.local.connectFailed"));
    } finally {
      endConnect(controller, key);
    }
  };

  const handleManualConnect = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const analysis = analyzeBaseUrl(manualUrl);
    if (!analysis.ok) {
      setManualFieldError(
        analysis.reason === "empty"
          ? "models.setup.local.manualUrlRequired"
          : "models.setup.local.manualUrlInvalid",
      );
      return;
    }
    setManualFieldError(null);
    const controller = beginConnect("manual");
    if (!controller) return;
    try {
      let models: Array<DiscoveredModel | ConnectModelEntry> = [];
      try {
        models = await discoverEndpointModels({
          providerName: t("models.setup.local.presetOpenAiCompatible"),
          baseUrl: analysis.info.normalized,
          api: "openai-completions",
          apiKey: manualApiKey,
          signal: controller.signal,
          timeoutMs: 10_000,
        });
      } catch (error) {
        if (isEndpointAbort(error)) throw error;
        // The saved provider can still be refreshed by the connect-and-use
        // flow; discovery failure does not block writing the address.
        models = [];
      }
      const request = buildManualLocalConnectRequest({
        baseUrl: analysis.info.normalized,
        apiKey: manualApiKey,
        models,
        existingProviders,
      });
      if (!request) {
        setManualFieldError("models.setup.local.manualUrlInvalid");
        return;
      }
      const result = await connectEndpointProvider(request, {
        signal: controller.signal,
        timeoutMs: 20_000,
      });
      if (!aliveRef.current || controller.signal.aborted) return;
      const storedName = typeof result.provider?.name === "string" && result.provider.name.trim()
        ? result.provider.name.trim()
        : request.name ?? result.providerId;
      endConnect(controller, "manual");
      onConnected({ providerId: result.providerId, providerName: storedName });
    } catch (error) {
      if (!aliveRef.current || controller.signal.aborted || isEndpointAbort(error)) return;
      const raw = error instanceof Error ? error.message : String(error);
      const detail = sanitizeSecretMessage(raw, [manualApiKey]);
      setConnectError(
        detail && detail !== "Request cancelled"
          ? `${t("models.setup.local.connectFailed")} ${detail}`
          : t("models.setup.local.connectFailed"),
      );
    } finally {
      endConnect(controller, "manual");
    }
  };

  const manualUrlDescribedBy = manualFieldError ? "models-local-manual-url-error" : undefined;

  return (
    <section className="models-local-panel" aria-label={t("models.setup.localPlaceholderTitle")} aria-busy={probe.phase === "probing" || connectBusy !== null || undefined}>
      <div className="models-section-header">
        <h3 className="models-section-title">{t("models.setup.localPlaceholderTitle")}</h3>
        <ConfigButton size="small" onClick={runProbe} disabled={probe.phase === "probing"} aria-busy={probe.phase === "probing" || undefined}>
          {t("models.setup.local.recheck")}
        </ConfigButton>
      </div>

      {probe.phase === "probing" && (
        <div className="models-add-status" role="status" aria-live="polite">
          <span className="models-add-spinner" aria-hidden="true" />
          <p className="models-add-status-body">{t("models.setup.local.probing")}</p>
        </div>
      )}

      {probe.phase === "error" && (
        <div className="models-add-alert is-error" role="alert">
          <p>{t("models.setup.local.probeFailed")}</p>
          <div className="models-add-alert-actions">
            <ConfigButton size="small" onClick={runProbe}>
              {t("models.setup.local.recheck")}
            </ConfigButton>
          </div>
        </div>
      )}

      {probe.phase === "done" && probe.response.candidates.length === 0 && (
        <div className="models-local-empty">
          <div className="models-add-status" role="status" aria-live="polite">
            <h4 className="models-add-status-title">{t("models.setup.local.notFoundTitle")}</h4>
            <p className="models-add-status-body">{t("models.setup.local.notFoundBody")}</p>
          </div>
          <LocalStartHints />
        </div>
      )}

      {probe.phase === "done" && probe.response.candidates.length > 0 && (
        <div className="models-catalog-grid">
          {probe.response.candidates.map((candidate) => {
            const existing = findProviderByBaseUrl(existingProviders, candidate.baseUrl);
            const key = `candidate:${candidate.kind}:${candidate.baseUrl}`;
            return (
              <LocalCandidateCard
                key={key}
                candidate={candidate}
                existingProvider={existing}
                busy={connectBusy === key}
                disabled={connectBusy !== null}
                onConnect={(entry) => void handleConnectCandidate(entry)}
                onManage={onOpenProvider}
              />
            );
          })}
        </div>
      )}

      {connectError && (
        <div className="models-add-alert is-error" role="alert">
          <p>{connectError}</p>
        </div>
      )}

      <section className="models-form-card" aria-labelledby="models-local-manual-title">
        <h3 id="models-local-manual-title" className="models-section-title">
          {t("models.setup.local.manualTitle")}
        </h3>
        <form className="models-local-manual-form" onSubmit={(event) => void handleManualConnect(event)} noValidate>
          <div className="models-form-field">
            <label className="models-form-label" htmlFor="models-local-manual-url">
              {t("models.setup.local.manualUrlLabel")}
            </label>
            <input
              id="models-local-manual-url"
              className="models-form-input"
              type="url"
              inputMode="url"
              value={manualUrl}
              onChange={(event) => {
                setManualUrl(event.target.value);
                if (manualFieldError) setManualFieldError(null);
              }}
              placeholder={t("models.setup.local.manualUrlPlaceholder")}
              aria-invalid={manualFieldError ? true : undefined}
              aria-describedby={manualUrlDescribedBy}
              autoComplete="off"
              spellCheck={false}
            />
            {manualFieldError && (
              <p id="models-local-manual-url-error" className="models-form-error" role="alert">
                {t(manualFieldError)}
              </p>
            )}
            {manualAnalysis.ok && !manualAnalysis.info.loopback && (
              <p className="models-local-remote-note" role="status">
                <span className="models-tag">{t("models.setup.local.remoteBadge")}</span>
                <span>{t("models.setup.local.manualRemote")}</span>
              </p>
            )}
            {manualAnalysis.ok && manualAnalysis.info.plainHttp && (
              <p className="models-form-note is-warning" role="status">
                {t("models.setup.local.manualHttpWarning")}
              </p>
            )}
          </div>
          <div className="models-form-field">
            <span className="models-form-label">{t("models.setup.local.manualApiKeyLabel")}</span>
            <SecretTextInput
              value={manualApiKey}
              onChange={setManualApiKey}
              placeholder={t("models.setup.custom.apiKeyPlaceholder")}
              mono
              label={t("models.setup.local.manualApiKeyLabel")}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div className="models-custom-actions">
            <ConfigButton
              type="submit"
              variant="primary"
              disabled={connectBusy !== null}
              aria-busy={connectBusy === "manual" || undefined}
            >
              {connectBusy === "manual"
                ? t("models.setup.local.connecting")
                : t("models.setup.local.manualConnect")}
            </ConfigButton>
          </div>
        </form>
      </section>
    </section>
  );
}
