"use client";

import type { Ref } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { MessageKey } from "@/lib/i18n/types";
import type { ModelOverviewView, OverviewAccessType, OverviewService, OverviewServiceStatus } from "@/lib/model-overview";
import type { ProviderRegionPreference } from "@/lib/provider-catalog";
import type { EnabledModelsController } from "./EnabledModelsSection";
import { enabledModelsProviderToggle } from "./enabled-models-helpers";
import { ModelRegionSelect } from "./ModelRegionSelect";
import { ProviderIcon } from "./ProviderIcon";
import { ConfigButton, ConfigSwitch } from "./SettingsUi";

const ACCESS_TYPE_LABEL_KEYS: Record<OverviewAccessType, MessageKey> = {
  subscription: "models.overview.typeSubscription",
  apiKey: "models.overview.typeApiKey",
  local: "models.overview.typeLocal",
  custom: "models.overview.typeCustom",
};

const STATUS_LABEL_KEYS: Record<OverviewServiceStatus, MessageKey> = {
  available: "models.overview.statusAvailable",
  disabled: "models.overview.statusDisabled",
  unresolved: "models.overview.statusUnresolved",
};

function OverviewCard({
  service,
  controller,
  onManage,
}: {
  service: OverviewService;
  controller: EnabledModelsController;
  onManage: (providerId: string) => void;
}) {
  const { t } = useI18n();
  const providerView = controller.view?.providers.find((provider) => provider.id === service.id);
  const toggle = providerView
    ? enabledModelsProviderToggle(controller.view, providerView)
    : { checked: false, blocked: true, reason: null };
  const pending = controller.pending === `provider:${service.id}`;
  const switchDisabled = !providerView || toggle.blocked || controller.pending !== null;

  return (
    <article className="models-overview-card" data-provider-id={service.id}>
      <div className="models-overview-card-head">
        <span className="models-provider-icon-box"><ProviderIcon id={service.id} size={24} /></span>
        <div className="models-overview-card-main">
          <div className="models-overview-card-name">{service.name}</div>
          <div className="models-overview-card-tags">
            <span className="models-tag models-tag-access">{t(ACCESS_TYPE_LABEL_KEYS[service.accessType])}</span>
            <span className={`models-status is-${service.status}`}>{t(STATUS_LABEL_KEYS[service.status])}</span>
            {service.isDefault && (
              <span className="models-tag models-tag-default">
                {service.defaultModelId
                  ? t("models.overview.defaultModel", { model: service.defaultModelId })
                  : t("models.overview.defaultBadge")}
              </span>
            )}
          </div>
        </div>
      </div>
      <div className="models-overview-card-meta">
        <span className="models-overview-card-count">
          {t("models.overview.modelsCount", { enabled: service.enabledCount, total: service.totalCount })}
        </span>
      </div>
      <div className="models-overview-card-actions">
        <div className="models-overview-switch-row">
          <ConfigSwitch
            checked={toggle.checked}
            loading={pending}
            disabled={switchDisabled}
            label={t("models.enabledProviderToggle", { provider: service.name })}
            onChange={(checked) => controller.setProvider(service.id, checked)}
          />
        </div>
        <ConfigButton size="small" onClick={() => onManage(service.id)}>
          {t("models.overview.manage")}
        </ConfigButton>
      </div>
    </article>
  );
}

export interface ModelsOverviewProps {
  overview: ModelOverviewView;
  loading: boolean;
  loadError?: string | null;
  enabledModels: EnabledModelsController;
  regionPreference: ProviderRegionPreference;
  onRegionPreferenceChange: (preference: ProviderRegionPreference) => void;
  onAddService: () => void;
  onOpenAdvanced: () => void;
  onManageProvider: (providerId: string) => void;
  addButtonRef?: Ref<HTMLButtonElement>;
}

export function ModelsOverview({
  overview,
  loading,
  loadError,
  enabledModels,
  regionPreference,
  onRegionPreferenceChange,
  onAddService,
  onOpenAdvanced,
  onManageProvider,
  addButtonRef,
}: ModelsOverviewProps) {
  const { t } = useI18n();
  return (
    <div className="models-overview-root">
      <div className="models-overview-header">
        <h2 className="models-overview-heading">{t("models.overview.heading")}</h2>
        <div className="models-overview-controls">
          <ModelRegionSelect value={regionPreference} onChange={onRegionPreferenceChange} />
          <ConfigButton onClick={onOpenAdvanced}>{t("models.overview.advancedEdit")}</ConfigButton>
          <ConfigButton ref={addButtonRef} variant="primary" onClick={onAddService}>{t("models.overview.addService")}</ConfigButton>
        </div>
      </div>
      {loadError && (
        <div role="alert" className="models-add-alert is-error">
          {t("models.configUnreadable", { error: loadError })}
        </div>
      )}
      {enabledModels.failure && (
        <div role="alert" className="models-add-alert is-error">
          {enabledModels.failure.messageKey ? t(enabledModels.failure.messageKey) : enabledModels.failure.message}
        </div>
      )}
      {loading ? (
        <div className="models-overview-loading" role="status" aria-live="polite">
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
      ) : (
        <div className="models-overview-grid">
          {overview.services.map((service) => (
            <OverviewCard
              key={service.id}
              service={service}
              controller={enabledModels}
              onManage={onManageProvider}
            />
          ))}
        </div>
      )}
    </div>
  );
}
