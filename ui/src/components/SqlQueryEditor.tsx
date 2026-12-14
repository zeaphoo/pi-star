"use client";

import { useEffect, useRef } from "react";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  HighlightStyle,
  StreamLanguage,
  bracketMatching,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from "@codemirror/language";
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { sqlite } from "@codemirror/legacy-modes/mode/sql";
import { tags } from "@lezer/highlight";
import { useTheme } from "@/hooks/useTheme";
import type { SqliteObject } from "@/lib/sqlite-types";

export interface SqlQueryEditorProps {
  value: string;
  onChange: (value: string) => void;
  onRun: () => void;
  label: string;
  objects: SqliteObject[];
}

const highlightStyle = HighlightStyle.define([
  { tag: tags.comment, color: "var(--code-comment)", fontStyle: "italic" },
  { tag: [tags.keyword, tags.operatorKeyword], color: "var(--code-keyword)" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--code-string)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--code-number)" },
  { tag: [tags.typeName, tags.className], color: "var(--code-type)" },
  { tag: tags.function(tags.variableName), color: "var(--code-function)" },
  { tag: [tags.propertyName, tags.attributeName], color: "var(--code-property)" },
  { tag: [tags.meta, tags.annotation], color: "var(--code-meta)" },
  { tag: [tags.punctuation, tags.bracket, tags.separator], color: "var(--code-punctuation)" },
  { tag: tags.operator, color: "var(--code-fg)" },
  { tag: tags.invalid, color: "var(--danger)" },
]);

const SQL_KEYWORDS = [
  "SELECT", "FROM", "WHERE", "GROUP BY", "ORDER BY", "LIMIT", "OFFSET", "JOIN", "LEFT JOIN",
  "INNER JOIN", "UNION", "DISTINCT", "AS", "AND", "OR", "NOT", "NULL", "IS NULL", "IN",
  "LIKE", "BETWEEN", "HAVING", "CASE", "WHEN", "THEN", "ELSE", "END", "EXISTS", "PRAGMA",
];

function editorTheme(dark: boolean): Extension {
  return [
    EditorView.theme({
      "&": { height: "100%", backgroundColor: "var(--code-bg)", color: "var(--code-fg)" },
      ".cm-scroller": {
        fontFamily: "var(--font-mono)",
        fontWeight: "var(--font-mono-weight)",
        fontSize: "12px",
        lineHeight: "1.55",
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
      ".cm-tooltip": {
        backgroundColor: "var(--bg-panel)",
        border: "1px solid var(--border)",
        color: "var(--text)",
      },
      ".cm-tooltip-autocomplete ul li[aria-selected]": {
        backgroundColor: "var(--bg-selected)",
        color: "var(--text)",
      },
    }, { dark }),
    syntaxHighlighting(highlightStyle),
  ];
}

function completionSource(objectsRef: { current: SqliteObject[] }) {
  return (context: CompletionContext): CompletionResult | null => {
    const word = context.matchBefore(/[\w."`]+/);
    if (!word || (word.from === word.to && !context.explicit)) return null;
    const options = new Map<string, { label: string; type: string; detail?: string }>();
    for (const keyword of SQL_KEYWORDS) {
      if (!options.has(keyword)) options.set(keyword, { label: keyword, type: "keyword" });
    }
    for (const object of objectsRef.current) {
      if (!options.has(object.name)) {
        options.set(object.name, {
          label: object.name,
          type: object.kind === "view" ? "interface" : "class",
          detail: object.kind,
        });
      }
      for (const column of object.columns) {
        if (!options.has(column.name)) {
          options.set(column.name, {
            label: column.name,
            type: "property",
            detail: column.type || object.name,
          });
        }
      }
    }
    return { from: word.from, options: [...options.values()] };
  };
}

export function SqlQueryEditor({ value, onChange, onRun, label, objects }: SqlQueryEditorProps) {
  const { isDark } = useTheme();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRun);
  const objectsRef = useRef(objects);
  onChangeRef.current = onChange;
  onRunRef.current = onRun;
  objectsRef.current = objects;
  const themeCompartment = useRef(new Compartment()).current;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        drawSelection(),
        history(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        EditorView.lineWrapping,
        autocompletion({
          override: [completionSource(objectsRef)],
          activateOnTyping: true,
        }),
        keymap.of([
          {
            key: "Mod-Enter",
            preventDefault: true,
            run: () => {
              onRunRef.current();
              return true;
            },
          },
          ...closeBracketsKeymap,
          ...completionKeymap,
          ...defaultKeymap,
          ...historyKeymap,
          indentWithTab,
        ]),
        EditorState.tabSize.of(2),
        indentUnit.of("  "),
        StreamLanguage.define(sqlite),
        EditorView.contentAttributes.of({
          "aria-label": label,
          spellcheck: "false",
          autocapitalize: "off",
          autocomplete: "off",
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) onChangeRef.current(update.state.doc.toString());
        }),
        themeCompartment.of(editorTheme(isDark)),
      ],
    });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // The editor is created once per mount; value, theme and schema update in
    // the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: themeCompartment.reconfigure(editorTheme(isDark)) });
  }, [isDark, themeCompartment]);

  return <div ref={hostRef} className="sqlite-query-editor-cm" />;
}
