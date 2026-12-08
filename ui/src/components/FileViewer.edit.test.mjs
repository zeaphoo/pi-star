import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./FileViewer.tsx", import.meta.url), "utf8");
const editorSource = await readFile(new URL("./FileEditor.tsx", import.meta.url), "utf8");
const codeMirrorSource = await readFile(new URL("./FileCodeEditor.tsx", import.meta.url), "utf8");

test("the viewer offers Edit and reads the whole file through type=edit", () => {
  assert.match(source, /!editing && !isBinary && !isDeletedDiff/);
  assert.match(source, /\/api\/files\/\$\{encodeFilePathForApi\(filePath\)\}\?type=edit/);
  assert.match(source, /startFileDraft\(filePath/);
  assert.match(source, /files\.editOutsideConfirm/);
  assert.match(source, /files\.outsideProject/);
});

test("saving stays in the editor and sends the base hash and outside confirmation", () => {
  assert.match(source, /current\.external \? "\?type=write&confirmExternal=1" : "\?type=write"/);
  assert.match(source, /body: JSON\.stringify\(\{ text, base: current\.base \}\)/);
  assert.match(source, /markFileDraftSaved\(filePath, text, data\.sha256\)/);
  // Save-and-stay: only Cancel ends the draft.
  assert.doesNotMatch(source, /markFileDraftSaved\([^)]*\);\s*endFileDraft/);
  assert.match(source, /endFileDraft\(filePath\)/);
  assert.match(source, /markFileDraftConflict\(filePath\)/);
  assert.match(source, /replaceFileDraft\(filePath/);
  assert.match(source, /setFileDraftText\(filePath, text\)/);
});

test("editing warns about a running agent without gating the editor", () => {
  assert.match(source, /useAgentRunning\(editing\)/);
  assert.match(source, /files\.agentRunningWarning/);
  assert.doesNotMatch(source, /withFileMutationQueue|with_file_mutation_queue/);
});

test("CodeMirror is a standalone module loaded on demand, with a textarea fallback", () => {
  assert.match(editorSource, /import\("\.\/FileCodeEditor"\)/);
  assert.match(editorSource, /FileTextEditor/);
  assert.match(codeMirrorSource, /export function FileCodeEditor/);
  assert.match(codeMirrorSource, /Mod-s/);
  assert.match(codeMirrorSource, /EditorView\.theme/);
  assert.match(codeMirrorSource, /loadLanguage/);
  assert.match(codeMirrorSource, /MAX_PARSED_CHARS/);
});
