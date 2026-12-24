/**
 * Which browser page notifications this browser wants (#2165). Kept per
 * browser, as the completion sound is: page notifications check these before
 * any permission prompt. Every switch is on until turned off.
 */

/** The two kinds of notification: a run finished, or a run waits on a dialog. */
export type NotificationKind = "turnComplete" | "needsInput";

export interface NotificationPreferences {
  /** The master switch: off, no page notification shows and no permission is requested. */
  enabled: boolean;
  turnComplete: boolean;
  needsInput: boolean;
}

export const NOTIFICATION_PREFERENCE_KEYS = {
  enabled: "pi-star:browser-notifications",
  turnComplete: "pi-star:notify-turn-complete",
  needsInput: "pi-star:notify-needs-input",
} as const satisfies Record<keyof NotificationPreferences, string>;

/** Stored as "true" / "false"; anything but "false" (nothing stored, too) reads as on. */
export type StoredSwitch = "true" | "false";

export function parseStoredSwitch(raw: string | null): StoredSwitch {
  return raw === "false" ? "false" : "true";
}

/** Whether a page notification of `kind` may show. */
export function notificationAllowed(preferences: NotificationPreferences, kind: NotificationKind): boolean {
  return preferences.enabled && preferences[kind];
}
