"use client";

import { useI18n } from "@/hooks/useI18n";
import {
  isProviderRegionPreference,
  type ProviderRegionPreference,
} from "@/lib/provider-catalog";

/** Explicit region preference selector; `auto` only follows the interface language. */
export function ModelRegionSelect({
  value,
  onChange,
}: {
  value: ProviderRegionPreference;
  onChange: (value: ProviderRegionPreference) => void;
}) {
  const { t } = useI18n();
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
    </label>
  );
}
