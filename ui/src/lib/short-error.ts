import { sliceText } from "@/lib/text-cut";

/** How much of a failure message a panel shows before it is clipped. */
export const SHORT_ERROR_MAX = 160;

/**
 * A provider's failure as one readable line. A server error body can be a whole
 * HTML page (a 401 from a gateway, say), and the panel has room for a sentence:
 * tags and runs of whitespace go, and the rest is clipped with an ellipsis.
 */
export function shortError(message: string): string {
  const text = message.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  return text.length > SHORT_ERROR_MAX ? `${sliceText(text, 0, SHORT_ERROR_MAX)}…` : text;
}
