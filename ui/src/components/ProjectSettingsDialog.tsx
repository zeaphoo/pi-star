"use client";

import { useEffect, useRef, useState } from "react";
import { useBackToClose } from "@/hooks/useBackToClose";
import { useI18n } from "@/hooks/useI18n";
import { openStackedDialog } from "@/lib/stacked-dialog";
import {
  MAX_PROJECT_NAME_LENGTH,
  PROJECT_COLOR_IDS,
  type ProjectAppearancePatch,
  type ProjectColorId,
} from "@/lib/project-settings";

interface Props {
  projectKey: string;
  root: string;
  name: string;
  color: ProjectColorId | null;
  hasCustomName: boolean;
  onPatch: (projectKey: string, patch: { appearance?: ProjectAppearancePatch }) => Promise<boolean>;
  onClose: () => void;
}

/** The project's personal settings: its display name and identity color. */
export function ProjectSettingsDialog({
  projectKey,
  root,
  name,
  color,
  hasCustomName,
  onPatch,
  onClose,
}: Props) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [draftName, setDraftName] = useState(hasCustomName ? name : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(busy);
  const closeRef = useRef(onClose);
  useEffect(() => {
    busyRef.current = busy;
    closeRef.current = onClose;
  }, [busy, onClose]);

  useEffect(() => openStackedDialog(document, dialogRef.current, () => {
    if (!busyRef.current) closeRef.current();
  }), []);
  useBackToClose(!busy, onClose);

  const save = async () => {
    if (busy) return;
    const trimmed = draftName.trim();
    const next = trimmed === "" ? null : trimmed;
    const current = hasCustomName ? name : null;
    if (next === current) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    const ok = await onPatch(projectKey, { appearance: { name: next } });
    setBusy(false);
    if (ok) onClose();
    else setError(t("projectSettings.saveFailed"));
  };

  const chooseColor = async (next: ProjectColorId | null) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const ok = await onPatch(projectKey, { appearance: { color: next } });
    setBusy(false);
    if (!ok) setError(t("projectSettings.saveFailed"));
  };

  return (
    <div
      role="presentation"
      className="project-trust-backdrop"
      onClick={(event) => {
        if (!busy && event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-settings-title"
        aria-describedby="project-settings-description"
        tabIndex={-1}
        className="project-trust-dialog"
      >
        <div className="project-trust-body">
          <div className="project-trust-content">
            <div id="project-settings-title" className="project-trust-title">
              {t("projectSettings.title")}
            </div>
            <div id="project-settings-description" className="project-trust-text">
              {t("projectSettings.description")}
            </div>
            <code className="project-trust-path">{root}</code>
            <div className="project-settings-field">
              <label htmlFor="project-settings-name">{t("projectSettings.name")}</label>
              <input
                id="project-settings-name"
                type="text"
                dir="auto"
                className="project-settings-input"
                maxLength={MAX_PROJECT_NAME_LENGTH}
                value={draftName}
                disabled={busy}
                placeholder={t("projectSettings.namePlaceholder")}
                onChange={(event) => setDraftName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                    event.preventDefault();
                    void save();
                  }
                }}
              />
            </div>
            <div className="project-settings-field">
              <label>{t("projectSettings.color")}</label>
              <div className="project-color-swatches" role="radiogroup" aria-label={t("projectSettings.color")}>
                {PROJECT_COLOR_IDS.map((colorId) => (
                  <button
                    key={colorId}
                    type="button"
                    role="radio"
                    aria-checked={color === colorId}
                    aria-label={t(`projectSettings.color.${colorId}`)}
                    title={t(`projectSettings.color.${colorId}`)}
                    className="project-color-swatch"
                    disabled={busy}
                    onClick={() => void chooseColor(colorId)}
                  >
                    <span className="project-color-dot" data-project-color={colorId} aria-hidden="true" />
                  </button>
                ))}
                <button
                  type="button"
                  role="radio"
                  aria-checked={color === null}
                  aria-label={t("projectSettings.color.default")}
                  title={t("projectSettings.color.default")}
                  className="project-color-swatch"
                  disabled={busy}
                  onClick={() => void chooseColor(null)}
                >
                  <span className="project-color-dot" aria-hidden="true" />
                </button>
              </div>
            </div>
            {error && <div className="project-settings-error" role="alert">{error}</div>}
          </div>
        </div>
        <div className="project-trust-footer">
          <button type="button" className="project-trust-button" disabled={busy} onClick={onClose}>
            {t("projectSettings.close")}
          </button>
          <button
            type="button"
            className="project-trust-button is-primary"
            disabled={busy}
            aria-busy={busy}
            onClick={() => void save()}
          >
            {t("projectSettings.save")}
          </button>
        </div>
      </div>
    </div>
  );
}
