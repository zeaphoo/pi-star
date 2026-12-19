"use client";

import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { useI18n } from "@/hooks/useI18n";
import { formatCompactCount } from "@/lib/session-stats-format";
import { cacheHitRate, contextUsageColor } from "@/lib/session-metrics";
import type { FamilyUsage } from "@/lib/session-stats";
import { CacheIcon, ContextIcon } from "./SessionVitalIcons";

export interface SessionTokenTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

export interface ContextUsageInfo {
  percent: number | null;
  contextWindow: number;
  tokens: number | null;
}

export type SessionVitalPanel = "context" | "cache";

const TRACK = "color-mix(in srgb, var(--border) 55%, transparent)";
const CHIP_HEIGHT = 22;
const CACHE_WRITE_COLOR = "rgba(139,92,246,0.85)";

const chipStyle = (open: boolean): CSSProperties => ({
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 4,
  height: CHIP_HEIGHT,
  padding: "0 6px",
  background: open ? "var(--bg-hover)" : "none",
  border: "none",
  borderRadius: 6,
  color: open ? "var(--text)" : "var(--text-muted)",
  cursor: "pointer",
  fontSize: 11,
  fontVariantNumeric: "tabular-nums",
  whiteSpace: "nowrap",
  flexShrink: 0,
  transition: "background 0.12s, color 0.12s",
});

/** `130k / 1.0M`. */
function usedOf(used: number | null, contextWindow: number): string {
  return `${used === null ? "—" : formatCompactCount(used)} / ${formatCompactCount(contextWindow)}`;
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
      <span style={{ color: "var(--text-dim)", fontSize: 11, whiteSpace: "nowrap" }}>{label}</span>
      <span style={{ color: "var(--text-muted)", fontSize: 11, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{value}</span>
    </div>
  );
}

interface BodyProps {
  panel: SessionVitalPanel;
  contextUsage?: ContextUsageInfo | null;
  tokens?: SessionTokenTotals | null;
  familyUsage?: FamilyUsage | null;
  autoCompactionEnabled?: boolean;
  /** Opens the session panel with every number; the popover closes first. */
  onOpenDetails?: () => void;
  onClose?: () => void;
}

/** The panel behind a chip. Split out so its numbers can be rendered on their own. */
export function SessionVitalsBody({
  panel,
  contextUsage,
  tokens,
  familyUsage,
  autoCompactionEnabled,
  onOpenDetails,
  onClose,
}: BodyProps) {
  const { t } = useI18n();
  const hasContext = Boolean(contextUsage?.contextWindow);
  const percent = contextUsage?.percent ?? null;
  const percentText = percent === null ? "—" : `${percent.toFixed(0)}%`;
  const contextColor = contextUsageColor(percent);
  const used = contextUsage?.tokens ?? null;
  const contextWindow = contextUsage?.contextWindow ?? 0;
  const remaining = hasContext && used !== null ? Math.max(0, contextWindow - used) : null;
  const hasSubagents = (familyUsage?.subagentCount ?? 0) > 0;
  const cacheTokens = familyUsage?.total?.tokens ?? tokens;
  const currentTokens = familyUsage?.root?.tokens ?? tokens ?? null;
  const subagentTokens = familyUsage?.subagents?.tokens ?? null;
  const totalTokens = familyUsage?.total?.tokens ?? tokens ?? null;
  const hit = cacheHitRate(cacheTokens);
  const hitText = hit === null ? "—" : `${Math.round(hit)}%`;
  const cacheTotal = cacheTokens ? cacheTokens.input + cacheTokens.cacheRead + cacheTokens.cacheWrite : 0;
  const scopeText = (scope: SessionTokenTotals | null): string => {
    if (!scope) return "—";
    const rate = cacheHitRate(scope);
    const inputClass = scope.input + scope.cacheRead + scope.cacheWrite;
    return `${rate === null ? "—" : `${Math.round(rate)}%`} · ${formatCompactCount(scope.cacheRead)} / ${formatCompactCount(inputClass)}`;
  };

  return (
    <>
      {panel === "context" ? (
        <>
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 10, marginBottom: 8 }}>
            <span style={{ color: "var(--text)", fontSize: 12, fontWeight: 600 }}>{t("session.currentContext")}</span>
            <span style={{ color: contextColor, fontSize: 15, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{percentText}</span>
          </div>
          {hasContext ? (
            <>
              <div style={{ height: 6, borderRadius: 3, background: TRACK, overflow: "hidden" }}>
                <div style={{
                  height: "100%",
                  width: `${Math.max(0, Math.min(100, percent ?? 0))}%`,
                  background: contextColor,
                  borderRadius: 3,
                  transition: "width 0.2s",
                }} />
              </div>
              <div style={{ marginTop: 8, display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 10, fontSize: 11, color: "var(--text-muted)", fontVariantNumeric: "tabular-nums" }}>
                <span>{usedOf(used, contextWindow)}</span>
                {remaining !== null && <span style={{ color: "var(--text-dim)" }}>{t("vitals.remaining", { tokens: formatCompactCount(remaining) })}</span>}
              </div>
              <div style={{ marginTop: 10, display: "grid", gap: 6 }}>
                <InfoRow
                  label={t("vitals.autoCompaction")}
                  value={autoCompactionEnabled === false ? t("vitals.off") : t("vitals.on")}
                />
              </div>
              <div style={{ marginTop: 8, fontSize: 11, lineHeight: 1.5, color: "var(--text-dim)" }}>
                {t("vitals.contextHint")}
              </div>
            </>
          ) : (
            <div style={{ fontSize: 11, lineHeight: 1.5, color: "var(--text-dim)" }}>{t("vitals.noData")}</div>
          )}
        </>
      ) : (
        <>
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 10, marginBottom: 8 }}>
            <span style={{ color: "var(--text)", fontSize: 12, fontWeight: 600 }}>
              {t("session.cacheHitRate")}{hasSubagents ? ` · ${t("session.usageTotal")}` : ""}
            </span>
            <span style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{hitText}</span>
          </div>
          {cacheTokens && cacheTotal > 0 ? (
            <>
              <div style={{ display: "flex", height: 6, borderRadius: 3, background: TRACK, overflow: "hidden" }}>
                <div style={{ width: `${(cacheTokens.cacheRead / cacheTotal) * 100}%`, background: "var(--accent)" }} />
                <div style={{ width: `${(cacheTokens.cacheWrite / cacheTotal) * 100}%`, background: CACHE_WRITE_COLOR }} />
                <div style={{ width: `${(cacheTokens.input / cacheTotal) * 100}%`, background: "color-mix(in srgb, var(--border) 90%, transparent)" }} />
              </div>
              <div style={{ marginTop: 10, display: "grid", gap: 6 }}>
                <InfoRow label={t("session.cacheRead")} value={formatCompactCount(cacheTokens.cacheRead)} />
                <InfoRow label={t("session.cacheWrite")} value={formatCompactCount(cacheTokens.cacheWrite)} />
                <InfoRow label={t("session.input")} value={formatCompactCount(cacheTokens.input)} />
              </div>
              {hasSubagents && (
                <div style={{ marginTop: 10, paddingTop: 8, borderTop: "1px solid var(--border)", display: "grid", gap: 6 }}>
                  <InfoRow label={t("session.current")} value={scopeText(currentTokens)} />
                  <InfoRow label={t("session.subagents")} value={scopeText(subagentTokens)} />
                  <InfoRow label={t("session.usageTotal")} value={scopeText(totalTokens)} />
                </div>
              )}
              <div style={{ marginTop: 8, fontSize: 11, lineHeight: 1.5, color: "var(--text-dim)" }}>
                {t("vitals.cacheFormula")}
              </div>
              <div style={{ marginTop: 4, fontSize: 11, lineHeight: 1.5, color: "var(--text-dim)" }}>
                {t("vitals.cacheHint")}
              </div>
            </>
          ) : (
            <div style={{ fontSize: 11, lineHeight: 1.5, color: "var(--text-dim)" }}>{t("vitals.noData")}</div>
          )}
        </>
      )}
      {onOpenDetails && (
        <div style={{ marginTop: 10, paddingTop: 8, borderTop: "1px solid var(--border)", display: "flex", justifyContent: "flex-end" }}>
          <button
            type="button"
            onClick={() => { onClose?.(); onOpenDetails(); }}
            style={{
              display: "flex", alignItems: "center", gap: 4,
              background: "none", border: "none", padding: "2px 0",
              color: "var(--accent)", fontSize: 11, fontWeight: 600, cursor: "pointer",
            }}
          >
            {t("vitals.details")} →
          </button>
        </div>
      )}
    </>
  );
}

interface Props {
  /** What the model window is holding right now; `null` before it reports. */
  contextUsage?: ContextUsageInfo | null;
  /** The current session's cumulative token totals. */
  tokens?: SessionTokenTotals | null;
  /** Session + sub-agent usage; the cache gauge uses its total. */
  familyUsage?: FamilyUsage | null;
  /** Whether pi compacts on its own; shown in the context panel. */
  autoCompactionEnabled?: boolean;
  /** Opens the top bar's session panel with every number in one place. */
  onOpenDetails?: () => void;
}

/**
 * Two quiet gauges under the composer's box: how full the model's context is and
 * how much of the session's input the provider served from its cache. Each opens
 * the numbers behind it; the full table stays in the session panel.
 */
export function SessionVitals({
  contextUsage,
  tokens,
  familyUsage,
  autoCompactionEnabled,
  onOpenDetails,
}: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState<SessionVitalPanel | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLButtonElement | null>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(null);
      openerRef.current?.focus();
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const cacheTokens = familyUsage?.total?.tokens ?? tokens;
  const hasSubagents = (familyUsage?.subagentCount ?? 0) > 0;
  // Nothing to say before the session has a turn behind it.
  if (!contextUsage && !tokens && !familyUsage?.total) return null;

  const hasContext = Boolean(contextUsage?.contextWindow);
  const percent = contextUsage?.percent ?? null;
  const percentText = percent === null ? "—" : `${percent.toFixed(0)}%`;
  const contextColor = contextUsageColor(percent);
  const used = contextUsage?.tokens ?? null;
  const hit = cacheHitRate(cacheTokens);
  const hitText = hit === null ? "—" : `${Math.round(hit)}%`;

  const toggle = (panel: SessionVitalPanel, opener: HTMLButtonElement) => {
    openerRef.current = opener;
    setOpen((current) => current === panel ? null : panel);
  };

  const popoverStyle: CSSProperties = {
    position: "absolute",
    bottom: "calc(100% + 6px)",
    zIndex: 100,
    width: 288,
    maxWidth: "calc(100vw - 24px)",
    padding: "12px 14px",
    background: "var(--bg)",
    border: "1px solid var(--border)",
    borderRadius: 10,
    boxShadow: "0 -4px 18px rgba(0,0,0,0.12)",
    left: "50%",
    transform: "translateX(-50%)",
  };

  return (
    <div ref={rootRef} className="session-vitals" style={{ position: "relative", display: "flex", alignItems: "center", gap: 2, minWidth: 0 }}>
      <button
        type="button"
        className="session-vital"
        aria-haspopup="dialog"
        aria-expanded={open === "context"}
        aria-controls={open === "context" ? panelId : undefined}
        title={hasContext
          ? t("vitals.contextCurrentTooltip", { percent: percentText, used: usedOf(used, contextUsage?.contextWindow ?? 0) })
          : t("session.currentContext")}
        onClick={(event) => toggle("context", event.currentTarget)}
        style={chipStyle(open === "context")}
        onMouseEnter={(event) => {
          if (open === "context") return;
          event.currentTarget.style.background = "var(--bg-hover)";
          event.currentTarget.style.color = "var(--text)";
        }}
        onMouseLeave={(event) => {
          if (open === "context") return;
          event.currentTarget.style.background = "none";
          event.currentTarget.style.color = "var(--text-muted)";
        }}
      >
        <ContextIcon size={12} strokeWidth={1.8} />
        <span className="session-vital-label">{t("vitals.context")}</span>
        <span style={{ color: contextColor, fontWeight: 500 }}>{percentText}</span>
      </button>

      <button
        type="button"
        className="session-vital"
        aria-haspopup="dialog"
        aria-expanded={open === "cache"}
        aria-controls={open === "cache" ? panelId : undefined}
        title={hit === null
          ? t("session.cacheHitRate")
          : t(hasSubagents ? "vitals.cacheFamilyTooltip" : "vitals.cacheTooltip", { percent: hitText })}
        onClick={(event) => toggle("cache", event.currentTarget)}
        style={chipStyle(open === "cache")}
        onMouseEnter={(event) => {
          if (open === "cache") return;
          event.currentTarget.style.background = "var(--bg-hover)";
          event.currentTarget.style.color = "var(--text)";
        }}
        onMouseLeave={(event) => {
          if (open === "cache") return;
          event.currentTarget.style.background = "none";
          event.currentTarget.style.color = "var(--text-muted)";
        }}
      >
        <CacheIcon size={12} strokeWidth={1.8} />
        <span className="session-vital-label">{t("vitals.cache")}</span>
        <span style={{ fontWeight: 500 }}>{hitText}</span>
      </button>

      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label={open === "context" ? t("session.context") : t("session.cacheHitRate")}
          style={popoverStyle}
        >
          <SessionVitalsBody
            panel={open}
            contextUsage={contextUsage}
            tokens={tokens}
            familyUsage={familyUsage}
            autoCompactionEnabled={autoCompactionEnabled}
            onOpenDetails={onOpenDetails}
            onClose={() => setOpen(null)}
          />
        </div>
      )}
    </div>
  );
}
