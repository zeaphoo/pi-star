import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  dropMentionText,
  fileUploadItems,
  isHiddenEntryName,
  pickedFolderItems,
  splitDroppedItems,
  summarizeNames,
  uploadTopEntries,
  uploadTotalBytes,
} = await jiti.import("./file-upload-client.ts");

const file = (name, type = "") => new File(["x"], name, { type });

test("a chat drop attaches images and uploads everything else, folders included", () => {
  const photo = file("photo.png", "image/png");
  const notes = file("notes.md", "text/markdown");
  const data = file("data.bin");
  const folder = { kind: "folder", name: "src", entry: { name: "src", isFile: false, isDirectory: true, createReader() {} } };
  const result = splitDroppedItems([
    { kind: "file", file: photo },
    { kind: "file", file: notes },
    folder,
    { kind: "file", file: data },
  ]);
  assert.deepEqual(result.images, [photo]);
  assert.deepEqual(result.uploads, [{ kind: "file", file: notes }, folder, { kind: "file", file: data }]);
});

test("mentions follow the drop order and only name files now in the working directory", () => {
  const items = fileUploadItems([file("b.txt"), file("my notes.md"), file("failed.log"), file("a.txt")]);
  assert.equal(
    dropMentionText(items, ["a.txt", "my notes.md", "b.txt"]),
    '@b.txt @"my notes.md" @a.txt ',
  );
  assert.equal(dropMentionText(items, []), "");
});

test("a folder's files are mentioned once, as their top folder", () => {
  const items = [
    { file: file("a.ts"), path: "pkg/src/a.ts" },
    { file: file("b.ts"), path: "pkg/src/b.ts" },
    { file: file("README.md"), path: "pkg/README.md" },
    { file: file("c.txt"), path: "c.txt" },
  ];
  assert.deepEqual(uploadTopEntries(items.map((item) => item.path)), [
    { path: "pkg", isDir: true },
    { path: "c.txt", isDir: false },
  ]);
  assert.equal(
    dropMentionText(items, items.map((item) => item.path)),
    "@pkg/ @c.txt ",
  );
});

test("a picked folder keeps its structure and leaves dot entries out", () => {
  const picked = [
    Object.assign(file("a.ts"), { webkitRelativePath: "pkg/src/a.ts" }),
    Object.assign(file(".DS_Store"), { webkitRelativePath: "pkg/.DS_Store" }),
    Object.assign(file("b.ts"), { webkitRelativePath: "pkg/.git/b.ts" }),
    Object.assign(file("c.ts"), { webkitRelativePath: "pkg/c.ts" }),
  ];
  assert.deepEqual(pickedFolderItems(picked).map((item) => item.path), ["pkg/src/a.ts", "pkg/c.ts"]);
  assert.ok(isHiddenEntryName(".git"));
  assert.ok(!isHiddenEntryName("git"));
});

test("the upload's total and its names are summarized for the 100 MB check and its notices", () => {
  const items = [{ file: file("a"), path: "a" }, { file: file("b"), path: "b" }];
  assert.equal(uploadTotalBytes(items), 2);
  assert.equal(summarizeNames(["a", "b"], () => ""), "a, b");
  assert.equal(summarizeNames(["a", "b", "c", "d", "e", "f"], (count) => `and ${count} more`), "a, b, c, d, e and 1 more");
});
