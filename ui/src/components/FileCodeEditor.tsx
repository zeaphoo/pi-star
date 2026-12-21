"use client";

import { useEffect, useRef } from "react";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  HighlightStyle,
  bracketMatching,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from "@codemirror/language";
import { highlightSelectionMatches, openSearchPanel, searchKeymap } from "@codemirror/search";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { tags } from "@lezer/highlight";
import { languageForPath } from "@/lib/file-language";
import { detectIndentUnit } from "@/lib/text-editor";
import type { FileEditDraft } from "@/lib/file-edit-drafts";
import { useTheme } from "@/hooks/useTheme";
import { useShortcuts } from "@/hooks/shortcuts-context";

export interface FileCodeEditorProps {
  filePath: string;
  draft: FileEditDraft;
  label: string;
  wrapLines: boolean;
  onChange: (text: string) => void;
  onSave: () => void;
}

/** Above this many characters the language parser is left off for typing speed. */
const MAX_PARSED_CHARS = 1024 * 1024;

const highlightStyle = HighlightStyle.define([
  { tag: tags.comment, color: "var(--code-comment)", fontStyle: "italic" },
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword], color: "var(--code-keyword)" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "var(--code-string)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--code-number)" },
  { tag: [tags.typeName, tags.className, tags.namespace], color: "var(--code-type)" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: "var(--code-function)" },
  { tag: [tags.propertyName, tags.attributeName], color: "var(--code-property)" },
  { tag: tags.tagName, color: "var(--code-tag)" },
  { tag: [tags.meta, tags.annotation], color: "var(--code-meta)" },
  { tag: [tags.punctuation, tags.bracket, tags.separator], color: "var(--code-punctuation)" },
  { tag: tags.operator, color: "var(--code-fg)" },
  { tag: tags.invalid, color: "var(--danger, var(--danger))" },
]);

function editorTheme(dark: boolean): Extension {
  return [
    EditorView.theme({
      "&": { height: "100%", backgroundColor: "var(--code-bg)", color: "var(--code-fg)" },
      ".cm-scroller": {
        fontFamily: "var(--font-mono)",
        fontWeight: "var(--font-mono-weight)",
        fontSize: "13px",
        lineHeight: "1.6",
        overflow: "auto",
      },
      ".cm-content": { caretColor: "var(--text)" },
      ".cm-gutters": {
        backgroundColor: "var(--code-gutter-bg)",
        color: "var(--code-punctuation)",
        border: "none",
        borderRight: "1px solid var(--border)",
      },
      ".cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--bg-hover) 55%, transparent)" },
      ".cm-activeLineGutter": { backgroundColor: "var(--bg-hover)" },
      ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection": {
        backgroundColor: "color-mix(in srgb, var(--accent) 28%, transparent)",
      },
      ".cm-cursor": { borderLeftColor: "var(--text)" },
      ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--accent) 32%, transparent)" },
      ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "color-mix(in srgb, var(--accent) 50%, transparent)" },
      ".cm-panels": { backgroundColor: "var(--bg-panel)", color: "var(--text)" },
    }, { dark }),
    syntaxHighlighting(highlightStyle),
  ];
}

async function loadLanguage(language: string): Promise<Extension> {
  switch (language) {
    case "typescript":
      return (await import("@codemirror/lang-javascript")).javascript({ typescript: true });
    case "tsx":
      return (await import("@codemirror/lang-javascript")).javascript({ typescript: true, jsx: true });
    case "javascript":
      return (await import("@codemirror/lang-javascript")).javascript();
    case "jsx":
      return (await import("@codemirror/lang-javascript")).javascript({ jsx: true });
    case "json":
      return (await import("@codemirror/lang-json")).json();
    case "markdown":
      return (await import("@codemirror/lang-markdown")).markdown();
    case "html":
    case "markup":
      return (await import("@codemirror/lang-html")).html();
    case "css":
    case "scss":
    case "less":
      return (await import("@codemirror/lang-css")).css();
    case "python":
      return (await import("@codemirror/lang-python")).python();
    case "rust":
      return (await import("@codemirror/lang-rust")).rust();
    case "yaml":
      return (await import("@codemirror/lang-yaml")).yaml();
    case "bash": {
      const [{ StreamLanguage }, { shell }] = await Promise.all([
        import("@codemirror/language"),
        import("@codemirror/legacy-modes/mode/shell"),
      ]);
      return StreamLanguage.define(shell);
    }
    default:
      return [];
  }
}

/**
 * The CodeMirror editor (loaded on demand by `FileEditor`). It keeps the
 * document in the editor state and reports changes to the draft store, so
 * typing never re-renders the surrounding viewer.
 */
export function FileCodeEditor({ filePath, draft, label, wrapLines, onChange, onSave }: FileCodeEditorProps) {
  const { isDark } = useTheme();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;

  const languageCompartment = useRef(new Compartment()).current;
  const wrapCompartment = useRef(new Compartment()).current;
  const themeCompartment = useRef(new Compartment()).current;
  const shortcuts = useShortcuts();
  const shortcutsRef = useRef(shortcuts);
  shortcutsRef.current = shortcuts;
  const languageExtensionRef = useRef<Extension>([]);
  const language = languageForPath(filePath);
  const indent = detectIndentUnit(draft.savedText);
  const large = draft.text.length > MAX_PARSED_CHARS;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const state = EditorState.create({
      doc: draft.text,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        drawSelection(),
        dropCursor(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        // The save chord (Mod-s by default) comes from the shortcut registry,
        // so a user override works here as well as in the textarea fallback.
        EditorView.domEventHandlers({
          keydown(event) {
            if (shortcutsRef.current.matches("editor.save", event)) {
              event.preventDefault();
              onSaveRef.current();
              return true;
            }
            return false;
          },
        }),
        keymap.of([
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
          indentWithTab,
        ]),
        EditorState.tabSize.of(indent === "\t" ? 4 : indent.length),
        indentUnit.of(indent),
        EditorView.contentAttributes.of({
          "aria-label": label,
          spellcheck: "false",
          autocapitalize: "off",
          autocomplete: "off",
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) onChangeRef.current(update.state.doc.toString());
        }),
        languageCompartment.of(languageExtensionRef.current),
        wrapCompartment.of(wrapLines ? EditorView.lineWrapping : []),
        themeCompartment.of(editorTheme(isDark)),
      ],
    });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    view.focus();
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // A new revision replaces the document (Reload); the other values are
    // applied through compartments below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.revision]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: wrapCompartment.reconfigure(wrapLines ? EditorView.lineWrapping : []) });
  }, [wrapLines, wrapCompartment]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: themeCompartment.reconfigure(editorTheme(isDark)) });
  }, [isDark, themeCompartment]);

  useEffect(() => {
    let cancelled = false;
    const view = viewRef.current;
    if (!view) return;
    if (language === "text" || large) {
      languageExtensionRef.current = [];
      view.dispatch({ effects: languageCompartment.reconfigure([]) });
      return;
    }
    void loadLanguage(language).then((extension) => {
      if (cancelled || !viewRef.current) return;
      languageExtensionRef.current = extension;
      viewRef.current.dispatch({ effects: languageCompartment.reconfigure(extension) });
    }).catch(() => {
      // An unknown or unavailable language keeps the plain editor.
    });
    return () => { cancelled = true; };
  }, [draft.revision, language, large, languageCompartment]);

  useEffect(() => {
    const onFindInView = (event: Event) => {
      const detail = (event as CustomEvent<{ handled?: boolean }>).detail;
      const view = viewRef.current;
      if (!view) return;
      if (detail && typeof detail === "object") detail.handled = true;
      openSearchPanel(view);
    };
    window.addEventListener("pi-star:find-in-view", onFindInView);
    return () => window.removeEventListener("pi-star:find-in-view", onFindInView);
  }, []);

  return <div ref={hostRef} className="file-code-editor" />;
}
