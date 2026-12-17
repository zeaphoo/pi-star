import { apiFetch, apiJson } from "./api-fetch";
import {
  MAX_UPLOAD_TOTAL_BYTES,
  type DroppedFileEntry,
  type DroppedFolderEntry,
  type DroppedItem,
} from "./file-upload-client";

interface LocalStat {
  kind: "file" | "dir";
  name: string;
  path: string;
  size?: number;
  mime?: string;
  entries?: LocalStat[];
}

const FILE_URI_PATTERN = /file:\/\/[^\s"'<>]+/g;

/** Decode the handful of entities a serialized anchor's text or href can carry. */
function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

/**
 * The `file://` URIs a drop carries outside regular `File` items.
 *
 * WebKitGTK can drag a file from Nautilus with only string data: the URI
 * arrives in `text/html` (sometimes `text/uri-list`) while `dataTransfer.files`
 * and every `File` item stay empty. Reads both shapes into absolute URIs.
 */
export function fileUrisFromDropData(dataTransfer: DataTransfer): string[] {
  const uris: string[] = [];
  const add = (value: string) => {
    const uri = value.trim();
    if (uri.startsWith("file://") && !uris.includes(uri)) uris.push(uri);
  };

  let uriList = "";
  try {
    uriList = dataTransfer.getData("text/uri-list");
  } catch {
    // A browser may reject getData for an unavailable format.
  }
  for (const line of uriList.split(/\r?\n/)) {
    const value = line.trim();
    if (!value || value.startsWith("#")) continue;
    add(value);
  }

  let html = "";
  try {
    html = dataTransfer.getData("text/html");
  } catch {
    // Same as above.
  }
  if (html) {
    for (const match of decodeHtmlEntities(html).matchAll(FILE_URI_PATTERN)) add(match[0]);
  }
  return uris;
}

/** Turn a local `file://` URI into the filesystem path the server can read. */
export function fileUriToPath(uri: string): string | null {
  if (!uri.startsWith("file://")) return null;
  try {
    const url = new URL(uri);
    if (url.protocol !== "file:") return null;
    if (url.hostname && url.hostname.toLowerCase() !== "localhost") return null;
    let path = decodeURIComponent(url.pathname);
    if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
    return path || null;
  } catch {
    return null;
  }
}

/** Absolute filesystem paths carried by a WebKit-style file drop. */
export function droppedLocalPaths(dataTransfer: DataTransfer): string[] {
  const paths: string[] = [];
  for (const uri of fileUrisFromDropData(dataTransfer)) {
    const path = fileUriToPath(uri);
    if (path && !paths.includes(path)) paths.push(path);
  }
  return paths;
}

async function statLocalPath(path: string): Promise<LocalStat> {
  return apiJson<LocalStat>("/api/local-files/stat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
  });
}

async function fetchLocalFile(info: LocalStat): Promise<File> {
  if ((info.size ?? 0) > MAX_UPLOAD_TOTAL_BYTES) {
    throw new Error(`${info.name} is larger than 100MB`);
  }
  const response = await apiFetch(
    `/api/local-files/content?path=${encodeURIComponent(info.path)}`,
    { timeoutMs: 120_000 },
  );
  if (!response.ok) {
    const data = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(data?.error ?? `HTTP ${response.status}`);
  }
  const blob = await response.blob();
  return new File([blob], info.name, {
    type: info.mime || blob.type || "application/octet-stream",
  });
}

function localFileEntry(info: LocalStat): DroppedFileEntry {
  return {
    name: info.name,
    isFile: true,
    isDirectory: false,
    file(success, failure) {
      void fetchLocalFile(info).then(success, (error) => failure?.(error));
    },
  };
}

function localFolderEntry(info: LocalStat): DroppedFolderEntry {
  return {
    name: info.name,
    isFile: false,
    isDirectory: true,
    createReader() {
      let entries = info.entries;
      let delivered = false;
      return {
        readEntries(success, failure) {
          if (delivered) {
            success([]);
            return;
          }
          const load = entries
            ? Promise.resolve(entries)
            : statLocalPath(info.path).then((latest) => {
              if (latest.kind !== "dir") throw new Error(`${info.name} is not a folder`);
              entries = latest.entries ?? [];
              return entries;
            });
          void load.then((list) => {
            delivered = true;
            success(list.map((entry) => entry.kind === "dir" ? localFolderEntry(entry) : localFileEntry(entry)));
          }, (error) => failure?.(error));
        },
      };
    },
  };
}

/**
 * Read local paths dropped by WebKitGTK into the same file/folder objects a
 * regular browser drop supplies, so the upload and attachment paths stay shared.
 */
export async function localDroppedItems(paths: readonly string[]): Promise<DroppedItem[]> {
  const items: DroppedItem[] = [];
  for (const path of paths) {
    const info = await statLocalPath(path);
    if (info.kind === "dir") {
      items.push({ kind: "folder", name: info.name, entry: localFolderEntry(info) });
    } else {
      items.push({ kind: "file", file: await fetchLocalFile(info) });
    }
  }
  return items;
}
