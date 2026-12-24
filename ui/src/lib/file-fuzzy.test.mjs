import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
async function loadSubject() {
  return jiti.import("./file-fuzzy.ts");
}
const { isOutsideCwdPathQuery } = await jiti.import("./at-path.ts");

test("builds closed file mentions and quotes paths containing spaces", async () => {
  const { buildAtMentionText, buildFileAtMentionsText } = await loadSubject();

  assert.equal(buildAtMentionText("notes/todo.md", false), "notes/todo.md ");
  assert.equal(buildAtMentionText("project files/design brief.md", false), "\"project files/design brief.md\" ");
  assert.equal(
    buildFileAtMentionsText(["notes/todo.md", "project files/design brief.md"]),
    "notes/todo.md \"project files/design brief.md\" ",
  );
});

test("builds line-scoped file mentions", async () => {
  const { buildFileLineMentionText } = await loadSubject();

  assert.equal(buildFileLineMentionText("src/app.ts", 12, 12), "src/app.ts:12 ");
  assert.equal(buildFileLineMentionText("src/app.ts", 18, 12), "src/app.ts:12-18 ");
  assert.equal(
    buildFileLineMentionText("project files/app.ts", 3, 9),
    "\"project files/app.ts\":3-9 ",
  );
  assert.equal(buildFileLineMentionText("src/app.ts", 0, 0), "src/app.ts:1 ");
});

test("a listed directory is inserted under its typed prefix and leaves the menu open", async () => {
  const { buildAtInsertText, extractAtQuery, nextAtQuery } = await loadSubject();
  // What the composer does with a folder row picked for the @ token ending `draft`.
  const pick = (draft, path) => {
    const token = extractAtQuery(draft);
    const { text, cursorOffset } = buildAtInsertText(path, true, token.quoted);
    const before = draft.slice(0, token.start);
    const caret = before.length + cursorOffset;
    const value = before + text;
    return { value, caret, query: nextAtQuery({ ...token, folder: { before, inserted: text.slice(0, cursorOffset) } }, value, caret) };
  };

  const dir = pick("see @../sh", "../shared");
  assert.equal(dir.value, "see ../shared/");
  assert.equal(dir.query.start, 4);
  assert.equal(dir.query.query, "../shared/");
  assert.equal(isOutsideCwdPathQuery(dir.query.query), true);
  // Typing on narrows it; a space, an edit of the folder or of the text before it ends it.
  const typed = nextAtQuery(dir.query, "see ../shared/ap", 16);
  assert.equal(typed.query, "../shared/ap");
  assert.equal(nextAtQuery(typed, "see ../shared/ap ", 17), null);
  assert.equal(nextAtQuery(typed, "see ../shared", 13), null);
  assert.equal(nextAtQuery(typed, "sea ../shared/ap", 16), null);
  // Without a picked folder the same text is no token, and a new @ opens the menu again.
  assert.equal(nextAtQuery(null, "see ../shared/", 14), null);
  assert.equal(nextAtQuery(typed, "see ../shared/ @li", 18).query, "li");

  // A listed file closes the mention the way an index entry does.
  assert.deepEqual(buildAtInsertText("../shared/app.ts", false), {
    text: "../shared/app.ts ",
    cursorOffset: 17,
  });

  // A backspace over the space after a file continues its token; a second one ends it.
  const file = { start: 4, query: "", quoted: false, folder: { before: "see ", inserted: "src/app.ts" } };
  assert.equal(nextAtQuery(file, "see src/app.ts", 14).query, "src/app.ts");
  assert.equal(nextAtQuery(file, "see src/app.t", 13), null);
  assert.equal(nextAtQuery(file, "see src/app.ts x", 16), null);

  // Spaces keep the quoted form; the caret sits before the closing quote so
  // typing and the next completion stay inside the quoted token.
  const quotedDir = pick("@~/My", "~/My Docs");
  assert.equal(quotedDir.value, '"~/My Docs/"');
  assert.equal(quotedDir.caret, 11);
  assert.equal(quotedDir.query.query, "~/My Docs/");
  assert.equal(quotedDir.query.quoted, true);
  assert.equal(isOutsideCwdPathQuery(quotedDir.query.query), true);
  assert.equal(nextAtQuery(quotedDir.query, quotedDir.value, 12), null);
  assert.equal(buildAtInsertText("~/My Docs/read me.md", false).text, '"~/My Docs/read me.md" ');
});

test("a path that starts the prompt never reads as a command", async () => {
  const { buildAtInsertText, buildAtMentionText, buildFileLineMentionText } = await loadSubject();
  assert.equal(buildAtMentionText("!date", false), "./!date ");
  assert.equal(buildAtInsertText("/export", false).text, '"/export" ');
  assert.equal(buildFileLineMentionText("/export", 2, 2), '"/export":2 ');
  assert.equal(buildAtMentionText("/etc/hosts", false), "/etc/hosts ");
});
