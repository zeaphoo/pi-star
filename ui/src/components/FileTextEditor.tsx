"use client";

import { useEffect, useRef, type KeyboardEvent } from "react";
import type { FileEditDraft } from "@/lib/file-edit-drafts";
import { detectIndentUnit } from "@/lib/text-editor";
import { useShortcuts } from "@/hooks/shortcuts-context";

interface Props {
  draft: FileEditDraft;
  label: string;
  wrapLines: boolean;
  focusOnMount: boolean;
  onChange: (text: string) => void;
  onSave: () => void;
}

/**
 * The textarea fallback for the editor: used while CodeMirror loads, or when
 * its chunk cannot load. Tab indents by the file's own unit; Esc lets go of it.
 */
export function FileTextEditor({ draft, label, wrapLines, focusOnMount, onChange, onSave }: Props) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const tabReleasedRef = useRef(false);
  const shortcuts = useShortcuts();
  const indentUnit = detectIndentUnit(draft.savedText);

  useEffect(() => {
    if (!focusOnMount) return;
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(0, 0);
  }, [focusOnMount]);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    const textarea = event.currentTarget;
    if (shortcuts.matches("editor.save", event.nativeEvent)) {
      event.preventDefault();
      onSave();
      return;
    }
    if (event.key === "Escape") {
      tabReleasedRef.current = true;
      event.preventDefault();
      return;
    }
    if (event.key !== "Tab" || event.metaKey || event.ctrlKey || event.altKey || tabReleasedRef.current) return;
    event.preventDefault();
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    if (event.shiftKey) {
      const lineStart = textarea.value.lastIndexOf("\n", start - 1) + 1;
      const selected = textarea.value.slice(lineStart, end);
      const dedented = selected.split("\n").map((line) => line.startsWith(indentUnit) ? line.slice(indentUnit.length) : line).join("\n");
      textarea.setRangeText(dedented, lineStart, end, "preserve");
      onChange(textarea.value);
      return;
    }
    textarea.setRangeText(indentUnit, start, end, "end");
    onChange(textarea.value);
  };

  return (
    <textarea
      key={draft.revision}
      ref={textareaRef}
      className={wrapLines ? "file-text-editor is-wrapped" : "file-text-editor"}
      aria-label={label}
      defaultValue={draft.text}
      wrap={wrapLines ? "soft" : "off"}
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      autoComplete="off"
      onFocus={() => { tabReleasedRef.current = false; }}
      onInput={(event) => onChange(event.currentTarget.value)}
      onKeyDown={handleKeyDown}
    />
  );
}
