import type { AgentMessage, AgentUsage, SessionContext, SessionEntry, SessionMessage } from "./types";

export interface SessionFileStats {
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolResults: number;
  totalMessages: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  cost: number;
}

export type ActiveSpan = readonly [number, number];

/** One session's totals for the agent switcher (POST /api/sessions/stats). */
export interface SessionUsageSummary {
  tokens: SessionFileStats["tokens"];
  cost: number;
  toolCalls: number;
  /** Estimated active time across all entries, as the stats popover shows it. */
  totalActiveMs: number;
  activeMs?: number;
  /** Merged active intervals; overlap across a family is merged, not added. */
  activeSpans?: ActiveSpan[];
  /** Recorded settings of this session's active branch, not its profile defaults. */
  model?: SessionContext["model"];
  thinkingLevel?: string;
}

/** Additive usage plus wall-clock activity for one agent or a family. */
export interface UsageMetrics {
  tokens: SessionFileStats["tokens"];
  cost: number;
  toolCalls: number;
  activeMs: number;
  activeSpans: ActiveSpan[];
}

/** Current session, its sub-agents and their combined family usage. */
export interface FamilyUsage {
  root: UsageMetrics | null;
  subagents: UsageMetrics | null;
  total: UsageMetrics | null;
  subagentCount: number;
}

function emptyTokens(): SessionFileStats["tokens"] {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
}

export function summaryActiveMs(summary: SessionUsageSummary | undefined): number {
  if (!summary) return 0;
  return summary.activeMs ?? summary.totalActiveMs ?? 0;
}

export function hasUsageSummary(summary: SessionUsageSummary | undefined): summary is SessionUsageSummary {
  if (!summary) return false;
  return summary.tokens.total > 0 || summaryActiveMs(summary) > 0 || summary.cost > 0 || summary.toolCalls > 0;
}

/** Merge overlapping or adjacent intervals, sorted by start. */
export function mergeActiveSpans(spans: readonly ActiveSpan[]): ActiveSpan[] {
  const sorted = spans
    .filter((span) => Number.isFinite(span[0]) && Number.isFinite(span[1]) && span[1] > span[0])
    .map((span) => [span[0], span[1]] as [number, number])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const span of sorted) {
    const last = merged[merged.length - 1];
    if (last && span[0] <= last[1]) {
      if (span[1] > last[1]) last[1] = span[1];
    } else {
      merged.push(span);
    }
  }
  return merged;
}

function spansOf(summary: SessionUsageSummary): ActiveSpan[] | null {
  if (Array.isArray(summary.activeSpans)) return summary.activeSpans;
  return null;
}

/** Additive metrics sum; active time is the union of the members' spans. */
export function sumUsageSummaries(summaries: readonly (SessionUsageSummary | undefined)[]): UsageMetrics | null {
  const listed = summaries.filter(hasUsageSummary);
  if (listed.length === 0) return null;
  const metrics: UsageMetrics = {
    tokens: emptyTokens(),
    cost: 0,
    toolCalls: 0,
    activeMs: 0,
    activeSpans: [],
  };
  const spans: ActiveSpan[] = [];
  let legacyActiveMs = 0;
  for (const item of listed) {
    metrics.tokens.input += item.tokens.input;
    metrics.tokens.output += item.tokens.output;
    metrics.tokens.cacheRead += item.tokens.cacheRead;
    metrics.tokens.cacheWrite += item.tokens.cacheWrite;
    metrics.tokens.total += item.tokens.total;
    metrics.cost += item.cost;
    metrics.toolCalls += item.toolCalls;
    const itemSpans = spansOf(item);
    if (itemSpans) spans.push(...itemSpans);
    else legacyActiveMs += summaryActiveMs(item);
  }
  metrics.activeSpans = mergeActiveSpans(spans);
  const mergedMs = metrics.activeSpans.reduce((total, span) => total + (span[1] - span[0]), 0);
  metrics.activeMs = mergedMs + legacyActiveMs;
  return metrics;
}

export function buildFamilyUsage(
  rootId: string,
  subagentIds: readonly string[],
  byId: Readonly<Record<string, SessionUsageSummary>>,
): FamilyUsage {
  const rootSummary = byId[rootId];
  const subagentSummaries = subagentIds.map((id) => byId[id]);
  return {
    root: rootSummary ? sumUsageSummaries([rootSummary]) : null,
    subagents: sumUsageSummaries(subagentSummaries),
    total: sumUsageSummaries([rootSummary, ...subagentSummaries]),
    subagentCount: subagentIds.length,
  };
}

function emptyStats(): SessionFileStats {
  return {
    userMessages: 0,
    assistantMessages: 0,
    toolCalls: 0,
    toolResults: 0,
    totalMessages: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
  };
}

function addUsage(stats: SessionFileStats, usage?: AgentUsage): void {
  if (!usage) return;
  stats.tokens.input += usage.input ?? 0;
  stats.tokens.output += usage.output ?? 0;
  stats.tokens.cacheRead += usage.cacheRead ?? 0;
  stats.tokens.cacheWrite += usage.cacheWrite ?? 0;
  stats.cost += usage.cost?.total ?? 0;
}

function addMessage(stats: SessionFileStats, message: SessionMessage): void {
  // Like the SDK, every message entry counts toward the total, including the
  // transcript system messages that hold the prompt and tool loadout.
  stats.totalMessages += 1;
  if (message.role === "user") {
    stats.userMessages += 1;
  } else if (message.role === "toolResult") {
    stats.toolResults += 1;
    addUsage(stats, message.usage);
  } else if (message.role === "assistant") {
    stats.assistantMessages += 1;
    if (Array.isArray(message.content)) {
      stats.toolCalls += message.content.filter((c) => c.type === "toolCall").length;
    }
    addUsage(stats, message.usage);
  }
}

function finishStats(stats: SessionFileStats): SessionFileStats {
  stats.tokens.total = stats.tokens.input + stats.tokens.output + stats.tokens.cacheRead + stats.tokens.cacheWrite;
  return stats;
}

function computeMessageStats(messages: AgentMessage[]): SessionFileStats {
  const stats = emptyStats();
  for (const message of messages) {
    if (message.role !== "custom") addMessage(stats, message);
  }
  return finishStats(stats);
}

export function mergeSessionStats(
  fileStats: SessionFileStats | undefined,
  loadedMessages: AgentMessage[],
  currentMessages: AgentMessage[],
): SessionFileStats {
  const current = computeMessageStats(currentMessages);
  if (!fileStats) return current;

  const loaded = computeMessageStats(loadedMessages);
  const delta = (now: number, before: number) => Math.max(0, now - before);
  const tokens = {
    input: fileStats.tokens.input + delta(current.tokens.input, loaded.tokens.input),
    output: fileStats.tokens.output + delta(current.tokens.output, loaded.tokens.output),
    cacheRead: fileStats.tokens.cacheRead + delta(current.tokens.cacheRead, loaded.tokens.cacheRead),
    cacheWrite: fileStats.tokens.cacheWrite + delta(current.tokens.cacheWrite, loaded.tokens.cacheWrite),
    total: 0,
  };
  tokens.total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
  return {
    userMessages: fileStats.userMessages + delta(current.userMessages, loaded.userMessages),
    assistantMessages: fileStats.assistantMessages + delta(current.assistantMessages, loaded.assistantMessages),
    toolCalls: fileStats.toolCalls + delta(current.toolCalls, loaded.toolCalls),
    toolResults: fileStats.toolResults + delta(current.toolResults, loaded.toolResults),
    totalMessages: fileStats.totalMessages + delta(current.totalMessages, loaded.totalMessages),
    tokens,
    cost: fileStats.cost + delta(current.cost, loaded.cost),
  };
}

/**
 * Aggregate usage across ALL entries in a session file.
 *
 * Mirrors the SDK's `AgentSession.getSessionStats()`: besides assistant
 * (and tool-result) messages, this also counts usage recorded on compaction,
 * branch-summary and `usage` entries (prompt-cache warming, which is billed
 * but never enters model context). Compaction only appends a summary entry — the
 * summarized history stays in the file — so these totals grow monotonically
 * for the life of the session. Totals computed over the active context alone
 * (the compaction-aware message list) shrink whenever old history is
 * summarized away, which is what made the UI token/cost counters appear to be
 * reset after compaction.
 */
export function computeSessionStats(entries: SessionEntry[]): SessionFileStats {
  const stats = emptyStats();

  for (const entry of entries) {
    if (entry.type === "compaction" || entry.type === "branch_summary" || entry.type === "usage") {
      addUsage(stats, entry.usage);
      continue;
    }
    if (entry.type !== "message") continue;
    addMessage(stats, entry.message);
  }

  return finishStats(stats);
}
