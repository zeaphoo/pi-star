import type { SessionInfo, SubagentSessionStatus } from "./types";

/** Relation kinds that hide a session as a family member instead of a sidebar row. */
export type HiddenRelation = Extract<SessionInfo["relation"], { kind: "subagent" }>;

export function isHiddenRelation(relation: SessionInfo["relation"]): relation is HiddenRelation {
  return relation?.kind === "subagent";
}

export interface SessionFamily {
  root: SessionInfo;
  subagents: SessionInfo[];
  latestModified: string;
}

function resolveFamilyRoots(sessions: readonly SessionInfo[]): Map<string, string | null> {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const roots = new Map<string, string | null>();

  for (const session of sessions) {
    if (roots.has(session.id)) continue;

    const path: string[] = [];
    const visited = new Set<string>();
    let currentId = session.id;
    let rootId: string | null = null;

    while (true) {
      if (roots.has(currentId)) {
        rootId = roots.get(currentId) ?? null;
        break;
      }
      if (visited.has(currentId)) break;

      visited.add(currentId);
      path.push(currentId);
      const current = byId.get(currentId);
      if (!current) break;
      if (!isHiddenRelation(current.relation)) {
        rootId = current.id;
        break;
      }
      currentId = current.relation.parentSessionId;
    }

    for (const id of path) roots.set(id, rootId);
  }

  return roots;
}

/** Groups visible main/fork sessions with every persisted subagent descendant. */
export function listSessionFamilies(sessions: readonly SessionInfo[]): SessionFamily[] {
  const rootsBySessionId = resolveFamilyRoots(sessions);
  const families = new Map<string, SessionFamily>();

  for (const session of sessions) {
    if (isHiddenRelation(session.relation)) continue;
    families.set(session.id, {
      root: session,
      subagents: [],
      latestModified: session.modified,
    });
  }

  // Subagents fold into the parent's root but are not listed as family members:
  // they stay invisible as sidebar rows.
  for (const session of sessions) {
    if (session.relation?.kind !== "subagent") continue;
    const rootId = rootsBySessionId.get(session.id);
    const family = rootId ? families.get(rootId) : undefined;
    if (!family) continue;
    family.subagents.push(session);
    if (session.modified > family.latestModified) family.latestModified = session.modified;
  }

  return [...families.values()].sort((a, b) => b.latestModified.localeCompare(a.latestModified));
}

export function getSessionFamily(
  sessions: readonly SessionInfo[],
  sessionId: string | null | undefined,
): SessionFamily | null {
  if (!sessionId) return null;
  const rootId = resolveFamilyRoots(sessions).get(sessionId);
  if (!rootId) return null;
  return listSessionFamilies(sessions).find((family) => family.root.id === rootId) ?? null;
}

const ACTIVE_SUBAGENT_STATUSES: readonly SubagentSessionStatus[] = ["starting", "queued", "running"];

/** Whether a subagent status is still in flight. */
export function isActiveSubagentStatus(status: SubagentSessionStatus): boolean {
  return ACTIVE_SUBAGENT_STATUSES.includes(status);
}

/**
 * Whether one child is still running: listed by the sidebar's running poll,
 * or carrying an active persisted status (a standard PI child runs in its own
 * process, so the server's poll may not know its session id).
 */
export function isRunningSubagent(
  session: (Pick<SessionInfo, "relation"> & { id: string }) | null | undefined,
  runningSessionIds: ReadonlySet<string>,
): boolean {
  if (!session) return false;
  if (runningSessionIds.has(session.id)) return true;
  return session.relation?.kind === "subagent" && isActiveSubagentStatus(session.relation.status);
}

/**
 * Subagents of a family that are still running: listed by the sidebar's
 * running poll, or carrying an active persisted status (a standard PI child
 * runs in its own process, so the server's poll may not know its session id).
 */
export function countRunningSubagents(
  subagents: readonly SessionInfo[],
  runningSessionIds: ReadonlySet<string>,
): number {
  return subagents.filter((session) => isRunningSubagent(session, runningSessionIds)).length;
}

/** The top bar's Agents badge: how many run while any does, else how many there are. */
export function getAgentsBadge(
  subagents: readonly SessionInfo[],
  runningSessionIds: ReadonlySet<string>,
): { count: number; running: boolean } {
  const running = countRunningSubagents(subagents, runningSessionIds);
  return running > 0 ? { count: running, running: true } : { count: subagents.length, running: false };
}

/**
 * The badge a narrow phone's folded More button carries in place of the
 * Agents button it hides: only while subagents run, never once it is open.
 */
export function getFoldedMoreAgentsBadge(
  badge: { count: number; running: boolean } | null,
  moreOpen: boolean,
): { count: number; running: true } | null {
  return badge?.running && !moreOpen ? { count: badge.count, running: true } : null;
}

const SETTLED_SUBAGENT_STATUSES: readonly SubagentSessionStatus[] = ["completed", "failed", "aborted", "interrupted"];

/**
 * Whether a subagent row may be deleted. A run still part of its parent's turn
 * (starting, queued, running, or listed by the running poll) is not: the
 * session file is what the run writes, and deleting it mid-run would leave the
 * parent's report pointing at nothing.
 */
export function canDeleteSubagent(
  session: SessionInfo,
  runningSessionIds: ReadonlySet<string>,
): boolean {
  const relation = session.relation;
  if (relation?.kind !== "subagent") return false;
  if (runningSessionIds.has(session.id)) return false;
  return SETTLED_SUBAGENT_STATUSES.includes(relation.status);
}
