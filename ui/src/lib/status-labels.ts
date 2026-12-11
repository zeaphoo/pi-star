import type { MessageKey } from "@/lib/i18n/types";
import type { SubagentSessionStatus } from "@/lib/types";

/** A subagent run's state, in the words the Agents panel and the report use. */
export const SUBAGENT_STATUS_KEYS: Record<SubagentSessionStatus, MessageKey> = {
  starting: "agentSwitcher.status.starting",
  queued: "agentSwitcher.status.queued",
  running: "agentSwitcher.status.running",
  completed: "agentSwitcher.status.completed",
  failed: "agentSwitcher.status.failed",
  aborted: "agentSwitcher.status.aborted",
  interrupted: "agentSwitcher.status.interrupted",
};
