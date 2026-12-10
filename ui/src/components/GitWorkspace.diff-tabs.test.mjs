import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./GitWorkspace.tsx", import.meta.url), "utf8");

test("both panes read the view of the tab on screen", () => {
  // A pane given the whole diff's state instead of its own tab's would forget
  // what was open the moment the reader looked at another file.
  assert.equal((source.match(/fold=\{diffFold\}/g) ?? []).length, 2);
  assert.equal((source.match(/widePatch=\{activeView\.wide\}/g) ?? []).length, 2);
  assert.match(source, /const activeView = \(activeTab \? views\[activeTab\.key\] : undefined\) \?\? EMPTY_TAB_VIEW;/);
});

test("the strip is the pane's own tabs, and a press on one switches to it", () => {
  assert.match(source, /const paneTabs = useMemo\(\(\) => tabs\.filter\(\(tab\) => tab\.kind === state\.tab\), \[tabs, state\.tab\]\);/);
  assert.match(source, /<TabBar[\s\S]*?activeTabId=\{activeKey \?\? ""\}[\s\S]*?onSelectTab=\{activateTab\}[\s\S]*?onCloseTab=\{closeTab\}/);
  // Nothing is drawn for a pane with no file open, and the strip goes straight
  // on top of the diff — in either tab, whatever else that pane has around it.
  assert.match(source, /const diffHeader = paneTabs\.length === 0 \? null : \(/);
  assert.equal((source.match(/diffHeader=\{diffHeader\}/g) ?? []).length, 2);
  assert.equal((source.match(/^\s*\{diffHeader\}$/gm) ?? []).length, 2);
});

test("a single click looks at a file and a double click keeps it", () => {
  // Both rails pass the double click through as a pin; the file row itself is
  // what a reader clicks twice.
  assert.match(source, /onDoubleClick=\{\(\) => \{\n\s+if \(!directory\) onSelectFile\(file\.filePath, scope, true\);/);
  assert.match(source, /onDoubleClick=\{\(\) => onSelectFile\(file, true\)\}/);
  assert.match(source, /preview: !pin,\n\s+\}, Boolean\(pin\)\)/);
});

test("a tab's runs are kept for when the reader comes back", () => {
  // Views outlive their tab, so a file glanced at and closed opens again where
  // it stopped; only a repository change throws them away.
  assert.match(source, /const patchView = useCallback\(\(key: string \| null, change: \(view: TabView\) => TabView\) => \{/);
  // A refresh re-reads the wide patch but leaves the runs open.
  assert.match(source, /\[key, \{ \.\.\.view, wide: null \}\]/);
  assert.match(source, /\}, \[refreshToken\]\);/);
  assert.match(source, /scrollMemoryRef\.current\.set\(key, scroller\.scrollTop\)/);
});
