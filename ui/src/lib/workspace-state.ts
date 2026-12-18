import { isRecord } from "./is-record";

/** The per-project workspace sections the server persists. */
export const WORKSPACE_SECTIONS = [
  "terminal",
  "code",
  "git",
  "preview",
  "dock",
  "recentTasks",
] as const;

export type WorkspaceSection = (typeof WORKSPACE_SECTIONS)[number];

export interface WorkspaceSectionEntry {
  revision: number;
  state: unknown;
}

export interface WorkspaceDocument {
  version: number;
  projectKey: string;
  updatedAt?: number;
  sections: Partial<Record<WorkspaceSection, WorkspaceSectionEntry>>;
}

export class WorkspaceStateError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "WorkspaceStateError";
    this.status = status;
  }
}

function parseSectionEntry(value: unknown): WorkspaceSectionEntry | null {
  if (!isRecord(value)) return null;
  const revision = typeof value.revision === "number" && Number.isFinite(value.revision) && value.revision >= 0
    ? Math.floor(value.revision)
    : null;
  if (revision === null || !("state" in value)) return null;
  return { revision, state: value.state };
}

export function parseWorkspaceDocument(value: unknown): WorkspaceDocument | null {
  if (!isRecord(value)) return null;
  if (typeof value.projectKey !== "string" || value.projectKey.length === 0) return null;
  if (!isRecord(value.sections)) return null;
  const sections: WorkspaceDocument["sections"] = {};
  for (const section of WORKSPACE_SECTIONS) {
    const entry = parseSectionEntry(value.sections[section]);
    if (entry) sections[section] = entry;
  }
  return {
    version: typeof value.version === "number" ? value.version : 1,
    projectKey: value.projectKey,
    updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : undefined,
    sections,
  };
}

/** GET /api/workspace-state?projectKey=...; null when the project has no record yet. */
export async function readWorkspaceDocument(projectKey: string): Promise<WorkspaceDocument | null> {
  const response = await fetch(
    `/api/workspace-state?projectKey=${encodeURIComponent(projectKey)}`,
    { cache: "no-store" },
  );
  if (response.status === 404) return null;
  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === "string" && body.error) detail = body.error;
    } catch {
      // Keep the status as the message.
    }
    throw new WorkspaceStateError(detail, response.status);
  }
  const data = (await response.json()) as { document?: unknown };
  const document = parseWorkspaceDocument(data?.document);
  if (!document) throw new WorkspaceStateError("Invalid workspace state response", response.status);
  return document;
}

export type WorkspacePutResult =
  | { ok: true; revision: number }
  | { ok: false; conflict: true; current: WorkspaceSectionEntry | null }
  | { ok: false; conflict: false; error: string };

/** PUT one section with an expected revision. */
export async function writeWorkspaceSection(
  projectKey: string,
  section: WorkspaceSection,
  baseRevision: number,
  state: unknown,
  options: { createOnly?: boolean; keepalive?: boolean } = {},
): Promise<WorkspacePutResult> {
  const response = await fetch("/api/workspace-state", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectKey,
      section,
      baseRevision,
      state,
      ...(options.createOnly ? { createOnly: true } : {}),
    }),
    ...(options.keepalive ? { keepalive: true } : {}),
  });
  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await response.json();
    if (isRecord(parsed)) body = parsed;
  } catch {
    // Fall through with an empty body; the status decides the outcome.
  }
  if (response.status === 409) {
    return { ok: false, conflict: true, current: parseSectionEntry(body.current) };
  }
  if (!response.ok) {
    const error = typeof body.error === "string" && body.error ? body.error : `HTTP ${response.status}`;
    return { ok: false, conflict: false, error };
  }
  const revision = typeof body.revision === "number" ? body.revision : baseRevision + 1;
  return { ok: true, revision };
}
