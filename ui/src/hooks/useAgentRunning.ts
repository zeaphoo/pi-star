"use client";

import { useEffect, useState } from "react";

const POLL_MS = 2_500;

interface RunningReply {
  runningSessionIds?: unknown;
  subagentsActiveSessionIds?: unknown;
}

function hasIds(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

/** Whether `/api/agent/running` reports any live run, subagents included. */
export function hasRunningAgent(reply: RunningReply): boolean {
  return hasIds(reply.runningSessionIds) || hasIds(reply.subagentsActiveSessionIds);
}

/**
 * Whether any agent is running, polled only while `enabled`.
 *
 * The editor uses this for a conflict warning, never as a gate: an agent may
 * write the file being edited, and neither side waits for the other. A failed
 * poll keeps the last answer rather than flashing the warning off.
 */
export function useAgentRunning(enabled: boolean): boolean {
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setRunning(false);
      return;
    }
    let active = true;
    const check = async () => {
      try {
        const response = await fetch("/api/agent/running", { cache: "no-store" });
        if (!response.ok) return;
        const data = await response.json() as RunningReply;
        if (active) setRunning(hasRunningAgent(data));
      } catch {
        // Keep the last answer: a transient failure is not "idle".
      }
    };
    void check();
    const timer = setInterval(() => { void check(); }, POLL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [enabled]);

  return running;
}
