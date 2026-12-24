"use client";

import type { CSSProperties, InputHTMLAttributes } from "react";

type SettingsRangeProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "min" | "max"> & {
  value: number;
  min: number;
  max: number;
};

/** Position of `value` between `min` and `max`, clamped to the track's 0–100%. */
export function rangeProgressPercent(value: number, min: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max) || max <= min) return 0;
  return Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
}

/**
 * A themed range slider: a thin rail with the filled part in the accent colour
 * and a small ringed thumb, shared by General's font, layout and terminal
 * sliders. Unlike native `accent-color`, the track and thumb follow the app's
 * surface and border tokens in every theme and at every size.
 */
export function SettingsRange({ value, min, max, style, ...props }: SettingsRangeProps) {
  const progress = rangeProgressPercent(value, min, max);
  const rangeStyle = {
    ...style,
    "--settings-range-progress": `${progress}%`,
  } as CSSProperties;
  return <input {...props} type="range" min={min} max={max} value={value} style={rangeStyle} />;
}
