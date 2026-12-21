"use client";

import { useI18n } from "@/hooks/useI18n";
import { useShortcuts } from "@/hooks/shortcuts-context";
import { COMMAND_BY_ID, type CommandId } from "@/lib/shortcuts";

/**
 * A small keycap badge shown on a control while the user holds the platform
 * primary modifier (the "hold ⌘/Ctrl" discoverability overlay). Nothing renders
 * otherwise, so the layout is unchanged.
 */
export function ShortcutBadge({ commandId }: { commandId: CommandId }) {
  const api = useShortcuts();
  if (!api.modHeld) return null;
  const keycap = api.keycap(commandId);
  if (!keycap) return null;
  return <kbd className="shortcut-inline-badge" aria-hidden="true">{keycap}</kbd>;
}

/**
 * A quiet line of contextual shortcut hints for an empty state or a view:
 * only commands that have a binding in the current mode are shown.
 */
export function ShortcutContextHint({ commandIds }: { commandIds: readonly CommandId[] }) {
  const api = useShortcuts();
  const { t } = useI18n();
  const parts = commandIds.flatMap((id) => {
    const keycap = api.keycap(id);
    return keycap ? [`${keycap} ${t(COMMAND_BY_ID[id].labelKey)}`] : [];
  });
  if (parts.length === 0) return null;
  return <div className="shortcut-context-hint">{parts.join(" · ")}</div>;
}
