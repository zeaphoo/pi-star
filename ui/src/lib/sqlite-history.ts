// The Query page's recent statements. Only a statement that actually ran is
// remembered, and the list survives closing and reopening the tab.

export const SQLITE_QUERY_HISTORY_LIMIT = 30;

export function normalizeSqliteQueryHistory(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const sql = entry.trim();
    if (!sql || seen.has(sql)) continue;
    seen.add(sql);
    out.push(sql);
    if (out.length >= SQLITE_QUERY_HISTORY_LIMIT) break;
  }
  return out;
}

export function pushSqliteQueryHistory(current: readonly string[], sql: string): string[] {
  const statement = sql.trim();
  if (!statement) return [...current];
  return [statement, ...current.filter((entry) => entry !== statement)]
    .slice(0, SQLITE_QUERY_HISTORY_LIMIT);
}

/** A single line for the history picker; the full SQL stays in the option's value. */
export function sqliteHistoryLabel(sql: string): string {
  const oneLine = sql.replace(/\s+/g, " ").trim();
  return oneLine.length > 90 ? `${oneLine.slice(0, 89)}…` : oneLine;
}

export function sqliteQueryHistoryKey(source: string): string {
  return `pi-star:sqlite-query-history:v1:${source}`;
}
