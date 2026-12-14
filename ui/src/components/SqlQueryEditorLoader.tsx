"use client";

import { useEffect, useState, type ComponentType } from "react";
import type { SqlQueryEditorProps } from "./SqlQueryEditor";

/**
 * Loads the SQL editor on demand; the textarea keeps the query editable while
 * the CodeMirror chunk arrives or if it cannot load.
 */
export function SqlQueryEditor({ placeholder, ...props }: SqlQueryEditorProps & { placeholder: string }) {
  const [Editor, setEditor] = useState<ComponentType<SqlQueryEditorProps> | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void import("./SqlQueryEditor")
      .then((module) => {
        if (active) setEditor(() => module.SqlQueryEditor);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => { active = false; };
  }, []);

  if (failed || !Editor) {
    return (
      <textarea
        className="sqlite-query-input"
        spellCheck={false}
        aria-label={props.label}
        placeholder={placeholder}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            props.onRun();
          }
        }}
      />
    );
  }

  return (
    <div className="sqlite-query-editor">
      <Editor {...props} />
    </div>
  );
}
