import type { AgentMessage, ToolResultMessage } from "./types";
import { userMessageKey } from "./prompt-recovery";

/**
 * The chat session's transcript state outside React's many little setters.
 *
 * Everything that can change the visible transcript is one reducer here:
 * the canonical message window and its entry ids, the early copy of a tool
 * result while its tool is still running, the held `!` command card, the run's
 * phase and the compaction banner. Keeping these transitions together lets the
 * reducer enforce the invariants the UI relies on:
 *
 * - a canonical toolResult in `messages` always replaces its early copy in
 *   `activeToolResults` (and a duplicate toolResult event does not add a second
 *   card);
 * - a context window read is one atomic `messages` + `entryIds` replacement or
 *   prepend, never a render with the two arrays out of step;
 * - settling a run clears the running phase and early tool copies together.
 *
 * Streaming chunks stay in `streaming-message.ts`: they arrive at token rate
 * and must not re-render the whole chat.
 */

export type AgentPhase =
  | { kind: "waiting_model" }
  | { kind: "running_command" }
  | { kind: "running_tools"; tools: { id: string; name: string; progress?: string }[] }
  | null;

export interface CompactResultInfo {
  reason: "manual" | "threshold" | "overflow" | "auto" | string;
  tokensBefore: number;
  estimatedTokensAfter: number;
}

export interface PendingBash {
  command: string;
  excludeFromContext: boolean;
}

export interface SessionState {
  messages: AgentMessage[];
  entryIds: string[];
  activeToolResults: Map<string, ToolResultMessage>;
  pendingBash: PendingBash | null;
  agentRunning: boolean;
  agentPhase: AgentPhase;
  isCompacting: boolean;
  compactError: string | null;
  compactResult: CompactResultInfo | null;
}

export function createInitialSessionState(): SessionState {
  return {
    messages: [],
    entryIds: [],
    activeToolResults: new Map(),
    pendingBash: null,
    agentRunning: false,
    agentPhase: null,
    isCompacting: false,
    compactError: null,
    compactResult: null,
  };
}

export const INITIAL_SESSION_STATE: SessionState = createInitialSessionState();

type StateUpdate<T> = T | ((previous: T) => T);

function resolveUpdate<T>(previous: T, update: StateUpdate<T>): T {
  return typeof update === "function" ? (update as (previous: T) => T)(previous) : update;
}

/**
 * One canonical tool result per toolCallId. A replayed `message_end` updates
 * the existing slot rather than adding another card; the first slot keeps its
 * position in the transcript.
 */
function normalizeToolResults(messages: AgentMessage[]): AgentMessage[] {
  let indexById: Map<string, number> | null = null;
  let next: AgentMessage[] | null = null;
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    // A result without an id cannot be paired reliably; never collapse two of
    // those into one slot.
    if (message.role !== "toolResult" || !message.toolCallId) {
      if (next) next.push(message);
      continue;
    }
    if (!indexById) indexById = new Map();
    const first = indexById.get(message.toolCallId);
    if (first === undefined) {
      indexById.set(message.toolCallId, next ? next.length : index);
      if (next) next.push(message);
      continue;
    }
    if (!next) next = messages.slice(0, index);
    next[first] = message;
  }
  return next ?? messages;
}

/** Early tool copies are only for calls without a canonical result yet. */
function pruneActiveToolResults(
  active: Map<string, ToolResultMessage>,
  messages: readonly AgentMessage[],
): Map<string, ToolResultMessage> {
  if (active.size === 0) return active;
  let next: Map<string, ToolResultMessage> | null = null;
  for (const message of messages) {
    if (message.role !== "toolResult" || !active.has(message.toolCallId)) continue;
    if (!next) next = new Map(active);
    next.delete(message.toolCallId);
  }
  return next ?? active;
}

function hasCanonicalToolResult(messages: readonly AgentMessage[], toolCallId: string): boolean {
  return messages.some((message) => message.role === "toolResult" && message.toolCallId === toolCallId);
}

function setEarlyToolResult(
  state: SessionState,
  result: ToolResultMessage | null,
  removeId?: string,
): Map<string, ToolResultMessage> {
  const id = result?.toolCallId ?? removeId;
  if (!id) return state.activeToolResults;
  if (result && hasCanonicalToolResult(state.messages, id)) {
    if (!state.activeToolResults.has(id)) return state.activeToolResults;
    const next = new Map(state.activeToolResults);
    next.delete(id);
    return next;
  }
  if (!result && !state.activeToolResults.has(id)) return state.activeToolResults;
  const next = new Map(state.activeToolResults);
  if (result) next.set(id, result);
  else next.delete(id);
  return next;
}

function withMessages(
  state: SessionState,
  messages: AgentMessage[],
  entryIds = state.entryIds,
): SessionState {
  const normalized = normalizeToolResults(messages);
  const activeToolResults = pruneActiveToolResults(state.activeToolResults, normalized);
  if (
    normalized === state.messages
    && entryIds === state.entryIds
    && activeToolResults === state.activeToolResults
  ) return state;
  return { ...state, messages: normalized, entryIds, activeToolResults };
}

export interface ExecutionResultInput {
  toolCallId: string;
  toolName: string;
  result?: Partial<ToolResultMessage>;
  isError?: boolean;
  durationMs?: number;
}

export function buildEarlyToolResult(input: ExecutionResultInput): ToolResultMessage | null {
  const { result } = input;
  if (!result || !Array.isArray(result.content)) return null;
  return {
    role: "toolResult",
    toolCallId: input.toolCallId,
    toolName: input.toolName,
    content: result.content as ToolResultMessage["content"],
    isError: result.isError ?? input.isError,
    details: result.details,
    usage: result.usage,
    durationMs: input.durationMs ?? result.durationMs,
  };
}

export type SessionStateAction =
  | { type: "session/reset" }
  | { type: "messages/update"; update: StateUpdate<AgentMessage[]> }
  | { type: "messages/append"; message: AgentMessage }
  | { type: "messages/deliverUser"; optimisticKey: string | null; delivered: AgentMessage }
  | { type: "messages/remove"; message: AgentMessage }
  | { type: "messages/replace"; messages: AgentMessage[]; entryIds: string[] }
  | {
    type: "messages/context";
    mode: "replace" | "prepend";
    messages: AgentMessage[];
    entryIds: string[];
  }
  | { type: "entryIds/update"; update: StateUpdate<string[]> }
  | { type: "tools/update"; update: StateUpdate<Map<string, ToolResultMessage>> }
  | { type: "tools/updateOne"; result: ToolResultMessage }
  | { type: "tools/clear" }
  | { type: "toolExecution/start"; id: string; name: string }
  | {
    type: "toolExecution/update";
    id: string;
    name: string;
    result?: Partial<ToolResultMessage>;
    progress?: string | null;
  }
  | {
    type: "toolExecution/end";
    id: string;
    name: string;
    result?: Partial<ToolResultMessage>;
    isError?: boolean;
    durationMs?: number;
  }
  | { type: "bash/pending"; pending: PendingBash | null }
  | { type: "run/started"; phase: AgentPhase }
  | { type: "run/updateRunning"; update: StateUpdate<boolean> }
  | { type: "run/settled" }
  | { type: "run/idle" }
  | { type: "phase/update"; update: StateUpdate<AgentPhase> }
  | { type: "phase/set"; phase: AgentPhase }
  | { type: "compaction/start" }
  | { type: "compaction/setActive"; active: boolean }
  | { type: "compaction/setResult"; result: CompactResultInfo | null }
  | { type: "compaction/setError"; error: string | null }
  | { type: "compaction/dismissError" }
  | { type: "compaction/clearResult" }
  | { type: "compaction/finish"; result?: CompactResultInfo | null; error?: string; aborted?: boolean };

export function sessionStateReducer(state: SessionState, action: SessionStateAction): SessionState {
  switch (action.type) {
    case "session/reset":
      return createInitialSessionState();

    case "messages/update": {
      const messages = resolveUpdate(state.messages, action.update);
      return withMessages(state, messages);
    }

    case "messages/append":
      return withMessages(state, [...state.messages, action.message]);

    case "messages/deliverUser": {
      const optimisticKey = action.optimisticKey;
      const last = state.messages[state.messages.length - 1];
      if (optimisticKey && last?.role === "user" && userMessageKey(last) === optimisticKey) {
        // The optimistic bubble already shows this prompt; keep its identity.
        if (optimisticKey === userMessageKey(action.delivered)) return state;
        return withMessages(state, [...state.messages.slice(0, -1), action.delivered]);
      }
      return withMessages(state, [...state.messages, action.delivered]);
    }

    case "messages/remove": {
      const index = state.messages.lastIndexOf(action.message);
      if (index === -1) return state;
      return withMessages(state, [...state.messages.slice(0, index), ...state.messages.slice(index + 1)]);
    }

    case "messages/replace":
      return withMessages(state, action.messages, action.entryIds);

    case "messages/context": {
      const messages = action.mode === "prepend"
        ? [...action.messages, ...state.messages]
        : action.messages;
      const entryIds = action.mode === "prepend"
        ? [...action.entryIds, ...state.entryIds]
        : action.entryIds;
      return withMessages(state, messages, entryIds);
    }

    case "entryIds/update":
      return { ...state, entryIds: resolveUpdate(state.entryIds, action.update) };

    case "tools/update": {
      const updated = resolveUpdate(state.activeToolResults, action.update);
      const activeToolResults = pruneActiveToolResults(updated, state.messages);
      return activeToolResults === state.activeToolResults ? state : { ...state, activeToolResults };
    }

    case "tools/updateOne": {
      const activeToolResults = pruneActiveToolResults(
        setEarlyToolResult(state, action.result),
        state.messages,
      );
      return activeToolResults === state.activeToolResults ? state : { ...state, activeToolResults };
    }

    case "tools/clear":
      return state.activeToolResults.size === 0 ? state : { ...state, activeToolResults: new Map() };

    case "toolExecution/start": {
      const phase = state.agentPhase;
      const tools = phase?.kind === "running_tools" ? [...phase.tools] : [];
      if (!tools.some((tool) => tool.id === action.id)) tools.push({ id: action.id, name: action.name });
      return { ...state, agentPhase: { kind: "running_tools", tools } };
    }

    case "toolExecution/update": {
      const earlyResult = buildEarlyToolResult({
        toolCallId: action.id,
        toolName: action.name,
        result: action.result,
      });
      const activeToolResults = earlyResult
        ? pruneActiveToolResults(setEarlyToolResult(state, earlyResult), state.messages)
        : state.activeToolResults;
      const phase = state.agentPhase;
      const tools = phase?.kind === "running_tools" ? [...phase.tools] : [];
      const existing = tools.find((tool) => tool.id === action.id);
      const updated = {
        id: action.id,
        name: action.name || existing?.name || "tool",
        progress: action.progress ?? existing?.progress,
      };
      return {
        ...state,
        activeToolResults,
        agentPhase: {
          kind: "running_tools",
          tools: [...tools.filter((tool) => tool.id !== action.id), updated],
        },
      };
    }

    case "toolExecution/end": {
      const earlyResult = buildEarlyToolResult({
        toolCallId: action.id,
        toolName: action.name,
        result: action.result,
        isError: action.isError,
        durationMs: action.durationMs,
      });
      const activeToolResults = pruneActiveToolResults(
        setEarlyToolResult(state, earlyResult, action.id),
        state.messages,
      );
      const phase = state.agentPhase;
      if (phase?.kind !== "running_tools") {
        return activeToolResults === state.activeToolResults
          ? state
          : { ...state, activeToolResults };
      }
      const tools = phase.tools.filter((tool) => tool.id !== action.id);
      return {
        ...state,
        activeToolResults,
        agentPhase: tools.length === 0 ? { kind: "waiting_model" } : { kind: "running_tools", tools },
      };
    }

    case "bash/pending":
      return state.pendingBash === action.pending ? state : { ...state, pendingBash: action.pending };

    case "run/started":
      return {
        ...state,
        agentRunning: true,
        agentPhase: action.phase,
      };

    case "run/updateRunning": {
      const agentRunning = resolveUpdate(state.agentRunning, action.update);
      return agentRunning === state.agentRunning ? state : { ...state, agentRunning };
    }

    case "run/settled":
      return {
        ...state,
        agentRunning: false,
        agentPhase: null,
        activeToolResults: state.activeToolResults.size === 0 ? state.activeToolResults : new Map(),
      };

    case "run/idle":
      return {
        ...state,
        agentRunning: false,
        agentPhase: null,
      };

    case "phase/update": {
      const agentPhase = resolveUpdate(state.agentPhase, action.update);
      return agentPhase === state.agentPhase ? state : { ...state, agentPhase };
    }

    case "phase/set":
      return state.agentPhase === action.phase ? state : { ...state, agentPhase: action.phase };

    case "compaction/start":
      return {
        ...state,
        isCompacting: true,
        compactError: null,
        compactResult: null,
      };

    case "compaction/setActive":
      return state.isCompacting === action.active ? state : { ...state, isCompacting: action.active };

    case "compaction/setResult":
      return state.compactResult === action.result ? state : { ...state, compactResult: action.result };

    case "compaction/setError":
      return state.compactError === action.error && state.compactResult === null
        ? state
        : { ...state, compactError: action.error, compactResult: null };

    case "compaction/dismissError":
      return state.compactError === null ? state : { ...state, compactError: null };

    case "compaction/clearResult":
      return state.compactResult === null ? state : { ...state, compactResult: null };

    case "compaction/finish": {
      if (action.error) {
        return {
          ...state,
          isCompacting: false,
          compactError: action.error,
          compactResult: null,
        };
      }
      if (action.aborted) return { ...state, isCompacting: false };
      return {
        ...state,
        isCompacting: false,
        compactError: null,
        compactResult: action.result ?? null,
      };
    }

    default:
      return state;
  }
}
