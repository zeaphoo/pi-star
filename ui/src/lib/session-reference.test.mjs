import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// `@/` paths resolve as the app's tsconfig maps them (api-fetch is imported
// at the top of the module under test).
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  buildReferenceBlock,
  expandSessionReferences,
  findSessionReferences,
  messageSegments,
  sessionReferenceToken,
  TOTAL_REFERENCE_MAX_CHARS,
} = await jiti.import("./session-reference.ts");

const ID = "11111111-2222-3333-4444-555555555555";

const session = {
  id: ID,
  path: "/home/me/.pi/agent/sessions/repo/s1.jsonl",
  title: "Fix the reconnect race",
  cwd: "/home/me/repo",
  modified: "2026-11-28T10:00:00Z",
  markdown: "User: hi\n\nAssistant: hello",
  messageCount: 2,
  omittedMessages: 0,
};

const resolve = async (id) => (id === ID ? session : null);

test("the composer writes a compact token that survives the draft", () => {
  assert.equal(
    sessionReferenceToken({ id: ID, title: "Fix the reconnect race" }),
    `[Fix the reconnect race](#session:${ID})`,
  );
  // A multi-line title (an unnamed session's first message) becomes one line,
  // and brackets become spaces so the token reads back.
  assert.equal(
    sessionReferenceToken({ id: ID, title: "line one\nline [two]" }),
    `[line one line  two ](#session:${ID})`,
  );
  assert.equal(
    sessionReferenceToken({ id: ID, title: "   " }),
    `[${ID.slice(0, 8)}](#session:${ID})`,
  );
});

test("backticks in the title never put a token inside a code span", () => {
  // An unnamed session's title is its first message, cut at 500 characters, so
  // it can hold an odd backtick. Paired with the next title's, or with one in
  // the user's text, it opened an inline code span over the next token, which
  // the server then left unexpanded.
  assert.equal(
    sessionReferenceToken({ id: ID, title: "why does `npm run dev fail" }),
    `[why does  npm run dev fail](#session:${ID})`,
  );
  assert.equal(sessionReferenceToken({ id: ID, title: "the ` key" }), `[the   key](#session:${ID})`);
});

test("a token inside code or escaped stays text", () => {
  const token = sessionReferenceToken({ id: ID, title: "quoted" });
  for (const text of [
    "```\n" + token + "\n```",
    "run `" + token + "` first",
    "    " + token,
    "\\" + token,
  ]) {
    assert.equal(findSessionReferences(text)[0]?.protected, true, text);
  }
  assert.equal(findSessionReferences("see " + token)[0]?.protected, false);
});

test("sending expands each reference into the block the model reads", async () => {
  const token = sessionReferenceToken({ id: ID, title: "quoted" });
  const sent = await expandSessionReferences(`Compare with\n\n${token}`, resolve);
  assert.ok(sent.startsWith("Compare with\n\n<session-reference "));
  // The tag carries what the chat reads back; the body is the transcript and
  // the path the agent may open.
  assert.match(sent, new RegExp(`id="${ID}"`));
  assert.match(sent, /title="Fix the reconnect race"/);
  assert.match(sent, /path="\/home\/me\/\.pi\/agent\/sessions\/repo\/s1\.jsonl"/);
  assert.match(sent, /messages="2"/);
  assert.match(sent, /Quoted from an earlier conversation for background only/);
  assert.match(sent, /User: hi\n\nAssistant: hello\n<\/session-reference>$/);
});

test("an unreadable session is named, never dropped", async () => {
  const token = sessionReferenceToken({ id: ID, title: "gone" });
  const sent = await expandSessionReferences(token, async () => null);
  assert.equal(sent, "(A referenced session could not be read: gone.)");
});

test("the references share one budget, taken in order", async () => {
  const token = sessionReferenceToken({ id: ID, title: "quoted" });
  const sent = await expandSessionReferences(`${token}\n\n${token}`, resolve, { maxChars: 300 });
  // The first spends the budget; the second is named as unquoted.
  assert.match(sent, /<session-reference /);
  assert.match(sent, /reference budget is used up: quoted\./);
  assert.ok(TOTAL_REFERENCE_MAX_CHARS > 300);
});

test("a sent message reads back into text and reference segments", () => {
  const token = sessionReferenceToken({ id: ID, title: "quoted" });
  const block = buildReferenceBlock(session, "quoted");
  const segments = messageSegments(`Look here\n\n${block}\n\nand then this`);
  assert.deepEqual(segments.map((segment) => segment.kind), ["text", "reference", "text"]);
  assert.equal(segments[0].text, "Look here");
  assert.equal(segments[2].text, "and then this");
  const reference = segments[1].reference;
  assert.equal(reference.title, "Fix the reconnect race");
  assert.equal(reference.id, ID);
  assert.equal(reference.messages, 2);
  assert.equal(reference.omitted, 0);
  assert.match(reference.body, /User: hi/);
  // A message that only mentions the tag in prose has no block.
  assert.deepEqual(messageSegments(`a bare <session-reference ${token}> mention`).map((segment) => segment.kind), ["text"]);
});
