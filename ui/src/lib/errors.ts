/**
 * Two readings every surface needs: what went wrong, and what an HTTP answer
 * said when it did. They used to be copied into each hook and component, with
 * slightly different wording; one place keeps the wording the same everywhere.
 */

/** An error's message, or a thrown non-error as text (a rejected string, a number). */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The server's own `error` text from a response, else `fallback` with the
 * status: a route answers `{ "error": "…" }` when it can, and a proxy or a
 * crash may answer HTML or nothing at all.
 */
export async function responseErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const body = await response.json() as { error?: unknown };
    if (typeof body?.error === "string" && body.error.trim()) return body.error;
  } catch {
    // Not JSON, or an empty body.
  }
  return `${fallback} (HTTP ${response.status})`;
}

/** [`responseErrorMessage`] as a thrown error, for a call site that only wants `throw`. */
export async function responseError(response: Response, fallback: string): Promise<Error> {
  return new Error(await responseErrorMessage(response, fallback));
}
