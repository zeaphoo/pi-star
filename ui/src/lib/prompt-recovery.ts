import { getBase64DecodedByteLength } from "./image-attachments";
import type { AgentMessage } from "@/lib/types";

function extractMessageText(message: Partial<AgentMessage>): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) =>
      block && typeof block === "object"
        && (block as { type?: string }).type === "text"
        && typeof (block as { text?: unknown }).text === "string"
        ? (block as { text: string }).text
        : "")
    .filter(Boolean)
    .join("\n");
}

// An image's part of the key: its type and decoded size. The optimistic bubble
// holds the image inline while a history read defers it to a URL with
// `uploadBytes`, so the key cannot compare the data; comparing multi-MB base64
// strings or hashing them would also cost the send that much.
function imageSignature(block: unknown): string {
  if (!block || typeof block !== "object" || (block as { type?: unknown }).type !== "image") return "";
  const source = (block as { source?: unknown }).source;
  if (source && typeof source === "object") {
    const src = source as { type?: unknown; media_type?: unknown; data?: unknown; url?: unknown; uploadBytes?: unknown };
    const mime = typeof src.media_type === "string" ? src.media_type : "";
    if (src.type === "url" && typeof src.uploadBytes === "number") return `image:${mime}:${src.uploadBytes}`;
    if (typeof src.data === "string") return `image:${mime}:${getBase64DecodedByteLength(src.data) ?? 0}`;
    return `url:${mime}:${typeof src.url === "string" ? src.url : ""}`;
  }
  const flat = block as { data?: unknown; mimeType?: unknown };
  const mime = typeof flat.mimeType === "string" ? flat.mimeType : "";
  return `image:${mime}:${typeof flat.data === "string" ? getBase64DecodedByteLength(flat.data) ?? 0 : 0}`;
}

export function userMessageKey(message: Partial<AgentMessage>): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return JSON.stringify({ text: content, images: [] });
  if (!Array.isArray(content)) return JSON.stringify({ text: "", images: [] });
  return JSON.stringify({
    text: extractMessageText(message),
    images: content.map(imageSignature).filter(Boolean),
  });
}
