/**
 * The two versions the Settings panel shows.
 *
 * `appVersion` and `piVersion` come from `GET /api/health`, which reports what
 * the running server is: the binary that answered, and the pi it found on disk.
 * The build's own values stay as the fallback, for the first render and for a
 * server that cannot name its pi (a system `pi` outside the bundle).
 */
export interface AppVersions {
  appVersion: string;
  piVersion: string;
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * Merge a `/api/health` payload over the fallback. A field the payload does not
 * carry (or carries as `null`, an empty string or a number) keeps the fallback,
 * so a managed install and a system `pi` read the same way.
 */
export function versionsFromHealth(payload: unknown, fallback: AppVersions): AppVersions {
  if (!payload || typeof payload !== "object") return fallback;
  const record = payload as Record<string, unknown>;
  return {
    appVersion: nonEmpty(record.version) ?? fallback.appVersion,
    piVersion: nonEmpty(record.piVersion) ?? fallback.piVersion,
  };
}
