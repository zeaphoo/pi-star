import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { TurnChanges, TurnArtifacts } = await jiti.import("./TurnChanges.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

function render(props) {
  return renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(TurnChanges, props)),
  );
}

function renderArtifacts(props) {
  return renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(TurnArtifacts, props)),
  );
}

test("renders turn artifacts without a final answer", () => {
  const withCheckpoint = renderArtifacts({
    checkpoint: {
      sessionId: "s1",
      oid: "turn-1",
      files: [{ filePath: "/repo/generated.ts", status: "modified" }],
    },
  });
  assert.match(withCheckpoint, /generated\.ts/);
  assert.match(withCheckpoint, /Files changed|改动的文件/);

  const withFallback = renderArtifacts({
    writtenFiles: [{ filePath: "/repo/written.ts" }],
  });
  assert.match(withFallback, /written\.ts/);
  assert.equal(renderArtifacts({ writtenFiles: [] }), "");
});

test("shows the written-file fallback while the turn status is unresolved", () => {
  const html = render({
    sessionId: "s1",
    oid: "turn-1",
    fallbackFiles: [{ filePath: "/repo/a.ts" }],
    onOpenTurnFile() {},
  });
  assert.match(html, /a\.ts/);
});

test("renders nothing for a turn with no files and no fallback", () => {
  const html = render({ sessionId: "s1", oid: "turn-1" });
  assert.equal(html, "");
});

test("renders the checkpoint's embedded files without waiting for status", () => {
  const html = render({
    sessionId: "s1",
    oid: "turn-1",
    files: [{ filePath: "/repo/generated.ts", status: "modified" }],
  });
  assert.match(html, /generated\.ts/);
  assert.match(html, /Files changed|改动的文件/);
});

test("an embedded empty file list is authoritative over the written-file fallback", () => {
  const html = render({
    sessionId: "s1",
    oid: "turn-1",
    files: [],
    fallbackFiles: [{ filePath: "/repo/written.ts" }],
  });
  assert.doesNotMatch(html, /written\.ts/);
});

test("renders added, modified, deleted and renamed checkpoint files", () => {
  const html = render({
    sessionId: "s1",
    oid: "turn-2",
    files: [
      { filePath: "/repo/added.ts", status: "added" },
      { filePath: "/repo/modified.ts", status: "modified" },
      { filePath: "/repo/deleted.ts", status: "deleted" },
      { filePath: "/repo/renamed.ts", originalPath: "/repo/original.ts", status: "renamed" },
    ],
    onOpenTurnFile() {},
  });
  assert.match(html, /added\.ts/);
  assert.match(html, /modified\.ts/);
  assert.match(html, /deleted\.ts/);
  assert.match(html, /renamed\.ts/);
  // Rename chips explain both sides in their tooltip.
  assert.match(html, /title="\/repo\/original\.ts → \/repo\/renamed\.ts"/);
  assert.match(html, /Added/);
  assert.match(html, /Modified/);
  assert.match(html, /Deleted/);
  assert.match(html, /Renamed/);
});

test("a long changed-file list starts folded and can be folded again", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("./TurnChanges.tsx", import.meta.url), "utf8");
  assert.match(source, /const MAX_CHIPS = 12;/);
  assert.match(source, /aria-expanded={expanded}/);
  assert.match(source, /t\("i18n\.collapse"\)/);
  const files = Array.from({ length: 14 }, (_, index) => ({
    filePath: `/repo/file-${index + 1}.ts`,
    status: "modified",
  }));
  const html = render({ sessionId: "s1", oid: "turn-1", files });
  assert.match(html, /file-12\.ts/);
  assert.doesNotMatch(html, /file-13\.ts/);
  assert.doesNotMatch(html, /file-14\.ts/);
  assert.match(html, /\+2 more/);
});

test("the turn UI is keyed by oid and never offers restore or discard", async () => {
  const { readFile } = await import("node:fs/promises");
  const changes = await readFile(new URL("./TurnChanges.tsx", import.meta.url), "utf8");
  const files = await readFile(new URL("./TurnFiles.tsx", import.meta.url), "utf8");
  const appShell = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
  const chatWindow = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
  const viewer = await readFile(new URL("./FileViewer.tsx", import.meta.url), "utf8");
  // Same file in two turns keeps two cache/request keys and two tab ids.
  assert.match(changes, /const key = `\$\{sessionId\}:\$\{oid\}`;/);
  assert.match(changes, /prefetchCheckpointDiff\(sessionId, oid, file\.filePath\)/);
  assert.match(appShell, /const tabId = `turn:\$\{source\.oid\}:\$\{filePathInTreeForm\}`;/);
  assert.match(appShell, /diffSource: source/);
  assert.match(chatWindow, /turnCheckpoints\.get\(entryIds\[idx\]\)/);
  // Checkpoint reads use the checkpoint routes, not Git's.
  assert.match(viewer, /\/checkpoints\/diff\?/);
  assert.match(viewer, /\/checkpoints\/blob\?/);
  assert.match(viewer, /\/checkpoints\/status\?/);
  // No restore/discard/rollback affordance in the turn change UI.
  for (const source of [changes, files]) {
    assert.doesNotMatch(source, /\b(restore|rollback|discard)\b/i);
  }
});
