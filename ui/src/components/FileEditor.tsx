"use client";

import { useEffect, useState, type ComponentType } from "react";
import { useI18n } from "@/hooks/useI18n";
import { FileTextEditor } from "./FileTextEditor";
import type { FileCodeEditorProps } from "./FileCodeEditor";

/**
 * Loads the CodeMirror editor on demand. Until it arrives, and if its chunk
 * cannot load, the textarea fallback keeps the file editable.
 */
export function FileEditor(props: FileCodeEditorProps & { focusOnMount?: boolean }) {
  const { t } = useI18n();
  const [Editor, setEditor] = useState<ComponentType<FileCodeEditorProps> | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void import("./FileCodeEditor")
      .then((module) => {
        if (active) setEditor(() => module.FileCodeEditor);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => { active = false; };
  }, []);

  if (failed) {
    return (
      <FileTextEditor
        draft={props.draft}
        label={props.label}
        wrapLines={props.wrapLines}
        focusOnMount={props.focusOnMount ?? true}
        onChange={props.onChange}
        onSave={props.onSave}
      />
    );
  }
  if (!Editor) {
    return <div className="file-editor-loading" role="status">{t("files.loadingEditor")}</div>;
  }
  return <Editor {...props} />;
}
