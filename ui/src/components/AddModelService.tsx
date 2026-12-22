"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { MessageKey } from "@/lib/i18n/types";
import { modelSetupSummaryActions } from "@/lib/model-setup";
import {
  buildProviderCatalogView,
  matchesCustomProviderSearch,
  matchesLocalProviderSearch,
  type ProviderCard,
  type ProviderRegionPreference,
  type ProviderSearchGroupKey,
} from "@/lib/provider-catalog";
import type { AddFlowAuthType, AddFlowSegment, AddFlowState } from "@/lib/model-add-flow";
import {
  ApiKeyConnectStep,
  OAuthConnectStep,
  type ApiKeyProvider,
  type OAuthProvider,
} from "./ModelAuthPanels";
import { CustomEndpointPanel } from "./ModelCustomEndpoint";
import { LocalProvidersPanel } from "./ModelLocalProviders";
import { ModelRegionSelect } from "./ModelRegionSelect";
import type { ExistingProviderInfo } from "@/lib/provider-endpoint";
import { ProviderIcon } from "./ProviderIcon";
import { ConfigButton, ConfigScopeSwitch } from "./SettingsUi";

const SEGMENT_LABEL_KEYS: Record<AddFlowSegment, MessageKey> = {
  recommended: "models.setup.segmentRecommended",
  local: "models.setup.segmentLocal",
  custom: "models.setup.segmentCustom",
};

const SEARCH_GROUP_LABEL_KEYS: Record<ProviderSearchGroupKey, MessageKey> = {
  "current-recommended": "models.setup.groupCurrentRecommended",
  "current-common": "models.setup.groupCurrentCommon",
  "other-region": "models.setup.groupOtherRegion",
  "extended": "models.setup.groupExtended",
};

const SEGMENTS: readonly AddFlowSegment[] = ["recommended", "local", "custom"];

/** Providers previewed in the All section before the Show all card. */
const ALL_PREVIEW_SIZE = 3;

/** One provider card in the catalog: actions are buttons, never the whole card. */
export function ProviderCatalogCard({
  card,
  onChooseAuth,
  onManage,
}: {
  card: ProviderCard;
  onChooseAuth: (providerId: string, providerName: string, authType: "oauth" | "apikey") => void;
  onManage: (providerId: string) => void;
}) {
  const { t } = useI18n();
  return (
    <article className="models-provider-card" data-provider-id={card.id}>
      <div className="models-provider-card-head">
        <span className="models-provider-icon-box"><ProviderIcon id={card.id} size={24} /></span>
        <div className="models-provider-card-text">
          <div className="models-provider-card-name">{card.name}</div>
          {card.tagline && <p className="models-provider-card-tagline">{t(card.tagline)}</p>}
        </div>
      </div>
      <div className="models-provider-card-actions">
        {card.connected ? (
          <ConfigButton
            className="models-provider-card-action is-manage"
            onClick={() => onManage(card.id)}
          >
            {t("models.setup.connectedManage")}
          </ConfigButton>
        ) : (
          <>
            {card.supportsOAuth && (
              <ConfigButton
                className="models-provider-card-action is-add"
                onClick={() => onChooseAuth(card.id, card.name, "oauth")}
              >
                {t("i18n.login")}
              </ConfigButton>
            )}
            {card.supportsApiKey && (
              <ConfigButton
                className="models-provider-card-action is-add"
                onClick={() => onChooseAuth(card.id, card.name, "apikey")}
              >
                {t("models.setup.apiKey")}
              </ConfigButton>
            )}
          </>
        )}
      </div>
    </article>
  );
}

function SpecialSearchCard({
  iconId,
  title,
  actionLabel,
  actionAriaLabel,
  onClick,
}: {
  iconId: string;
  title: string;
  actionLabel: string;
  actionAriaLabel?: string;
  onClick: () => void;
}) {
  return (
    <article className="models-provider-card">
      <div className="models-provider-card-head">
        <span className="models-provider-icon-box"><ProviderIcon id={iconId} size={24} /></span>
        <div className="models-provider-card-text">
          <div className="models-provider-card-name">{title}</div>
        </div>
      </div>
      <div className="models-provider-card-actions">
        <ConfigButton
          className="models-provider-card-action"
          onClick={onClick}
          aria-label={actionAriaLabel}
        >
          {actionLabel}
        </ConfigButton>
      </div>
    </article>
  );
}

export interface AddModelServiceProps {
  state: AddFlowState;
  oauthProviders: readonly OAuthProvider[];
  apiKeyProviders: readonly ApiKeyProvider[];
  providerNames: Record<string, string>;
  connectedIds: readonly string[];
  existingProviders?: readonly ExistingProviderInfo[];
  locale: string;
  embeddedEmpty?: boolean;
  /** Provider lists are still loading; show a placeholder instead of an empty grid. */
  loading?: boolean;
  onBack: () => void;
  onSegment: (segment: AddFlowSegment) => void;
  onQueryChange: (query: string) => void;
  onRegionPreferenceChange: (preference: ProviderRegionPreference) => void;
  onOpenAll: () => void;
  onSelectAuth: (providerId: string, providerName: string, authType: "oauth" | "apikey") => void;
  onConnected: (providerId: string, providerName: string, authType?: AddFlowAuthType) => void;
  onManageProvider: (providerId: string) => void;
  onOpenAdvanced: () => void;
  onStartUsing: () => void;
  onViewProvider: (providerId: string) => void;
  onAddModelsManually: (providerId: string) => void;
  onRetrySetup: () => void;
  onScrollTop: (scrollTop: number) => void;
}

export function AddModelService({
  state,
  oauthProviders,
  apiKeyProviders,
  providerNames,
  connectedIds,
  existingProviders = [],
  locale,
  embeddedEmpty = false,
  loading = false,
  onBack,
  onSegment,
  onQueryChange,
  onRegionPreferenceChange,
  onOpenAll,
  onSelectAuth,
  onConnected,
  onManageProvider,
  onOpenAdvanced,
  onStartUsing,
  onViewProvider,
  onAddModelsManually,
  onRetrySetup,
  onScrollTop,
}: AddModelServiceProps) {
  const { t } = useI18n();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const restoredScrollRef = useRef(false);

  const source = useMemo(() => ({ oauthProviders, apiKeyProviders, providerNames }), [
    oauthProviders,
    apiKeyProviders,
    providerNames,
  ]);
  const view = useMemo(() => buildProviderCatalogView(source, {
    preference: state.regionPreference,
    locale,
    connectedIds,
    includeConnectedInTiers: true,
    query: state.step === "choose" ? state.query : "",
    translate: t,
  }), [source, state.regionPreference, locale, connectedIds, state.step, state.query, t]);

  useEffect(() => {
    headingRef.current?.focus();
  }, [state.step, state.segment]);

  useLayoutEffect(() => {
    if (restoredScrollRef.current) return;
    restoredScrollRef.current = true;
    if (scrollRef.current) scrollRef.current.scrollTop = state.scrollTop;
  }, []);

  const renderGroup = (key: ProviderSearchGroupKey, cards: readonly ProviderCard[], idPrefix: string) => (
    cards.length === 0 ? null : (
      <section key={`${idPrefix}-${key}`} className="models-search-group" aria-labelledby={`${idPrefix}-${key}`}>
        <h3 id={`${idPrefix}-${key}`} className="models-search-group-title">
          {t(SEARCH_GROUP_LABEL_KEYS[key])}
        </h3>
        <div className="models-catalog-grid">
          {cards.map((card) => (
            <ProviderCatalogCard
              key={card.id}
              card={card}
              onChooseAuth={onSelectAuth}
              onManage={onManageProvider}
            />
          ))}
        </div>
      </section>
    )
  );

  const renderCardSection = (
    id: string,
    titleKey: MessageKey,
    cards: readonly ProviderCard[],
    trailing?: ReactNode,
  ) => (
    cards.length === 0 && !trailing ? null : (
      <section className="models-search-group" aria-labelledby={id}>
        <h3 id={id} className="models-search-group-title">{t(titleKey)}</h3>
        <div className="models-catalog-grid">
          {cards.map((card) => (
            <ProviderCatalogCard
              key={card.id}
              card={card}
              onChooseAuth={onSelectAuth}
              onManage={onManageProvider}
            />
          ))}
          {trailing}
        </div>
      </section>
    )
  );

  const renderRecommended = () => {
    const searching = state.query.trim().length > 0;
    if (searching) return renderSearchResults();
    const common = view.more.filter((card) => card.tier === "common");
    const rest = view.more.filter((card) => card.tier !== "common");
    const visibleRest = state.showAll ? rest : rest.slice(0, ALL_PREVIEW_SIZE);
    const trailing = !state.showAll && rest.length > ALL_PREVIEW_SIZE ? (
      <button type="button" className="models-more-card" onClick={onOpenAll}>
        <span className="models-more-card-plus" aria-hidden="true">＋</span>
        <span>{t("models.setup.showAllServices")}</span>
      </button>
    ) : null;
    return (
      <div className="models-add-choose-content">
        {renderCardSection(
          "models-section-recommended",
          "models.setup.sectionRecommended",
          view.recommended,
        )}
        {renderCardSection(
          "models-section-common",
          "models.setup.sectionCommon",
          common,
        )}
        {renderCardSection(
          "models-section-all",
          "models.setup.sectionAll",
          visibleRest,
          trailing,
        )}
      </div>
    );
  };

  const renderSearchResults = () => {
    const query = state.query;
    const searching = query.trim().length > 0;
    const localMatch = searching && matchesLocalProviderSearch(query);
    const customMatch = searching && matchesCustomProviderSearch(query);
    const providerGroups = searching ? view.search : [];
    const hasResults = providerGroups.length > 0 || localMatch || customMatch;
    return (
      <div className="models-add-choose-content">
        {providerGroups.map((group) => renderGroup(group.key, group.cards, "models-all-group"))}
        {localMatch && (
          <section className="models-search-group" aria-labelledby="models-search-local">
            <h3 id="models-search-local" className="models-search-group-title">
              {t("models.setup.groupLocal")}
            </h3>
            <div className="models-catalog-grid">
              <SpecialSearchCard
                iconId="ollama"
                title={t("models.setup.localPlaceholderTitle")}
                actionLabel={t("models.setup.openLocal")}
                onClick={() => onSegment("local")}
              />
            </div>
          </section>
        )}
        {customMatch && (
          <section className="models-search-group" aria-labelledby="models-search-custom">
            <h3 id="models-search-custom" className="models-search-group-title">
              {t("models.setup.groupCustom")}
            </h3>
            <div className="models-catalog-grid">
              <SpecialSearchCard
                iconId="custom-endpoint"
                title={t("models.setup.customPlaceholderTitle")}
                actionLabel={t("models.setup.openCustom")}
                onClick={() => onSegment("custom")}
              />
            </div>
          </section>
        )}
        {searching && !hasResults && (
          <p className="models-search-empty">{t("models.setup.noSearchResults")}</p>
        )}
      </div>
    );
  };

  const renderChoose = () => {
    return (
      <>
        {state.segment === "recommended" && loading && !state.query.trim() ? (
          <div className="models-add-loading" role="status" aria-live="polite">
            <span>{t("i18n.loading")}</span>
            <div className="models-skeleton-grid" aria-hidden="true">
              {[0, 1, 2, 3].map((index) => (
                <div key={index} className="models-skeleton-card">
                  <span className="models-skeleton-icon" />
                  <span className="models-skeleton-line is-title" />
                  <span className="models-skeleton-line" />
                </div>
              ))}
            </div>
          </div>
        ) : null}
        {state.segment === "recommended" && !(loading && !state.query.trim()) && renderRecommended()}
        {state.segment === "local" && (
          <LocalProvidersPanel
            query={state.query}
            connectedProviderIds={connectedIds}
            existingProviders={existingProviders}
            onConnected={(result) => onConnected(result.providerId, result.providerName, "local")}
            onOpenProvider={onManageProvider}
            onOpenAdvanced={onOpenAdvanced}
          />
        )}
        {state.segment === "custom" && (
          <CustomEndpointPanel
            query={state.query}
            existingProviders={existingProviders}
            onConnected={(result) => onConnected(result.providerId, result.providerName, "custom")}
            onOpenAdvanced={onOpenAdvanced}
          />
        )}
      </>
    );
  };

  const renderAuth = () => {
    const selection = state.selection;
    if (!selection) {
      return (
        <div className="models-add-placeholder">
          <ConfigButton onClick={onBack}>{t("models.setup.back")}</ConfigButton>
        </div>
      );
    }
    if (selection.authType === "oauth") {
      const provider = oauthProviders.find((entry) => entry.id === selection.providerId) ?? {
        id: selection.providerId,
        name: selection.providerName,
        usesCallbackServer: false,
        loggedIn: false,
      };
      return (
        <OAuthConnectStep
          provider={provider}
          onConnected={() => onConnected(selection.providerId, selection.providerName, "oauth")}
        />
      );
    }
    const provider = apiKeyProviders.find((entry) => entry.id === selection.providerId) ?? {
      id: selection.providerId,
      displayName: selection.providerName,
      configured: false,
      modelCount: 0,
    };
    return (
      <ApiKeyConnectStep
        provider={provider}
        onConnected={() => onConnected(selection.providerId, selection.providerName, "apikey")}
      />
    );
  };

  const renderConnecting = () => {
    const providerName = state.selection?.providerName ?? state.summary?.providerName ?? "";
    return (
      <div className="models-add-status" role="status" aria-live="polite" aria-busy="true">
        <span className="models-add-spinner" aria-hidden="true" />
        {providerName && <h2 className="models-add-status-title">{providerName}</h2>}
        <p className="models-add-status-body">{t("models.setup.connecting")}</p>
      </div>
    );
  };

  const renderDone = () => {
    const summary = state.summary;
    if (!summary) return null;
    const actions = modelSetupSummaryActions(summary);
    const defaultModelName = summary.defaultModel
      ? `${summary.defaultModel.provider}/${summary.defaultModel.modelId}`
      : "";
    return (
      <div className="models-add-summary" role="status" aria-live="polite">
        <div className="models-add-summary-header">
          <span className="models-provider-icon-box"><ProviderIcon id={summary.providerId} size={24} /></span>
          <h2 className="models-add-summary-title">
            {t("models.setup.connectedTitle", { provider: summary.providerName })}
          </h2>
        </div>
        <p className="models-add-summary-meta">
          {t("models.setup.summaryCounts", {
            enabled: summary.enabledCount,
            discovered: summary.discoveredCount,
          })}
        </p>
        {summary.enabledScopeAdjusted && (
          <p className="models-add-summary-note">{t("models.setup.enabledProvider")}</p>
        )}
        {summary.defaultModel && (
          <div className="models-add-summary-default">
            <div>
              <p className="models-add-summary-default-label">
                {t(
                  summary.defaultModel.autoSet ? "models.setup.defaultSet" : "models.setup.currentDefault",
                  { model: defaultModelName },
                )}
              </p>
              {summary.defaultModel.autoSet && (
                <p className="models-add-summary-note">{t("models.setup.defaultSetHint")}</p>
              )}
            </div>
            {actions.changeDefault.available && (
              <ConfigButton size="small" onClick={() => onViewProvider(summary.providerId)}>
                {t(actions.changeDefault.labelKey)}
              </ConfigButton>
            )}
          </div>
        )}
        {summary.discoveryWarning && (
          <div role="alert" className="models-add-alert is-warning">
            <p>{t("models.setup.discoveryFailed")}</p>
            <div className="models-add-alert-actions">
              {actions.retryDiscovery.available && (
                <ConfigButton size="small" onClick={onRetrySetup}>
                  {t(actions.retryDiscovery.labelKey)}
                </ConfigButton>
              )}
              {actions.addModelsManually.available && (
                <ConfigButton size="small" onClick={() => onAddModelsManually(summary.providerId)}>
                  {t(actions.addModelsManually.labelKey)}
                </ConfigButton>
              )}
            </div>
          </div>
        )}
        {!summary.discoveryWarning && actions.addModelsManually.available && (
          <div className="models-add-summary-extra">
            <ConfigButton size="small" onClick={() => onAddModelsManually(summary.providerId)}>
              {t(actions.addModelsManually.labelKey)}
            </ConfigButton>
          </div>
        )}
        <div className="models-add-actions">
          <ConfigButton variant="primary" onClick={onStartUsing}>
            {t(actions.startUsing.labelKey)}
          </ConfigButton>
          <ConfigButton onClick={() => onViewProvider(summary.providerId)}>
            {t(actions.viewModels.labelKey)}
          </ConfigButton>
        </div>
      </div>
    );
  };

  const renderError = () => {
    const providerName = state.selection?.providerName ?? state.summary?.providerName ?? "";
    return (
      <div className="models-add-status" role="alert">
        {providerName && <h2 className="models-add-status-title">{providerName}</h2>}
        <p className="models-add-alert is-error">{state.error}</p>
        <p className="models-add-summary-note">{t("models.setup.errorHint")}</p>
        <div className="models-add-actions">
          <ConfigButton variant="primary" onClick={onRetrySetup}>
            {t("models.setup.retrySetup")}
          </ConfigButton>
          <ConfigButton onClick={onBack}>{t("models.setup.back")}</ConfigButton>
        </div>
      </div>
    );
  };

  const showBack = !(embeddedEmpty && state.step === "choose");
  const topTitle = t("models.setup.title");

  return (
    <div className="models-add-root" aria-busy={state.step === "connecting" || undefined}>
      <div className="models-topbar models-add-topbar">
        {showBack && (
          <button type="button" className="models-topbar-back" onClick={onBack}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m15 18-6-6 6-6" />
            </svg>
            <span>{t("models.setup.back")}</span>
          </button>
        )}
        <h2 ref={headingRef} tabIndex={-1} className="models-topbar-title">{topTitle}</h2>
        {state.step === "choose" && state.segment === "recommended" && (
          <div className="models-topbar-controls">
            <ModelRegionSelect
              value={state.regionPreference}
              onChange={onRegionPreferenceChange}
            />
          </div>
        )}
      </div>
      {state.step === "choose" && (
        <div className="models-add-toolbar">
          <div className="models-add-segments">
            <ConfigScopeSwitch
              value={state.segment}
              options={SEGMENTS.map((segment) => ({
                value: segment,
                label: t(SEGMENT_LABEL_KEYS[segment]),
              }))}
              label={t("models.setup.segmentsLabel")}
              onChange={(segment) => onSegment(segment as AddFlowSegment)}
            />
          </div>
          {state.segment === "recommended" && (
            <div className="models-add-search-row">
              <input
                ref={searchRef}
                type="search"
                className="models-add-search"
                value={state.query}
                onChange={(event) => onQueryChange(event.target.value)}
                placeholder={t("models.setup.searchPlaceholder")}
                aria-label={t("models.setup.searchPlaceholder")}
              />
            </div>
          )}
        </div>
      )}
      <div
        ref={scrollRef}
        className="models-add-body"
        onScroll={(event) => onScrollTop(event.currentTarget.scrollTop)}
      >
        {state.step === "choose" && renderChoose()}
        {state.step === "auth" && renderAuth()}
        {state.step === "connecting" && renderConnecting()}
        {state.step === "done" && renderDone()}
        {state.step === "error" && renderError()}
      </div>
    </div>
  );
}
