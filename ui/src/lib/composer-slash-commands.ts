/**
 * Slash-command palette item shape and the Enter-to-submit rule shared with
 * `composer-keys.ts`. Mirrors pi-web's module so the composer decision logic
 * can stay identical while pi-star's UI keeps its own built-in catalogue.
 */

import { isBareMcpCommand, isBuiltinMcpCommand } from "./mcp-command";

export interface SlashCommandPaletteItem {
  name: string;
  description?: string;
  source: "builtin" | "extension" | "prompt" | "skill";
  availableWhileStreaming?: boolean;
  sourceInfo?: { path?: string };
}

export function isExactSlashCommand(message: string, command: SlashCommandPaletteItem): boolean {
  return command.source === "builtin" && message.trim() === `/${command.name}`;
}

export function submitsSlashCommandOnEnter(
  message: string,
  command: SlashCommandPaletteItem,
  isStreaming: boolean,
): boolean {
  if (command.source === "builtin") {
    return isExactSlashCommand(message, command)
      && (!isStreaming || command.availableWhileStreaming === true);
  }
  return isBuiltinMcpCommand(command) && isBareMcpCommand(message);
}
