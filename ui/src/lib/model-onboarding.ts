/**
 * 模型引导的纯显示判定。可用模型以 `/api/models` 成功返回的 `modelList` 为准；
 * 加载中、请求失败、模型错误或目录缺失都不能当成“没有模型”。
 */
export interface ModelAvailabilityState {
  modelsListed: boolean;
  modelCount: number;
  modelError?: string | null;
  missingCwd?: string | null;
}

export type NewSessionModelView = "composer" | "onboarding" | "checking";

/** 是否存在需要显示模型配置引导的无可用模型状态。 */
export function showsModelOnboarding(state: ModelAvailabilityState): boolean {
  if (state.modelError || state.missingCwd) return false;
  if (!state.modelsListed) return false;
  return state.modelCount === 0;
}

/**
 * 空新会话页在模型列表返回前隐藏输入框，确认无模型时显示引导；
 * 已有模型或存在错误/目录缺失时保留原有输入框。
 */
export function newSessionModelView(
  state: ModelAvailabilityState & { isEmptyNew: boolean; canOpenSettings: boolean },
): NewSessionModelView {
  if (!state.isEmptyNew) return "composer";
  if (state.canOpenSettings && showsModelOnboarding(state)) return "onboarding";
  if (state.modelsListed || state.modelError || state.missingCwd) return "composer";
  return "checking";
}

/** `/api/models` 响应是否代表“成功返回且没有任何可用模型”。 */
export function modelsResponseHasNoModels(
  data: { modelList?: unknown; modelError?: string | null } | null | undefined,
): boolean {
  if (!data || data.modelError) return false;
  return Array.isArray(data.modelList) && data.modelList.length === 0;
}
