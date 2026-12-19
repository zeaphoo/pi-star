import { useEffect, useMemo, useState } from "react";
import {
  buildFamilyUsage,
  type FamilyUsage,
  type SessionUsageSummary,
} from "@/lib/session-stats";

export const FAMILY_STATS_POLL_MS = 3000;

interface FamilyStatsState {
  key: string;
  byId: Record<string, SessionUsageSummary>;
}

/**
 * One shared source of truth for a session family's usage: the root plus every
 * sub-agent descendant. Polled while any member runs, on a visible page, one
 * request at a time; a failed read keeps the last good numbers instead of
 * zeroing them.
 */
export function useFamilyUsage(
  rootId: string | null,
  subagentIds: readonly string[],
  runningSessionIds: ReadonlySet<string>,
  fallbackRoot?: SessionUsageSummary | null,
): { bySession: Record<string, SessionUsageSummary>; family: FamilyUsage | null } {
  const subagentsKey = subagentIds.join(",");
  const ids = useMemo(
    () => (rootId ? [rootId, ...subagentIds] : []),
    // subagentsKey captures subagentIds' content; avoid a new-array effect on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rootId, subagentsKey],
  );
  const idsKey = ids.join(",");
  const runningKey = ids.filter((id) => runningSessionIds.has(id)).join(",");
  const [state, setState] = useState<FamilyStatsState>({ key: "", byId: {} });

  useEffect(() => {
    if (!idsKey) {
      setState({ key: "", byId: {} });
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
        setState((previous) => {
          const base = previous.key === idsKey ? previous.byId : {};
          return { key: idsKey, byId: { ...base, ...data.stats } };
        });
      } catch {
        /* best-effort: keep the last known numbers */
      } finally {
        inFlight = false;
      }
    };
    void load();
    if (!runningKey) return () => controller.abort();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, FAMILY_STATS_POLL_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [idsKey, runningKey]);

  const bySession = useMemo(() => {
    const base = state.key === idsKey ? state.byId : {};
    if (rootId && !base[rootId] && fallbackRoot) {
      return { ...base, [rootId]: fallbackRoot };
    }
    return base;
  }, [fallbackRoot, idsKey, rootId, state]);

  const family = useMemo(
    () => (rootId ? buildFamilyUsage(rootId, subagentIds, bySession) : null),
    // bySession changes only when the fetch state or fallback changes; subagentsKey
    // captures the id list content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rootId, subagentsKey, bySession],
  );

  return { bySession, family };
}
