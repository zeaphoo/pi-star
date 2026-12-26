import type { AgentEventLike } from "./agent-event-wire";
import { isRecord } from "./is-record";

/**
 * A running command's output on the event stream, as what changed since the
 * last update.
 *
 * Each `tool_execution_update` carries the tool's whole partial result: for a
 * shell command, the last 2,000 lines or 50 KB of its output, several times a
 * second, of which a line or two is new. A page that asks for deltas
 * (`outputDeltas: true` on the stream bus subscription) receives the new text
 * alone and puts the output together before anything else reads the event.
 */

/** The new output is `[start, end)` of the last one the page has, then `append`. */
export interface ToolOutputDelta {
  start: number;
  end: number;
  append: string;
}

/** Long enough that ordinary output has it once; a window that kept less is sent whole. */
const PROBE_CHARS = 256;
/** Output that repeats itself (a progress line) has the probe in many places. */
const MAX_PROBES = 16;

function commonLength(previous: string, start: number, next: string): number {
  const limit = Math.min(previous.length - start, next.length);
  let length = 0;
  while (length < limit && previous.charCodeAt(start + length) === next.charCodeAt(length)) length += 1;
  return length;
}

/** `next` out of `previous`, or null when saying so would save little. */
export function toolOutputDelta(previous: string, next: string): ToolOutputDelta | null {
  const probe = next.slice(0, PROBE_CHARS);
  let start = 0;
  let length = commonLength(previous, 0, next);
  for (let tries = 0, at = 0; tries < MAX_PROBES && start + length < previous.length; tries += 1) {
    at = previous.indexOf(probe, at + 1);
    if (at === -1) break;
    const found = commonLength(previous, at, next);
    if (found > length) {
      start = at;
      length = found;
    }
  }
  return length * 2 > next.length ? { start, end: start + length, append: next.slice(length) } : null;
}

/** The text of a partial result that is one plain text block and no more. */
function outputText(partialResult: unknown): string | null {
  if (!isRecord(partialResult) || !Array.isArray(partialResult.content) || partialResult.content.length !== 1) return null;
  const block: unknown = partialResult.content[0];
  return isRecord(block) && block.type === "text" && typeof block.text === "string" && Object.keys(block).length === 2
    ? block.text
    : null;
}

/** The output each running tool has reached on one stream. Both ends keep one, in step. */
class ToolOutputs {
  protected readonly texts = new Map<string, string>();

  /** Notes an update both ends now have. */
  note(update: AgentEventLike & { toolCallId?: unknown; partialResult?: unknown }): void {
    const text = outputText(update.partialResult);
    if (typeof update.toolCallId !== "string" || text === null) return;
    this.texts.set(update.toolCallId, text);
  }

  /** Forgets the output of a call that ended, or of all once the run has. */
  settle(event: AgentEventLike): void {
    if (event.type === "tool_execution_end" && typeof event.toolCallId === "string") {
      this.texts.delete(event.toolCallId);
    } else if (event.type === "agent_end") {
      this.texts.clear();
    }
  }
}

export class ToolOutputEncoder extends ToolOutputs {
  /** The update as it goes out. */
  encode(update: AgentEventLike): AgentEventLike {
    const id = update.toolCallId;
    const previous = typeof id === "string" ? this.texts.get(id) : undefined;
    const text = outputText(update.partialResult);
    if (previous === undefined || text === null || typeof id !== "string") return update;
    const outputDelta = toolOutputDelta(previous, text);
    if (!outputDelta) return update;
    return { ...update, partialResult: { ...(update.partialResult as Record<string, unknown>), content: [] }, outputDelta };
  }
}

export class ToolOutputDecoder extends ToolOutputs {
  /** The event with its whole output back; null for a change to an output this stream never sent. */
  decode(event: AgentEventLike): AgentEventLike | null {
    if (event.type !== "tool_execution_update") {
      this.settle(event);
      return event;
    }
    const { outputDelta, ...update } = event as AgentEventLike & { outputDelta?: ToolOutputDelta };
    if (outputDelta) {
      const previous = typeof update.toolCallId === "string" ? this.texts.get(update.toolCallId) : undefined;
      if (previous === undefined) return null;
      const text = previous.slice(outputDelta.start, outputDelta.end) + outputDelta.append;
      update.partialResult = { ...(update.partialResult as Record<string, unknown>), content: [{ type: "text", text }] };
    } else if (typeof update.toolCallId === "string") {
      const text = outputText(update.partialResult);
      if (text === null) this.texts.delete(update.toolCallId);
    }
    this.note(update);
    return update;
  }
}
