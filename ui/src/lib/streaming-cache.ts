import type { StreamingState } from "./streaming-message";
import type { AgentMessage, AssistantMessage } from "./types";

/**
 * The answer a session was still writing when its view went away.
 *
 * Leaving a running session unmounts `ChatWindow` (`key={sessionKey}`), and the
 * streaming state lives in that mount: coming back showed an empty bubble, and
 * because the deltas that follow need a message to append to, the answer
 * appeared all at once when it completed. A chat's process fold was re-read from
 * "no answer yet" too, so a turn whose details had closed itself opened again.
 *
 * The state is kept here — outside React, keyed by session — so the next mount
 * starts from the text that was already written and the resumed deltas continue
 * it. Nothing is remembered for a session that is not streaming: the transcript
 * is the record of a finished turn.
 */
const MAX_SESSIONS = 8;
const states = new Map<string, StreamingState>();

/** Keep a session's streaming state; a settled one forgets it instead. */
export function rememberStreamingState(sessionId: string, state: StreamingState): void {
  states.delete(sessionId);
  if (!sessionId || !state.isStreaming || !state.streamingMessage) return;
  states.set(sessionId, state);
  while (states.size > MAX_SESSIONS) {
    const oldest = states.keys().next().value;
    if (oldest === undefined) break;
    states.delete(oldest);
  }
}

/** The state a session was left in, if it was still writing. */
export function recallStreamingState(sessionId: string): StreamingState | null {
  const state = states.get(sessionId);
  if (!state) return null;
  // Touch: the session in view is the one least likely to be dropped next.
  states.delete(sessionId);
  states.set(sessionId, state);
  return state;
}

export function forgetStreamingState(sessionId: string): void {
  states.delete(sessionId);
}

function sameAssistantContent(streaming: AssistantMessage, persisted: AssistantMessage): boolean {
  if (streaming.content.length !== persisted.content.length) return false;
  return streaming.content.every((block, index) => {
    const other = persisted.content[index];
    if (!other || block.type !== other.type) return false;
    if (block.type === "text" && other.type === "text") return block.text === other.text;
    if (block.type === "thinking" && other.type === "thinking") return block.thinking === other.thinking;
    if (block.type === "toolCall" && other.type === "toolCall") {
      return block.toolCallId === other.toolCallId && block.toolName === other.toolName;
    }
    return true;
  });
}

/**
 * Whether a remembered streaming message has since been written to the
 * transcript. A session left while an assistant message was streaming keeps
 * that partial message; returning after the message finished (for example
 * while a long tool call is now waiting) must not render the old partial as a
 * live tail forever. A completed assistant keeps the request's timestamp and
 * provider/model, so matching any persisted assistant identifies it even when
 * the remembered copy was only a prefix of the final content.
 */
export function streamingMessageIsPersisted(
  streaming: AssistantMessage | null | undefined,
  messages: readonly AgentMessage[],
): boolean {
  if (!streaming) return false;
  return messages.some((message) => {
    if (message.role !== "assistant") return false;
    const persisted = message as AssistantMessage;
    if (streaming.provider && persisted.provider && streaming.provider !== persisted.provider) return false;
    if (streaming.model && persisted.model && streaming.model !== persisted.model) return false;
    if (streaming.timestamp !== undefined && persisted.timestamp !== undefined) {
      return streaming.timestamp === persisted.timestamp;
    }
    return sameAssistantContent(streaming, persisted);
  });
}
