"use client";

import { useMemo } from "react";
import { createStoredChoice } from "@/lib/stored-choice";
import {
  NOTIFICATION_PREFERENCE_KEYS,
  parseStoredSwitch,
  type NotificationPreferences,
  type StoredSwitch,
} from "@/lib/notification-preferences";

function createSwitch(key: string) {
  return createStoredChoice<StoredSwitch>({
    key,
    fallback: "true",
    parse: (raw) => parseStoredSwitch(raw),
  });
}

const switches = {
  enabled: createSwitch(NOTIFICATION_PREFERENCE_KEYS.enabled),
  turnComplete: createSwitch(NOTIFICATION_PREFERENCE_KEYS.turnComplete),
  needsInput: createSwitch(NOTIFICATION_PREFERENCE_KEYS.needsInput),
};

export function setNotificationPreference(key: keyof NotificationPreferences, on: boolean): void {
  switches[key].set(on ? "true" : "false");
}

/** The switches as stored, outside a render. */
export function getNotificationPreferences(): NotificationPreferences {
  return {
    enabled: switches.enabled.get() === "true",
    turnComplete: switches.turnComplete.get() === "true",
    needsInput: switches.needsInput.get() === "true",
  };
}

/** This browser's notification switches, shared by every component and tab. */
export function useNotificationPreferences(): NotificationPreferences {
  const enabled = switches.enabled.use() === "true";
  const turnComplete = switches.turnComplete.use() === "true";
  const needsInput = switches.needsInput.use() === "true";
  return useMemo(() => ({ enabled, turnComplete, needsInput }), [enabled, turnComplete, needsInput]);
}
