import { MAX_ATTACHED_IMAGES, isBase64ImageWithinLimits } from "./image-attachments";
import type { ImageContent, UserMessage } from "./types";

const USER_UPLOAD_URL = /^\/api\/sessions\/[^/]+\/entries\/[^/]+\/user-image\?blockIndex=\d+$/;

/** Whether a URL is one the user-image route issues for a deferred history upload. */
export function isDeferredUserImageUrl(url: string): boolean {
  return USER_UPLOAD_URL.test(url);
}

/** Whether a user message carries an image deferred to its history route. */
export function hasDeferredHistoryImages(message: UserMessage): boolean {
  if (typeof message.content === "string") return false;
  return message.content.some((block) =>
    block.type === "image"
    && block.source?.type === "url"
    && typeof block.source.uploadBytes === "number"
    && typeof block.source.url === "string"
    && isDeferredUserImageUrl(block.source.url));
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

/**
 * Fetch a history message's deferred user images back as inline base64 before
 * editing or resending it. Only URLs issued by the user-image route are
 * fetched, and the response must keep the recorded image type and fit the
 * attachment limit.
 */
export async function restoreHistoryImages(
  message: UserMessage,
  signal?: AbortSignal,
  request: typeof fetch = fetch,
): Promise<UserMessage> {
  if (typeof message.content === "string") return message;
  let deferred = 0;
  const content = await Promise.all(message.content.map(async (block) => {
    if (block.type !== "image" || !block.source || block.source.type !== "url") return block;
    if (typeof block.source.uploadBytes !== "number") return block;
    const { url, media_type: mime } = block.source;
    if (!url || !mime || !isDeferredUserImageUrl(url)) throw new Error("Invalid image reference");
    deferred += 1;
    if (deferred > MAX_ATTACHED_IMAGES) throw new Error("Too many images");
    const response = await request(url, { signal, mode: "same-origin", redirect: "error" });
    if (!response.ok) throw new Error("Cannot restore image");
    const contentType = response.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase();
    if (contentType && contentType !== mime.toLowerCase()) throw new Error("Cannot restore image");
    const data = await blobToBase64(await response.blob());
    if (!isBase64ImageWithinLimits({ data, mimeType: mime })) throw new Error("Invalid image attachment");
    const restored: ImageContent = {
      type: "image",
      source: { type: "base64", media_type: mime, data },
    };
    return restored;
  }));
  return { ...message, content };
}
