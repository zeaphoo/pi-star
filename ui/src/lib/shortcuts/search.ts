/**
 * Pure search over shortcut commands. Matches the localized label, English
 * aliases/keywords, raw chords and platform keycaps.
 */

import { CATEGORY_ORDER } from "./registry";
import type { CommandDefinition } from "./types";

export interface SearchableCommand {
  command: CommandDefinition;
  label: string;
  chords: string[];
  keycaps: string[];
  locked: boolean;
  available: boolean;
}

export function matchesShortcutQuery(item: SearchableCommand, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;
  const haystacks = [
    item.label,
    item.command.id,
    ...item.command.keywords,
    ...item.chords,
    ...item.keycaps,
  ];
  return haystacks.some((value) => value.toLowerCase().includes(query));
}

export function filterShortcutCommands<T extends SearchableCommand>(
  items: readonly T[],
  query: string,
): T[] {
  const filtered = items.filter((item) => matchesShortcutQuery(item, query));
  return sortShortcutCommands(filtered);
}

export function sortShortcutCommands<T extends SearchableCommand>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const category = CATEGORY_ORDER.indexOf(a.command.category) - CATEGORY_ORDER.indexOf(b.command.category);
    if (category !== 0) return category;
    return a.label.localeCompare(b.label);
  });
}

export function groupByCategory<T extends SearchableCommand>(
  items: readonly T[],
): Array<{ category: T["command"]["category"]; items: T[] }> {
  const groups: Array<{ category: T["command"]["category"]; items: T[] }> = [];
  for (const item of sortShortcutCommands(items)) {
    const last = groups.at(-1);
    if (last && last.category === item.command.category) last.items.push(item);
    else groups.push({ category: item.command.category, items: [item] });
  }
  return groups;
}
