"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { modelsResponseHasNoModels } from "@/lib/model-onboarding";

/** 无可用模型时的提示与唯一入口；点击只打开现有 Settings › Models。 */
export function ModelOnboarding({ onOpenModels }: { onOpenModels: () => void }) {
  const { t } = useI18n();
  return (
    <section className="model-onboarding" aria-labelledby="model-onboarding-title">
      <h2 id="model-onboarding-title" className="model-onboarding-title">
        {t("modelOnboarding.title")}
      </h2>
      <p className="model-onboarding-description">{t("modelOnboarding.description")}</p>
      <button type="button" className="model-onboarding-action" onClick={onOpenModels}>
        {t("modelOnboarding.action")}
      </button>
    </section>
  );
}

/**
 * 无项目占位页的可用模型检查：请求 `/api/models`，只有成功返回空 `modelList`
 * 且没有 `modelError` 时才返回 true；加载中或失败都保持 false。
 */
export function useNoModelsAvailable(enabled: boolean, refreshKey: number): boolean {
  const [noModels, setNoModels] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setNoModels(false);
      return;
    }
    const controller = new AbortController();
    fetch("/api/models", { signal: controller.signal })
      .then((response) => (response.ok ? response.json() as Promise<unknown> : null))
      .then((data) => {
        if (!controller.signal.aborted) {
          setNoModels(modelsResponseHasNoModels(data as { modelList?: unknown; modelError?: string } | null));
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setNoModels(false);
      });
    return () => controller.abort();
  }, [enabled, refreshKey]);
  return enabled && noModels;
}
