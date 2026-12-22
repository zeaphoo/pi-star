"use client";

import { useEffect, useState, type Ref } from "react";
import { useI18n } from "@/hooks/useI18n";
import { EyeIcon, EyeOffIcon } from "./PasswordIcons";

/** Password-style field shared by the API-key form and the advanced provider editor. */
export function SecretTextInput({
  value,
  onChange,
  placeholder,
  mono,
  onKeyDown,
  autoComplete = "off",
  spellCheck = false,
  inputRef,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  mono?: boolean;
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
  autoComplete?: string;
  spellCheck?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  label?: string;
}) {
  const [visible, setVisible] = useState(false);
  const { t } = useI18n();

  useEffect(() => {
    if (!value) setVisible(false);
  }, [value]);

  return (
    <div className="models-secret-field">
      <input
        ref={inputRef}
        className={`models-form-input secret-text-input${mono ? " is-mono" : ""}`}
        type={visible ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        aria-label={label}
        autoComplete={autoComplete}
        spellCheck={spellCheck}
      />
      <button
        type="button"
        className="secret-text-input-toggle"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? t("i18n.hideDetails") : t("i18n.showDetails")}
        aria-pressed={visible}
        title={visible ? t("i18n.hideDetails") : t("i18n.showDetails")}
      >
        {visible ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
      </button>
    </div>
  );
}
