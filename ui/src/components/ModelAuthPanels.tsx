"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { subscribe } from "@/lib/stream-bus";
import { getProviderCatalogEntry } from "@/lib/provider-catalog";
import type { ModelContextSettings } from "./ModelContextWindow";
import {
  ConfigButton,
  ConfigDetailActions,
  ConfigDetailHeader,
  ConfigDetailHeaderInfo,
  ConfigSectionTitle,
} from "./SettingsUi";
import {
  EnabledModelsSection,
  type EnabledModelsController,
} from "./EnabledModelsSection";
import { OAuthPastePanel } from "./OAuthPastePanel";
import { ProviderIcon } from "./ProviderIcon";
import { ProviderUsageSummary } from "./ProviderUsageSummary";
import { SecretTextInput } from "./ModelFormFields";

export interface OAuthProvider {
  id: string;
  name: string;
  usesCallbackServer: boolean;
  loggedIn: boolean;
  supportsApiKey?: boolean;
}

export interface ApiKeyProvider {
  id: string;
  displayName: string;
  configured: boolean;
  source?: string;
  unresolved?: true;
  modelCount: number;
  supportsOAuth?: boolean;
}

export type OAuthLoginState =
  | { phase: "idle" }
  | { phase: "connecting" }
  | { phase: "auth"; url: string; instructions: string | null; token: string }
  | { phase: "device_code"; userCode: string; verificationUri: string; intervalSeconds: number | null; expiresInSeconds: number | null }
  | { phase: "prompt"; message: string; placeholder: string | null; token: string }
  | { phase: "select"; message: string; options: { id: string; label: string }[]; token: string }
  | { phase: "progress"; message: string }
  | { phase: "success" }
  | { phase: "error"; message: string };

export interface OAuthLoginController {
  loginState: OAuthLoginState;
  inputValue: string;
  setInputValue: (value: string) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  handleLogin: () => void;
  cancelLogin: () => void;
  handleLogout: () => Promise<void>;
  submitCode: (token: string, code: string) => Promise<void>;
  submitSelection: (token: string, value: string) => Promise<void>;
  isWorking: boolean;
}

/**
 * The OAuth login state machine shared by the provider detail and the add
 * service flow: browser/paste redirect, device code, prompts and selection all
 * talk to the same `/api/auth/login/:provider` route and `auth:*` stream.
 */
export function useOAuthLogin({
  provider,
  onConnected,
  onRefresh,
  autoStart = false,
}: {
  provider: OAuthProvider;
  onConnected: () => void;
  onRefresh?: () => void;
  autoStart?: boolean;
}): OAuthLoginController {
  const { t } = useI18n();
  const [loginState, setLoginState] = useState<OAuthLoginState>({ phase: "idle" });
  const [inputValue, setInputValue] = useState("");
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const connectedRef = useRef(onConnected);
  const refreshRef = useRef(onRefresh);
  const startedRef = useRef<string | null>(null);
  connectedRef.current = onConnected;
  refreshRef.current = onRefresh;

  const stopLogin = useCallback(() => {
    unsubscribeRef.current?.();
    unsubscribeRef.current = null;
  }, []);

  useEffect(() => {
    if (loginState.phase === "auth" || loginState.phase === "prompt") {
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [loginState.phase]);

  useEffect(() => {
    startedRef.current = null;
    setLoginState({ phase: "idle" });
    setInputValue("");
    stopLogin();
  }, [provider.id, stopLogin]);

  useEffect(() => stopLogin, [stopLogin]);

  const handleLogin = useCallback(() => {
    stopLogin();
    setLoginState({ phase: "connecting" });
    setInputValue("");

    unsubscribeRef.current = subscribe(`auth:${provider.id}`, (event) => {
      const data = event as {
        type: string; url?: string; instructions?: string | null;
        token?: string; message?: string; placeholder?: string | null;
        userCode?: string; verificationUri?: string; intervalSeconds?: number | null; expiresInSeconds?: number | null;
        options?: { id: string; label: string }[];
      };
      if (data.type === "auth") {
        setLoginState({ phase: "auth", url: data.url!, instructions: data.instructions ?? null, token: data.token! });
        window.open(data.url!, "_blank", "noopener,noreferrer");
      } else if (data.type === "device_code") {
        setLoginState({
          phase: "device_code",
          userCode: data.userCode!,
          verificationUri: data.verificationUri!,
          intervalSeconds: data.intervalSeconds ?? null,
          expiresInSeconds: data.expiresInSeconds ?? null,
        });
        window.open(data.verificationUri!, "_blank", "noopener,noreferrer");
      } else if (data.type === "prompt_request") {
        setLoginState({ phase: "prompt", message: data.message!, placeholder: data.placeholder ?? null, token: data.token! });
      } else if (data.type === "select_request") {
        setLoginState({ phase: "select", message: data.message!, options: data.options ?? [], token: data.token! });
      } else if (data.type === "progress") {
        setLoginState({ phase: "progress", message: data.message! });
      } else if (data.type === "success") {
        stopLogin();
        setLoginState({ phase: "success" });
        connectedRef.current();
      } else if (data.type === "error") {
        stopLogin();
        setLoginState({ phase: "error", message: data.message ?? t("models.connectionLost") });
      } else if (data.type === "cancelled") {
        stopLogin();
        setLoginState({ phase: "idle" });
      }
    }, {
      onError: () => {
        stopLogin();
        setLoginState((prev) => prev.phase === "success" ? prev : { phase: "error", message: t("models.connectionLost") });
      },
    });
  }, [provider.id, t, stopLogin]);

  useEffect(() => {
    if (!autoStart || provider.loggedIn) return;
    if (startedRef.current === provider.id) return;
    startedRef.current = provider.id;
    handleLogin();
  }, [autoStart, provider.id, provider.loggedIn, handleLogin]);

  const cancelLogin = useCallback(() => {
    stopLogin();
    setLoginState({ phase: "idle" });
  }, [stopLogin]);

  const handleLogout = useCallback(async () => {
    await fetch(`/api/auth/logout/${encodeURIComponent(provider.id)}`, { method: "POST" });
    setLoginState({ phase: "idle" });
    refreshRef.current?.();
  }, [provider.id]);

  const submitCode = useCallback(async (token: string, code: string) => {
    if (!code.trim()) return;
    setLoginState({ phase: "progress", message: t("models.verifying") });
    try {
      const res = await fetch(`/api/auth/login/${encodeURIComponent(provider.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, code: code.trim() }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({})) as { error?: string };
        setLoginState({ phase: "error", message: d.error ?? t("models.serverError", { status: res.status }) });
        return;
      }
      setInputValue("");
    } catch (e) {
      setLoginState({ phase: "error", message: e instanceof Error ? e.message : t("i18n.networkError") });
    }
  }, [provider.id, t]);

  const submitSelection = useCallback(async (token: string, value: string) => {
    setLoginState({ phase: "progress", message: t("i18n.continuing") });
    try {
      const res = await fetch(`/api/auth/login/${encodeURIComponent(provider.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, code: value }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({})) as { error?: string };
        setLoginState({ phase: "error", message: d.error ?? t("models.serverError", { status: res.status }) });
      }
    } catch (e) {
      setLoginState({ phase: "error", message: e instanceof Error ? e.message : t("i18n.networkError") });
    }
  }, [provider.id, t]);

  const isWorking = loginState.phase === "connecting"
    || loginState.phase === "progress"
    || loginState.phase === "auth"
    || loginState.phase === "device_code"
    || loginState.phase === "prompt"
    || loginState.phase === "select";

  return {
    loginState,
    inputValue,
    setInputValue,
    inputRef,
    handleLogin,
    cancelLogin,
    handleLogout,
    submitCode,
    submitSelection,
    isWorking,
  };
}

/** The status/instructions area of an OAuth sign-in, shared by detail and add flow. */
export function OAuthLoginStatus({
  provider,
  login,
}: {
  provider: OAuthProvider;
  login: OAuthLoginController;
}) {
  const { t } = useI18n();
  const { loginState, inputValue, setInputValue, inputRef, submitCode, submitSelection } = login;
  return (
    <div className="models-auth-status" aria-busy={login.isWorking || undefined}>
      {loginState.phase === "idle" && !provider.loggedIn && (
        <p className="models-auth-message">{t("models.oauthConnect", { provider: provider.name })}</p>
      )}
      {loginState.phase === "connecting" && (
        <p className="models-auth-message" role="status" aria-live="polite">{t("i18n.openingBrowser")}</p>
      )}
      {loginState.phase === "select" && (
        <div className="models-auth-select">
          <p className="models-auth-message" role="status" aria-live="polite">{loginState.message}</p>
          <div className="models-auth-select-list">
            {loginState.options.map((option) => (
              <ConfigButton
                key={option.id}
                className="models-auth-select-option"
                onClick={() => void submitSelection(loginState.token, option.id)}
              >
                {option.label}
              </ConfigButton>
            ))}
          </div>
        </div>
      )}
      {(loginState.phase === "auth" || loginState.phase === "prompt") && (
        <OAuthPastePanel
          message={loginState.phase === "auth"
            ? t("models.oauthPasteRedirect")
            : loginState.message}
          hint={loginState.phase === "auth" ? (
            <>
              {t("models.oauthNoBrowser")}{" "}
              <a href={loginState.url} target="_blank" rel="noopener noreferrer">
                {t("models.oauthOpenLoginPage")}
              </a>
              {t("models.oauthOpenLoginPageEnd")}
            </>
          ) : undefined}
          value={inputValue}
          placeholder={loginState.phase === "auth" ? "http://localhost:1455/auth/callback?code=…" : (loginState.placeholder ?? t("models.oauthValuePlaceholder"))}
          submitLabel={t("i18n.submit")}
          inputRef={inputRef}
          onValueChange={setInputValue}
          onSubmit={() => void submitCode(loginState.token, inputValue)}
        />
      )}
      {loginState.phase === "device_code" && (
        <div className="models-auth-device">
          <p className="models-auth-message">{t("models.oauthDeviceCode")}</p>
          <div className="models-auth-device-code">{loginState.userCode}</div>
          <p className="models-auth-message">
            <a href={loginState.verificationUri} target="_blank" rel="noopener noreferrer" className="models-auth-device-uri">
              {loginState.verificationUri}
            </a>
            {loginState.expiresInSeconds ? ` ${t("models.deviceCodeExpires", { minutes: Math.ceil(loginState.expiresInSeconds / 60) })}` : ""}
          </p>
        </div>
      )}
      {loginState.phase === "progress" && (
        <p className="models-auth-message" role="status" aria-live="polite">{loginState.message}</p>
      )}
      {loginState.phase === "success" && (
        <p className="models-auth-success" role="status" aria-live="polite">{t("i18n.connectedSuccessfully")}</p>
      )}
      {loginState.phase === "error" && (
        <p className="models-auth-error" role="alert">{loginState.message}</p>
      )}
    </div>
  );
}

/** Existing subscription detail panel (header, login controls, enabled models). */
export function OAuthDetail({ provider, onRefresh, onConnected, enabledModels, contextSettings }: {
  provider: OAuthProvider; onRefresh: () => void; onConnected: () => void;
  enabledModels: EnabledModelsController;
  contextSettings: ModelContextSettings;
}) {
  const { t } = useI18n();
  const login = useOAuthLogin({ provider, onConnected, onRefresh });
  const { loginState, isWorking, handleLogin, cancelLogin, handleLogout } = login;

  return (
    <div className="models-auth-detail">
      <ConfigDetailHeader>
        <ConfigDetailHeaderInfo>
          <ConfigSectionTitle>{t("i18n.subscription")}</ConfigSectionTitle>
        </ConfigDetailHeaderInfo>
        <ConfigDetailActions>
          <div className="models-auth-status-line">
            <span className={`models-auth-status-dot${provider.loggedIn ? " is-connected" : ""}`} aria-hidden="true" />
            <span className={provider.loggedIn ? "models-auth-state is-connected" : "models-auth-state"}>
              {provider.loggedIn ? t("i18n.connected") : t("i18n.notConnected")}
            </span>
          </div>
          {isWorking ? (
            <ConfigButton size="small" onClick={cancelLogin}>
              {t("i18n.cancel")}
            </ConfigButton>
          ) : (
            <>
              <ConfigButton variant="primary" size="small" onClick={handleLogin}>
                {provider.loggedIn ? t("i18n.relogin") : t("i18n.login")}
              </ConfigButton>
              {provider.loggedIn && (
                <ConfigButton variant="danger" size="small" onClick={() => void handleLogout()}>
                  {t("i18n.disconnect")}
                </ConfigButton>
              )}
            </>
          )}
        </ConfigDetailActions>
      </ConfigDetailHeader>

      <OAuthLoginStatus provider={provider} login={login} />

      <ProviderUsageSummary providerId={provider.id} enabled={provider.loggedIn} />

      {provider.loggedIn && <EnabledModelsSection providerId={provider.id} controller={enabledModels} contextSettings={contextSettings} />}
    </div>
  );
}

export interface ApiKeyCredentialController {
  apiKey: string;
  setApiKey: (value: string) => void;
  saving: boolean;
  removing: boolean;
  error: string | null;
  savedOk: boolean;
  handleSave: () => Promise<void>;
  handleRemove: () => Promise<void>;
}

/** API-key save/remove logic shared by the provider detail and add flow. */
export function useApiKeyCredential(
  providerId: string,
  callbacks: { onConnected: () => void; onRemoved?: () => void },
): ApiKeyCredentialController {
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedOk, setSavedOk] = useState(false);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectedRef = useRef(callbacks.onConnected);
  const removedRef = useRef(callbacks.onRemoved);
  connectedRef.current = callbacks.onConnected;
  removedRef.current = callbacks.onRemoved;

  useEffect(() => {
    setApiKey("");
    setError(null);
    setSavedOk(false);
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    savedTimerRef.current = null;
    return () => {
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    };
  }, [providerId]);

  const handleSave = useCallback(async () => {
    if (!apiKey.trim() || saving) return;
    setSaving(true);
    setError(null);
    setSavedOk(false);
    try {
      const res = await fetch(`/api/auth/api-key/${encodeURIComponent(providerId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: apiKey.trim() }),
      });
      const d = await res.json() as { success?: boolean; error?: string };
      if (!res.ok || d.error) {
        setError(d.error ?? `HTTP ${res.status}`);
      } else {
        setApiKey("");
        setSavedOk(true);
        if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
        savedTimerRef.current = setTimeout(() => setSavedOk(false), 2000);
        connectedRef.current();
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }, [apiKey, providerId, saving]);

  const handleRemove = useCallback(async () => {
    setRemoving(true);
    setError(null);
    try {
      const res = await fetch(`/api/auth/api-key/${encodeURIComponent(providerId)}`, { method: "DELETE" });
      const d = await res.json() as { success?: boolean; error?: string };
      if (!res.ok || d.error) setError(d.error ?? `HTTP ${res.status}`);
      else removedRef.current?.();
    } catch (e) {
      setError(String(e));
    } finally {
      setRemoving(false);
    }
  }, [providerId]);

  return { apiKey, setApiKey, saving, removing, error, savedOk, handleSave, handleRemove };
}

export function ApiKeyForm({
  provider,
  credential,
  submitLabel,
  inputRef,
}: {
  provider: ApiKeyProvider;
  credential: ApiKeyCredentialController;
  submitLabel: string;
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  const { t } = useI18n();
  const hasStoredKey = provider.configured || Boolean(provider.unresolved);
  const disabled = credential.saving || !credential.apiKey.trim() || credential.savedOk;
  return (
    <div className="models-auth-key-form" aria-busy={credential.saving || undefined}>
      <div className="models-auth-key-row">
        <SecretTextInput
          value={credential.apiKey}
          onChange={credential.setApiKey}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229 && credential.apiKey.trim()) {
              void credential.handleSave();
            }
          }}
          placeholder={hasStoredKey ? t("models.replaceApiKey") : "sk-…"}
          autoComplete="off"
          spellCheck={false}
          mono
          inputRef={inputRef}
          label={t("models.setup.apiKey")}
        />
        <ConfigButton
          variant="primary"
          onClick={() => void credential.handleSave()}
          disabled={disabled}
          aria-busy={credential.saving || undefined}
        >
          {credential.savedOk ? t("i18n.saved") : credential.saving ? t("i18n.saving") : submitLabel}
        </ConfigButton>
      </div>
      {credential.error && <p className="models-auth-error" role="alert">{credential.error}</p>}
    </div>
  );
}

/** Existing API-key detail panel. */
export function ApiKeyDetail({ provider, onRefresh, onConnected, enabledModels, contextSettings }: {
  provider: ApiKeyProvider; onRefresh: () => void; onConnected: () => void;
  enabledModels: EnabledModelsController;
  contextSettings: ModelContextSettings;
}) {
  const { t } = useI18n();
  const credential = useApiKeyCredential(provider.id, { onConnected, onRemoved: onRefresh });
  const hasStoredKey = provider.configured || Boolean(provider.unresolved);

  return (
    <div className="models-auth-detail">
      <ConfigDetailHeader>
        <ConfigDetailHeaderInfo>
          <ConfigSectionTitle>API Key</ConfigSectionTitle>
        </ConfigDetailHeaderInfo>
        <ConfigDetailActions>
          <div className="models-auth-status-line">
            <span className={`models-auth-status-dot${provider.configured ? " is-connected" : provider.unresolved ? " is-error" : ""}`} aria-hidden="true" />
            <span className={provider.configured ? "models-auth-state is-connected" : provider.unresolved ? "models-auth-state is-error" : "models-auth-state"}>
              {provider.configured ? t("i18n.configured") : provider.unresolved ? t("models.storedKeyUnresolved") : t("i18n.notConfigured")}
            </span>
          </div>
          {hasStoredKey && (
            <ConfigButton
              variant="danger"
              size="small"
              onClick={() => void credential.handleRemove()}
              disabled={credential.removing}
            >
              {credential.removing ? t("i18n.removing") : t("i18n.disconnect")}
            </ConfigButton>
          )}
        </ConfigDetailActions>
      </ConfigDetailHeader>

      {!hasStoredKey && (
        <p className="models-auth-message">
          {provider.modelCount === 1
            ? t("models.apiKeyEnableOne", { provider: provider.displayName })
            : t("models.apiKeyEnable", { provider: provider.displayName, count: provider.modelCount })}
        </p>
      )}

      <ApiKeyForm provider={provider} credential={credential} submitLabel={t("models.saveKey")} />

      <ProviderUsageSummary providerId={provider.id} enabled={provider.configured} />

      {provider.configured && <EnabledModelsSection providerId={provider.id} controller={enabledModels} contextSettings={contextSettings} />}
    </div>
  );
}

/** Add-flow OAuth step: starts the same sign-in flow automatically and reuses its paste/device UI. */
export function OAuthConnectStep({
  provider,
  onConnected,
}: {
  provider: OAuthProvider;
  onConnected: () => void;
}) {
  const { t } = useI18n();
  const login = useOAuthLogin({ provider, onConnected, autoStart: true });
  const phase = login.loginState.phase;
  return (
    <div className="models-auth-view" aria-busy={login.isWorking || undefined}>
      <div className="models-auth-provider">
        <span className="models-provider-icon-box"><ProviderIcon id={provider.id} size={24} /></span>
        <div className="models-auth-provider-text">
          <h2 className="models-auth-provider-name">{t("models.setup.authTitleOAuth", { provider: provider.name })}</h2>
        </div>
      </div>
      <OAuthLoginStatus provider={provider} login={login} />
      {(phase === "error" || phase === "idle") && (
        <div className="models-auth-actions">
          <ConfigButton variant="primary" onClick={login.handleLogin}>
            {t(phase === "error" ? "models.setup.retryLogin" : "i18n.login")}
          </ConfigButton>
        </div>
      )}
    </div>
  );
}

/** Add-flow API-key step: reuses the credential submit logic, with the provider's key link. */
export function ApiKeyConnectStep({
  provider,
  onConnected,
}: {
  provider: ApiKeyProvider;
  onConnected: () => void;
}) {
  const { t } = useI18n();
  const credential = useApiKeyCredential(provider.id, { onConnected });
  const entry = getProviderCatalogEntry(provider.id);
  const keyUrl = entry.keyUrl;
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 30);
    return () => clearTimeout(timer);
  }, [provider.id]);

  return (
    <div className="models-auth-view" aria-busy={credential.saving || undefined}>
      <div className="models-auth-provider">
        <span className="models-provider-icon-box"><ProviderIcon id={provider.id} size={24} /></span>
        <div className="models-auth-provider-text">
          <h2 className="models-auth-provider-name">{t("models.setup.authTitleApiKey", { provider: provider.displayName })}</h2>
        </div>
      </div>
      {keyUrl && (
        <a
          href={keyUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="models-auth-external-link"
          title={t("models.provider.externalLink")}
          aria-label={`${t("models.provider.getKey")} (${t("models.provider.externalLink")})`}
        >
          {t("models.provider.getKey")}
        </a>
      )}
      {provider.modelCount > 0 && (
        <p className="models-auth-hint">
          {provider.modelCount === 1
            ? t("models.apiKeyEnableOne", { provider: provider.displayName })
            : t("models.apiKeyEnable", { provider: provider.displayName, count: provider.modelCount })}
        </p>
      )}
      <ApiKeyForm
        provider={provider}
        credential={credential}
        submitLabel={t("models.setup.connect")}
        inputRef={inputRef}
      />
    </div>
  );
}
