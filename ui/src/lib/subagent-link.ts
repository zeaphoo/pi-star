import { isActiveSubagentStatus } from "./session-family";
import type { SubagentChildSummary, SubagentSessionStatus } from "./types";

export interface SubagentTarget {
  sessionId: string;
  description: string;
  profile: string;
  status?: SubagentSessionStatus;
}

function trimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

/**
 * Links a running `Agent` / `get_subagent_result` tool call to its child
 * session before the result (and its details.sessionId) exists. The child is
 * found in the family catalog by its persisted relation: an active child with
 * the call's description and profile, a resumed session id, or the explicit
 * `agent_id` a `get_subagent_result` waits on.
 */
export function matchRunningSubagent(
  toolName: string,
  input: unknown,
  children: readonly SubagentChildSummary[] | undefined,
): SubagentTarget | null {
  if (toolName !== "Agent" && toolName !== "subagent" && toolName !== "get_subagent_result") return null;
  const fields = asRecord(input);
  const findActive = (id: string) => children?.find((child) => (
    child.id === id && isActiveSubagentStatus(child.status)
  ));
  const targetOf = (child: SubagentChildSummary): SubagentTarget => ({
    sessionId: child.id,
    description: child.description,
    profile: child.profile,
    status: child.status,
  });

  if (toolName === "get_subagent_result") {
    const agentId = trimmedString(fields.agent_id);
    const child = agentId ? findActive(agentId) : undefined;
    return child ? targetOf(child) : null;
  }

  const resumeId = trimmedString(fields.resume);
  if (resumeId) {
    const child = findActive(resumeId);
    return child ? targetOf(child) : null;
  }

  const description = trimmedString(fields.description);
  if (!description) return null;
  const profile = (trimmedString(fields.subagent_type) || "general-purpose").toLowerCase();
  const described = (children ?? []).filter((child) => (
    isActiveSubagentStatus(child.status)
    && child.description.trim() === description
  ));
  if (described.length === 0) return null;
  // Prefer the child started with the named profile. A profile name the model
  // invented resolves to the default "general-purpose" profile when the child
  // starts, so compare only against that default rather than hiding a running
  // child the call just started.
  const matchingProfile = described.filter((child) => (
    child.profile.trim().toLowerCase() === profile
  ));
  const fallbackProfile = profile === "general-purpose"
    ? []
    : described.filter((child) => {
      const childProfile = child.profile.trim().toLowerCase();
      return childProfile === "" || childProfile === "general-purpose";
    });
  const matches = matchingProfile.length > 0 ? matchingProfile : fallbackProfile;
  if (matches.length === 0) return null;
  const chosen = [...matches].sort((a, b) => b.created.localeCompare(a.created))[0];
  return targetOf(chosen);
}
