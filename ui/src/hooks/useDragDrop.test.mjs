import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { droppedItems, hasDraggedFiles, resolveDroppedItems } = await jiti.import("./useDragDrop.ts");
const { droppedLocalPaths, fileUriToPath } = await jiti.import("../lib/local-file-drop.ts");
const { collectDroppedItems } = await jiti.import("../lib/file-upload-client.ts");

const file = (name) => new File(["x"], name);

/** A drop's DataTransfer as Chrome hands it over: a folder comes as an entry and a File of its own. */
function dataTransfer(entries) {
  return {
    items: entries.map(({ name, folder }) => ({
      kind: "file",
      webkitGetAsEntry: () => ({ name, isDirectory: folder === true }),
      getAsFile: () => file(name),
    })),
    files: entries.map(({ name }) => file(name)),
  };
}

test("a dropped folder is told apart from the files beside it", () => {
  const items = droppedItems(dataTransfer([{ name: "notes.md" }, { name: "src", folder: true }, { name: "data.bin" }]));
  assert.deepEqual(items.map((item) => (item.kind === "folder" ? `folder:${item.name}` : `file:${item.file.name}`)), [
    "file:notes.md",
    "folder:src",
    "file:data.bin",
  ]);
});

test("without item entries the drop falls back to its file list", () => {
  const items = droppedItems({ items: [], files: [file("a.txt")] });
  assert.deepEqual(items.map((item) => item.kind === "file" && item.file.name), ["a.txt"]);
});

test("WebKit file drags are recognized from types when items are empty", () => {
  assert.equal(hasDraggedFiles({ types: ["Files"], items: [], files: [] }), true);
  assert.equal(hasDraggedFiles({ types: ["text/plain"], items: [], files: [] }), false);
});

test("file drags whose items expose files are recognized even without the Files type", () => {
  assert.equal(hasDraggedFiles({ types: [], items: [{ kind: "file" }], files: [] }), true);
  assert.equal(hasDraggedFiles(null), false);
});

test("WebKitGTK URI drags are recognized without the Files type or File items", () => {
  assert.equal(hasDraggedFiles({ types: ["text/uri-list", "text/html"], items: [], files: [] }), true);
  assert.equal(hasDraggedFiles({ types: ["text/plain", "text/html"], items: [], files: [] }), false);
});

test("file URIs are decoded into local paths and non-local hosts are rejected", () => {
  assert.equal(fileUriToPath("file:///tmp/a%20b/photo.png"), "/tmp/a b/photo.png");
  assert.equal(fileUriToPath("file://localhost/tmp/a.txt"), "/tmp/a.txt");
  assert.equal(fileUriToPath("file://fileserver/share/a.txt"), null);
  assert.equal(fileUriToPath("https://example.com/a.txt"), null);
});

test("a WebKitGTK html drag yields the dropped file's local path", () => {
  const dataTransfer = {
    types: ["text/uri-list", "text/html"],
    items: [],
    files: [],
    getData: (format) => format === "text/html"
      ? '<a style="color: red">file:///tmp/webkit/files/photo.png</a>'
      : "",
  };
  assert.deepEqual(droppedLocalPaths(dataTransfer), ["/tmp/webkit/files/photo.png"]);
});

test("URI lists keep comments and duplicates out", () => {
  const dataTransfer = {
    types: ["text/uri-list"],
    items: [],
    files: [],
    getData: (format) => format === "text/uri-list"
      ? "# comment\r\nfile:///tmp/a.png\r\nfile:///tmp/a.png\r\nhttps://example.com/x\r\n"
      : "",
  };
  assert.deepEqual(droppedLocalPaths(dataTransfer), ["/tmp/a.png"]);
});

test("local file drops become File objects, and folders resolve their entries", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    calls.push(url);
    if (url === "/api/local-files/stat") {
      const { path } = JSON.parse(init.body);
      const stat = path === "/tmp/album"
        ? {
          kind: "dir", name: "album", path,
          entries: [{ kind: "file", name: "photo.png", path: "/tmp/album/photo.png", size: 3, mime: "image/png" }],
        }
        : { kind: "file", name: "photo.png", path, size: 3, mime: "image/png" };
      return new Response(JSON.stringify(stat), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.startsWith("/api/local-files/content?")) {
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "Content-Type": "image/png" } });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  try {
    const dataTransfer = (path) => ({
      types: ["text/uri-list", "text/html"],
      items: [],
      files: [],
      getData: (format) => format === "text/uri-list" ? `file://${path}` : "",
    });
    const files = await resolveDroppedItems(dataTransfer("/tmp/photo.png"));
    assert.equal(files.length, 1);
    assert.equal(files[0].kind, "file");
    assert.equal(files[0].file.name, "photo.png");
    assert.equal(files[0].file.type, "image/png");
    assert.equal(files[0].file.size, 3);

    const folders = await resolveDroppedItems(dataTransfer("/tmp/album"));
    assert.equal(folders.length, 1);
    assert.equal(folders[0].kind, "folder");
    const collected = await collectDroppedItems(folders);
    assert.deepEqual(collected.items.map((item) => item.path), ["album/photo.png"]);
    assert.equal(collected.items[0].file.size, 3);
    assert.ok(calls.includes("/api/local-files/content?path=%2Ftmp%2Fphoto.png"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
