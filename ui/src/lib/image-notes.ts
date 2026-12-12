import type { ImageContent, TextContent, UserMessage } from "./types";

/**
 * The notes pi and QuickPI append after a user's text describe an inline image
 * for the model: the coordinate mapping of a resized image, or the conversion
 * that made it sendable. The model needs them; the transcript does not, because
 * the image itself is shown next to the words. An omitted image keeps its note:
 * nothing else would explain why the picture is missing.
 */
const IMAGE_NOTE_LINE =
  /^\[Image(?:: original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by [\d.]+ to map to original image\.| converted from [^\]\n]+ to [^\]\n]+\.| resized from \d+x\d+ to \d+x\d+\.)\]$/;

/** Remove the trailing generated image notes, and the blank line that led to them. */
export function stripImageNotes(text: string): string {
  const lines = text.split("\n");
  let end = lines.length;
  while (end > 0 && IMAGE_NOTE_LINE.test(lines[end - 1].trim())) end -= 1;
  if (end === lines.length) return text;
  while (end > 0 && lines[end - 1].trim() === "") end -= 1;
  return lines.slice(0, end).join("\n");
}

/** The same strip across a message's text blocks, dropping blocks left empty. */
export function stripImageNotesFromMessage(message: UserMessage): UserMessage {
  if (typeof message.content === "string") {
    const content = stripImageNotes(message.content);
    return content === message.content ? message : { ...message, content };
  }
  let changed = false;
  const content: (TextContent | ImageContent)[] = [];
  for (const block of message.content) {
    if (block.type !== "text") {
      content.push(block);
      continue;
    }
    const text = stripImageNotes(block.text);
    if (text === block.text) {
      content.push(block);
      continue;
    }
    changed = true;
    if (text !== "") content.push({ ...block, text });
  }
  return changed ? { ...message, content } : message;
}
