import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { filterShortcutCommands, groupByCategory } = await jiti.import("./search.ts");
const { COMMAND_BY_ID } = await jiti.import("./registry.ts");

function item(id, label, chords = [], keycaps = chords) {
  return {
    command: COMMAND_BY_ID[id],
    label,
    chords,
    keycaps,
    locked: false,
    available: true,
  };
}

test("searches localized label, English aliases, raw chords and keycaps", () => {
  const items = [
    item("view.terminal", "Terminal", ["Mod+5"], ["⌘5"]),
    item("view.chat", "Chat", ["Mod+1"], ["⌘1"]),
    item("command.palette", "Command palette", ["Mod+Shift+P"], ["⇧⌘P"]),
  ];
  assert.deepEqual(filterShortcutCommands(items, "terminal").map((x) => x.command.id), ["view.terminal"]);
  assert.deepEqual(filterShortcutCommands(items, "palette").map((x) => x.command.id), ["command.palette"]);
  assert.deepEqual(filterShortcutCommands(items, "⌘1").map((x) => x.command.id), ["view.chat"]);
  assert.deepEqual(filterShortcutCommands(items, "Chat").map((x) => x.command.id), ["view.chat"]);
  assert.equal(filterShortcutCommands(items, "nothing").length, 0);
  assert.equal(filterShortcutCommands(items, "  ").length, 3);
});

test("groups in category order", () => {
  const items = [
    item("tab.close", "Close tab"),
    item("session.new", "New session"),
    item("view.code", "Switch to Code"),
  ];
  const groups = groupByCategory(items);
  assert.deepEqual(groups.map((g) => g.category), ["global", "view", "tabs"]);
});
