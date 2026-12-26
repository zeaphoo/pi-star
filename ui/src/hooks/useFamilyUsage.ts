import { useEffect, useMemo, useState } from "react";
import {
  buildFamilyUsage,
  type FamilyUsage,
  type SessionUsageSummary,
} from "@/lib/session-stats";

interface FamilyStatsState {
  byId: Record<string, SessionUsageSummary>;
}

/**
 * One shared source of truth for a session family's usage: the root plus every
 * sub-agent descendant. Read on demand (selection, family changes, agent
 * start/finish and root transcript updates), never continuously polled; a
 * failed read keeps the last good numbers instead of zeroing them.
 *
 * Without sub-agents the live session summary already carries the whole
 * family, so the root is overlaid from `fallbackRoot` and no repeat reads are
 * needed while a run streams. With sub-agents, `refreshKey` asks for one read
 * when the root's transcript advances (for example a child result lands).
 */
export function useFamilyUsage(
  rootId: string | null,
  subagentIds: readonly string[],
  runningSessionIds: ReadonlySet<string>,
  fallbackRoot?: SessionUsageSummary | null,
  refreshKey?: string,
): { bySession: Record<string, SessionUsageSummary>; family: FamilyUsage | null } {
  // Catalog order follows file mtime, so running children trade places as they
  // stream. The request key is order-free: a reorder is not a family change.
  const subagentsKey = [...subagentIds].sort().join(",");
  const hasSubagents = subagentIds.length > 0;
  const ids = useMemo(
    () => (rootId ? [rootId, ...[...subagentIds].sort()] : []),
    // subagentsKey captures subagentIds' content; avoid a new-array effect on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rootId, subagentsKey],
  );
  const idsKey = ids.join(",");
  const runningKey = hasSubagents
    ? ids.filter((id) => runningSessionIds.has(id)).join(",")
    : "";
  const refreshSignal = hasSubagents ? refreshKey ?? "" : "";
  const [state, setState] = useState<FamilyStatsState>({ byId: {} });

  useEffect(() => {
    if (!idsKey) {
      setState({ byId: {} });
      return;
    }
    const requested = idsKey.split(",");
    const controller = new AbortController();
    let inFlight = false;
    const load = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const res = await fetch("/api/sessions/stats", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: requested }),
          signal: controller.signal,
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = await res.json() as { stats?: Record<string, SessionUsageSummary> };
        if (controller.signal.aborted || !data.stats) return;
        // Keep every session's last good reading: a family gaining or losing a
        // child must not blank the rows that are still listed while the next
        // read is in flight.
        setState((previous) => ({ byId: { ...previous.byId, ...data.stats } }));
      } catch {
        /* best-effort: keep the last known numbers */
      } finally {
        inFlight = false;
      }
    };
    void load();
    // No interval: reads follow actual family activity. Returning to the tab
    // catches up once after background time.
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
    };
  }, [idsKey, runningKey, refreshSignal]);

  const bySession = useMemo(() => {
    // Per-id cache, not per-key: the last good reading survives a family change
    // (a real new key shows its fallback root until the read answers).
    const base = { ...state.byId };
    if (rootId && fallbackRoot) {
      if (!hasSubagents) {
        // The live root summary is the whole family; keep catalog fields such
        // as model/thinkingLevel from the read but replace the stale counters.
        const live: SessionUsageSummary = { ...base[rootId], ...fallbackRoot };
        delete live.activeSpans;
        delete live.activeMs;
        base[rootId] = live;
      } else if (!base[rootId]) {
        base[rootId] = fallbackRoot;
      }
    }
    return base;
  }, [fallbackRoot, hasSubagents, rootId, state]);

  const family = useMemo(
    () => (rootId ? buildFamilyUsage(rootId, subagentIds, bySession) : null),
    // bySession changes only when the fetch state or fallback changes; subagentsKey
    // captures the id list content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rootId, subagentsKey, bySession],
  );

  return { bySession, family };
}
