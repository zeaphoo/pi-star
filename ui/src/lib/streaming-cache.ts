import type { StreamingState } from "./streaming-message";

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
