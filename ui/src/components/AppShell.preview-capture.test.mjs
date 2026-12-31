import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("./AppShell.tsx", import.meta.url), "utf8");

test("preview.capture has one AppShell handler whose enabled state follows the target registry", async () => {
  const matches = source.match(/useShortcutCommand\("preview\.capture"/g) ?? [];
  assert.equal(matches.length, 1);
  for (const file of ["WebPreviewTabView.tsx", "PreviewWorkspace.tsx", "DockNodeView.tsx", "RightDock.tsx"]) {
    const text = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /useShortcutCommand\("preview\.capture"/, `${file} must not register the command`);
  }
  assert.match(source, /const \[previewCaptureAvailable, setPreviewCaptureAvailable\] = useState\(false\);/);
  assert.match(source, /setPreviewCaptureAvailable\(supportsPreviewCapture\(\) && hasActivePreviewCaptureTarget\(\)\)/);
  assert.match(source, /return subscribePreviewCaptureTargets\(sync\);/);
  assert.match(
    source,
    /useShortcutCommand\("preview\.capture", \(\) => \{\s*captureActivePreviewTarget\(\);\s*\}, previewCaptureAvailable\)/,
  );
  // AppShell passes the single shared callback to both main preview and dock.
  assert.match(source, /captureHost="main"[\s\S]{0,400}onAttachImages=\{attachImagesToChat\}/);
  assert.match(source, /<RightDock[\s\S]{0,1400}onAttachImages=\{attachImagesToChat\}/);
});

test("preview capture target subscription refreshes the enabled flag", () => {
  const start = source.indexOf("const [previewCaptureAvailable, setPreviewCaptureAvailable]");
  const end = source.indexOf("const handleShortcutNewSession", start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const snippet = source.slice(start, end);
  function run(supported) {
    let listener = null;
    let current = false;
    let active = false;
    const context = vm.createContext({
      useState: () => [false, (value) => { current = value; }],
      useEffect: (effect) => { effect(); },
      supportsPreviewCapture: () => supported,
      hasActivePreviewCaptureTarget: () => active,
      subscribePreviewCaptureTargets: (next) => {
        listener = next;
        return () => { listener = null; };
      },
    });
    vm.runInContext(stripTypeScriptTypes(snippet), context);
    return {
      current: () => current,
      setActive: (value) => { active = value; listener?.(); },
    };
  }

  const web = run(false);
  web.setActive(true);
  assert.equal(web.current(), false, "browser mode never enables the capture command");

  const desktop = run(true);
  assert.equal(desktop.current(), false, "disabled until a preview target is available");
  desktop.setActive(true);
  assert.equal(desktop.current(), true);
  desktop.setActive(false);
  assert.equal(desktop.current(), false);
});

function runAttachImagesToChat({ mainView = "chat", input, result } = {}) {
  const start = source.indexOf("const attachImagesToChat = useCallback");
  const end = source.indexOf("const handleFileLineMention", start);
  assert.notEqual(start, -1, "attachImagesToChat not found");
  assert.notEqual(end, -1, "end anchor not found");
  const snippet = source.slice(start, end);
  const calls = { views: [], focused: 0, added: [] };
  const chatInputRef = {
    current: input === undefined
      ? null
      : input === "default"
        ? {
            addImages: (files) => {
              calls.added.push(files);
              return result;
            },
            focus: () => { calls.focused += 1; },
          }
        : input,
  };
  const context = vm.createContext({
    useCallback: (callback) => callback,
    chatInputRef,
    mainViewRef: { current: mainView },
    activateMainView: (view) => calls.views.push(view),
    requestAnimationFrame: (callback) => callback(),
  });
  vm.runInContext(
    stripTypeScriptTypes(`${snippet}\nglobalThis.attachImagesToChat = attachImagesToChat;`),
    context,
  );
  const file = new File(["x"], "shot.png", { type: "image/png" });
  const returned = context.attachImagesToChat([file]);
  return { returned: { ...returned }, calls, file };
}

test("attachImagesToChat switches to Chat and focuses without sending", () => {
  const start = source.indexOf("const attachImagesToChat = useCallback");
  const end = source.indexOf("const handleFileLineMention", start);
  const snippet = source.slice(start, end);
  assert.doesNotMatch(snippet, /onSend|sendMessage|steer|followUp/);

  const switched = runAttachImagesToChat({
    mainView: "preview",
    input: "default",
    result: { accepted: 1, reason: null },
  });
  assert.deepEqual(switched.returned, { accepted: 1, reason: null });
  assert.deepEqual(switched.calls.views, ["chat"]);
  assert.equal(switched.calls.focused, 1);
  assert.equal(switched.calls.added.length, 1);
  assert.equal(switched.calls.added[0][0], switched.file);

  const stayed = runAttachImagesToChat({
    mainView: "chat",
    input: "default",
    result: { accepted: 1, reason: null },
  });
  assert.deepEqual(stayed.calls.views, []);
  assert.equal(stayed.calls.focused, 0);

  const limited = runAttachImagesToChat({
    mainView: "preview",
    input: "default",
    result: { accepted: 0, reason: "limit" },
  });
  assert.deepEqual(limited.returned, { accepted: 0, reason: "limit" });
  assert.deepEqual(limited.calls.views, []);
  assert.equal(limited.calls.focused, 0);

  const unavailable = runAttachImagesToChat({ input: undefined });
  assert.deepEqual(unavailable.returned, { accepted: 0, reason: "unavailable" });
  assert.deepEqual(unavailable.calls.views, []);
});
