/**
 * pi's reasoning levels, shared by the composer's selector and the Settings
 * default. The ids are sent to the backend and stored in settings.json; only
 * their titles and descriptions are localized.
 */

import type { MessageKey } from "@/lib/i18n/types";
export const THINKING_LEVEL_IDS = ["auto", "off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevelId = typeof THINKING_LEVEL_IDS[number];

/** Levels a session can be pinned to. "auto" means "follow the saved default". */
export const CONCRETE_THINKING_LEVEL_IDS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ConcreteThinkingLevelId = typeof CONCRETE_THINKING_LEVEL_IDS[number];

/** pi's own fallback when settings.json has no defaultThinkingLevel. */
export const DEFAULT_THINKING_LEVEL: ConcreteThinkingLevelId = "medium";

export const THINKING_LEVEL_LABEL_KEYS: Record<ThinkingLevelId, MessageKey> = {
  auto: "chat.thinkingLevelAuto",
  off: "chat.thinkingLevelOff",
  minimal: "chat.thinkingLevelMinimal",
  low: "chat.thinkingLevelLow",
  medium: "chat.thinkingLevelMedium",
  high: "chat.thinkingLevelHigh",
  xhigh: "chat.thinkingLevelXhigh",
  max: "chat.thinkingLevelMax",
};

export const THINKING_LEVEL_DESC_KEYS: Record<ThinkingLevelId, MessageKey> = {
  auto: "chat.thinkingUseDefault",
  off: "chat.thinkingOff",
  minimal: "chat.thinkingMinimal",
  low: "chat.thinkingLow",
  medium: "chat.thinkingMedium",
  high: "chat.thinkingHigh",
  xhigh: "chat.thinkingXhigh",
  max: "chat.thinkingMax",
};

export function isConcreteThinkingLevel(value: unknown): value is ConcreteThinkingLevelId {
  return typeof value === "string" && (CONCRETE_THINKING_LEVEL_IDS as readonly string[]).includes(value);
}

/**
 * The level pi runs `level` at on a model offering `supported` (its
 * getSupportedThinkingLevels): the level itself, else the nearest one above, else
 * the nearest below. pi-ai's clampThinkingLevel, which takes the model itself.
 */
export function clampThinkingLevel(level: ConcreteThinkingLevelId, supported: readonly string[]): ConcreteThinkingLevelId {
  if (supported.includes(level)) return level;
  const index = CONCRETE_THINKING_LEVEL_IDS.indexOf(level);
  return CONCRETE_THINKING_LEVEL_IDS.slice(index + 1).find((candidate) => supported.includes(candidate))
    ?? CONCRETE_THINKING_LEVEL_IDS.slice(0, index).findLast((candidate) => supported.includes(candidate))
    ?? "off";
}

/**
 * The rows the composer's reasoning menu offers. "auto" means "no pin: use the
 * default when the session starts", which only exists before one starts — a
 * session's file records a concrete level, so the row is hidden afterwards.
 * `available` narrows the concrete levels to what the model supports.
 */
export function offeredThinkingLevels(
  available: readonly string[] | null | undefined,
  allowAuto: boolean,
): ThinkingLevelId[] {
  return THINKING_LEVEL_IDS.filter((level) => {
    if (level === "auto") return allowAuto;
    return !available || available.includes(level);
  });
}
