import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { TurnChanges } = await jiti.import("./TurnChanges.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

function render(props) {
  return renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(TurnChanges, props)),
  );
}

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
