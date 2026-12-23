/**
 * Log level detection and the level filter choices for the log preview tab.
 *
 * Detection strips ANSI first, then reads only the structural prefix of a
 * line: optional timestamp or bracketed/coloured component tags followed by a
 * common level token. Free-form message words are never treated as the level.
 */

import { stripAnsi } from "./ansi";

export type LogLevel = "error" | "warn" | "info" | "debug" | "other";

export const LOG_LEVELS: readonly LogLevel[] = ["error", "warn", "info", "debug", "other"];

function tokenLevel(token: string): LogLevel | null {
  switch (token.toUpperCase()) {
    case "ERROR":
    case "ERR":
    case "FATAL":
      return "error";
    case "WARN":
    case "WARNING":
      return "warn";
    case "INFO":
    case "NOTICE":
      return "info";
    case "DEBUG":
    case "TRACE":
      return "debug";
    default:
      return null;
  }
}

const TIMESTAMP =
  /^(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[T ]\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?|\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?)(?=$|[\s\]|,:\-])/;
const BRACKET_GROUP = /^[\[(]([^\])]{1,120})[\])]/;
const JSON_LEVEL = /"(?:level|lvl)"\s*:\s*"(error|err|warn|warning|info|debug|trace|fatal)"/i;

export function detectLogLevel(line: string): LogLevel {
  const plain = stripAnsi(line).trimStart();
  if (!plain) return "other";
  const jsonLevel = JSON_LEVEL.exec(plain.slice(0, 160));
  if (jsonLevel) {
    return tokenLevel(jsonLevel[1]) ?? "other";
  }
  let rest = plain;
  for (let step = 0; step < 8 && rest.length > 0; step += 1) {
    const separator = /^[\s|:,=-]+/.exec(rest);
    if (separator) {
      rest = rest.slice(separator[0].length);
      continue;
    }
    const timestamp = TIMESTAMP.exec(rest);
    if (timestamp) {
      rest = rest.slice(timestamp[0].length);
      continue;
    }
    const bracket = BRACKET_GROUP.exec(rest);
    if (bracket) {
      const inner = bracket[1].trim();
      const level = tokenLevel(inner);
      if (level) return level;
      // A bracketed timestamp or component tag is a structural prefix.
      const innerTimestamp = TIMESTAMP.exec(inner);
      const innerJson = JSON_LEVEL.exec(inner);
      if (innerTimestamp || innerJson || /^[A-Za-z0-9_.:/@ -]+$/.test(inner)) {
        rest = rest.slice(bracket[0].length);
        continue;
      }
      return "other";
    }
    const word = /^([A-Za-z]+)(?=$|[\s|:,=-])/.exec(rest);
    if (word) {
      const level = tokenLevel(word[1]);
      if (level) return level;
      // Unknown leading word: could be a logger name, but for detection only
      // structural tokens count, so stop rather than hunting in the message.
      return "other";
    }
    break;
  }
  return "other";
}
