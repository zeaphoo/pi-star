import { injectIntoHead, injectSandboxedHtmlPolyfill } from "./html-sandbox-polyfill";

/**
 * Marks a document this module already prepared. A preview is rebuilt when the
 * file changes, but never twice for one change.
 */
export const PREVIEW_BASE_MARKER = "data-pi-star-preview-base";

/**
 * An HTML preview is a `srcdoc` page: a document with an opaque origin whose
 * relative URLs resolve against the app's own URL. Left alone it asks the app
 * for `/src/main.jsx` — the app's page, or a CORS refusal — instead of the
 * previewed project's file. The server hands the read a capability URL for the
 * file's directory (`previewBase`).
 *
 * Every URL attribute is made absolute under it, and a `<base>` is added for
 * URLs built at run time. The attributes cannot rely on the `<base>` alone:
 * Chromium's preload scanner resolves a `srcdoc` script against the parent's
 * URL before the parser applies `<base>`, so the page would still log the CORS
 * refusal while the module itself loaded.
 */
export function htmlPreviewDocument(html: string, previewBase?: string | null): string {
  if (!html || !previewBase) return injectSandboxedHtmlPolyfill(html);
  if (html.includes(PREVIEW_BASE_MARKER)) return html;
  // A document that declares its own base has said where its URLs belong.
  if (documentHasBase(html)) return injectSandboxedHtmlPolyfill(html);
  const base = previewBase.endsWith("/") ? previewBase : `${previewBase}/`;
  const withBase = injectIntoHead(
    injectSandboxedHtmlPolyfill(rewriteAssetUrls(html, base)),
    `<base href="${escapeAttribute(base)}" ${PREVIEW_BASE_MARKER}>`,
  );
  return withBase;
}

const TAG = /<!--[\s\S]*?-->|<([a-zA-Z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
const SCRIPT_OR_STYLE = /(<(script|style)\b(?:"[^"]*"|'[^']*'|[^>"'])*>)([\s\S]*?)(<\/\2\s*>)/gi;
const URL_ATTRIBUTE =
  /(\s)((?:xlink:)?(?:src|href|poster|data|srcset))\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

/** Make every URL attribute point at the preview base. */
function rewriteAssetUrls(html: string, base: string): string {
  return mapOutsideScriptAndStyle(html, (chunk) => rewriteTags(chunk, base));
}

/** A real `<base>` element, not one written in a comment or a script string. */
function documentHasBase(html: string): boolean {
  let found = false;
  mapOutsideScriptAndStyle(html, (chunk) => {
    if (!found && /<base[\s/>]/i.test(chunk.replace(/<!--[\s\S]*?-->/g, ""))) found = true;
    return chunk;
  });
  return found;
}

/**
 * Apply `map` to the markup around script and style bodies, and to their
 * opening tags, but not to the bodies themselves: a `<` in a JavaScript string
 * is not a tag, and a URL in JavaScript is not an attribute.
 */
function mapOutsideScriptAndStyle(html: string, map: (chunk: string) => string): string {
  let out = "";
  let last = 0;
  for (const match of html.matchAll(SCRIPT_OR_STYLE)) {
    const index = match.index ?? 0;
    out += map(html.slice(last, index));
    out += map(match[1]) + match[3] + match[4];
    last = index + match[0].length;
  }
  return out + map(html.slice(last));
}

function rewriteTags(chunk: string, base: string): string {
  return chunk.replace(TAG, (tag, name: string | undefined, attributes: string | undefined) => {
    if (!name || attributes === undefined) return tag;
    return `<${name}${rewriteAttributes(attributes, base)}>`;
  });
}

function rewriteAttributes(attributes: string, base: string): string {
  return attributes.replace(URL_ATTRIBUTE, (match, space, name, doubleQuoted, singleQuoted) => {
    const value: string = doubleQuoted ?? singleQuoted;
    const rewritten = name.toLowerCase() === "srcset"
      ? rewriteSrcset(value, base)
      : rewriteUrl(value, base);
    return rewritten === value ? match : `${space}${name}="${rewritten}"`;
  });
}

function rewriteUrl(value: string, base: string): string {
  const url = value.trim();
  if (!url || url.startsWith("#") || url.startsWith("?") || url.startsWith("//")) return value;
  // `https:`, `data:`, `mailto:` and friends already name their own place.
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url) || url.startsWith(base)) return value;
  if (url.startsWith("/")) return base + url.replace(/^\/+/, "");
  try {
    const resolved = new URL(url, `http://preview.invalid${base}`);
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return value;
  }
}

function rewriteSrcset(value: string, base: string): string {
  // A candidate URL is either one with its own scheme — a `data:` URL may hold
  // commas — or a token up to the next comma. The descriptor after it stays.
  return value.replace(
    /(^|,)(\s*)([a-zA-Z][a-zA-Z0-9+.-]*:[^\s]*|[^\s,]+)/g,
    (_match, separator, space, url) => `${separator}${space}${rewriteUrl(url, base)}`,
  );
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}
