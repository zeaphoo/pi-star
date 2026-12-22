"use client";

import { useI18n } from "@/hooks/useI18n";
import type { MessageKey } from "@/lib/i18n/types";
import {
  isProviderRegionPreference,
  resolveProviderRegion,
  type ProviderRegion,
  type ProviderRegionPreference,
} from "@/lib/provider-catalog";

const REGION_LABEL_KEYS: Record<ProviderRegion, MessageKey> = {
  cn: "models.overview.regionCn",
  intl: "models.overview.regionIntl",
};

/** Explicit region preference selector; `auto` only follows the interface language. */
export function ModelRegionSelect({
  value,
  onChange,
  showEffective = true,
}: {
  value: ProviderRegionPreference;
  onChange: (value: ProviderRegionPreference) => void;
  showEffective?: boolean;
}) {
  const { t, locale } = useI18n();
  const effective = resolveProviderRegion(value, locale);
  return (
    <label className="models-region-select">
      <span className="models-region-label">{t("models.overview.region")}</span>
      <select
        value={value}
        onChange={(event) => {
          if (isProviderRegionPreference(event.target.value)) onChange(event.target.value);
        }}
      >
        <option value="auto">{t("models.overview.regionAuto")}</option>
        <option value="cn">{t("models.overview.regionCn")}</option>
        <option value="intl">{t("models.overview.regionIntl")}</option>
      </select>
      {value === "auto" && showEffective && (
        <span className="models-region-effective">
          {t("models.overview.effectiveRegion", { region: t(REGION_LABEL_KEYS[effective]) })}
        </span>
      )}
    </label>
  );
}
