"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { formatUpdatedTime } from "@/lib/i18n/format";
import { isProviderUsageId } from "@/lib/provider-usage-ids";

type UsageBucket = {
  id: string;
  label: string;
  groupLabel?: string;
  used?: number;
  remaining?: number;
  limit?: number;
  unit: "percent" | "currency" | "count";
  currency?: string;
  windowMinutes?: number;
  resetsAt?: number;
  period?: string;
};

type UsageMetric = { id: string; label: string; value: number | string; unit?: string; currency?: string };
type UsageReport = { capturedAt: number; buckets: UsageBucket[]; metrics: UsageMetric[]; notes?: string[] };
type UsageResponse = { providerId: string; status: "ready" | "auth-unavailable" | "query-failed"; report?: UsageReport; message?: string };

const STORAGE_PREFIX = "pi-star:provider-usage:v2:";

export function ProviderUsageSummary({ providerId, enabled }: { providerId: string; enabled: boolean }) {
  if (!isProviderUsageId(providerId)) return null;
  return <ProviderUsageContent providerId={providerId} enabled={enabled} />;
}

function ProviderUsageContent({ providerId, enabled }: { providerId: string; enabled: boolean }) {
  const [snapshot, setSnapshot] = useState<UsageResponse | null>(null);
  const [querying, setQuerying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshDone, setRefreshDone] = useState(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoQueriedRef = useRef<string | null>(null);
  const { locale, t } = useI18n();

  useEffect(() => {
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    setRefreshDone(false);
    setSnapshot(null);
    try {
      const cached = localStorage.getItem(`${STORAGE_PREFIX}${providerId}`);
      if (cached) {
        const parsed = JSON.parse(cached) as UsageResponse;
        if (parsed?.status === "ready" && parsed.report && Array.isArray(parsed.report.buckets) && Array.isArray(parsed.report.metrics)) {
          setSnapshot(parsed);
        }
      }
    } catch {
      try { localStorage.removeItem(`${STORAGE_PREFIX}${providerId}`); } catch {}
    }
    setError(null);
    return () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    };
  }, [providerId]);

  const query = useCallback(async () => {
    setQuerying(true);
    setError(null);
    try {
      const response = await fetch("/api/provider-usage/query", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerId }),
      });
      const result = await response.json() as UsageResponse & { error?: string };
      if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
      if (result.status === "ready") {
        setSnapshot(result);
        try { localStorage.setItem(`${STORAGE_PREFIX}${providerId}`, JSON.stringify(result)); } catch {}
        setRefreshDone(true);
        if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = setTimeout(() => setRefreshDone(false), 2000);
      } else {
        setError(result.message ?? t("providerUsage.queryFailed"));
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("providerUsage.queryFailed"));
    } finally {
      setQuerying(false);
    }
  }, [providerId, t]);

  // Opening a provider with usage support refreshes once instead of waiting for
  // the manual refresh button. Cached data stays visible while this runs; a
  // provider that is not connected yet waits until it becomes enabled.
  useEffect(() => {
    if (!enabled || autoQueriedRef.current === providerId) return;
    autoQueriedRef.current = providerId;
    void query();
  }, [enabled, providerId, query]);

  const report = snapshot?.status === "ready" ? snapshot.report : undefined;
  const percentBuckets = report?.buckets.filter((bucket) => usedPercent(bucket) !== undefined) ?? [];
  const otherBuckets = report?.buckets.filter((bucket) => usedPercent(bucket) === undefined) ?? [];
  return (
    <section style={{ paddingTop: 10, display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <span style={{ fontSize: 13, color: "var(--text)", fontWeight: 600, lineHeight: 1.35 }}>{t("providerUsage.usage")}</span>
        <button
          type="button"
          onClick={query}
          disabled={!enabled || querying}
          title={t(querying ? "providerUsage.refreshing" : "providerUsage.refresh")}
          aria-label={t(querying ? "providerUsage.refreshing" : "providerUsage.refresh")}
          style={{ position: "relative", display: "flex", alignItems: "center", justifyContent: "center", width: 32, height: 30, padding: 0, background: "none", border: "none", color: refreshDone ? "var(--success)" : "var(--text-dim)", cursor: enabled && !querying ? "pointer" : "default", borderRadius: 5, flexShrink: 0, opacity: enabled ? 1 : 0.6, transition: "color 0.3s" }}
        >
          {refreshDone ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--success)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={querying ? { animation: "spin 0.8s linear infinite" } : undefined} aria-hidden="true">
              <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
              <path d="M3 3v5h5" />
            </svg>
          )}
        </button>
        {report && (
          <span title={new Date(report.capturedAt).toLocaleString(locale)} style={{ fontSize: 11, color: "var(--text-dim)", whiteSpace: "nowrap" }}>
            {t("providerUsage.updated", { time: formatUpdatedTime(report.capturedAt, locale) })}
          </span>
        )}
      </div>

      {!report && !error && <span style={{ fontSize: 12, color: "var(--text-dim)" }}>{t("providerUsage.notQueried")}</span>}
      {error && <span style={{ fontSize: 12, color: "var(--danger)" }}>{error}</span>}
      {report && (
        <>
          {percentBuckets.length > 0 && (
            <div className="provider-usage-limits">
              {percentBuckets.map((bucket) => <PercentUsageRow key={bucket.id} bucket={bucket} />)}
            </div>
          )}
          {(otherBuckets.length > 0 || report.metrics.length > 0) && (
            <div style={{ display: "grid", gridTemplateColumns: "180px minmax(0, 1fr)", columnGap: 14, rowGap: 8, alignItems: "baseline", minWidth: 0, width: "min(100%, 420px)", maxWidth: "100%", fontSize: 12 }}>
              {otherBuckets.map((bucket) => (
                <div key={bucket.id} style={{ display: "contents" }}>
                  <span style={{ color: "var(--text-muted)", fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{bucket.groupLabel ? `${bucket.groupLabel} / ${bucket.label}` : bucket.label}</span>
                  <span style={{ color: "var(--text)", fontFamily: "var(--font-mono)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{formatBucket(bucket, t("providerUsage.available"))}</span>
                </div>
              ))}
              {report.metrics.map((metric) => (
                <div key={metric.id} style={{ display: "contents" }}>
                  <span style={{ color: "var(--text-muted)", fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{metric.label}</span>
                  <span style={{ color: "var(--text)", fontFamily: "var(--font-mono)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{formatMetric(metric)}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function PercentUsageRow({ bucket }: { bucket: UsageBucket }) {
  const { t, locale } = useI18n();
  const used = usedPercent(bucket) ?? 0;
  const label = percentBucketLabel(bucket, t);
  const reset = bucket.resetsAt ? formatResetRelative(bucket.resetsAt, locale, t) : null;
  return (
    <div className="provider-usage-limit">
      <div className="provider-usage-limit-head">
        <span className="provider-usage-limit-label">{label}</span>
        {reset && <span className="provider-usage-limit-reset">{reset}</span>}
        <span className="provider-usage-limit-used">{t("providerUsage.used", { percent: Math.round(used) })}</span>
      </div>
      <div
        className="provider-usage-bar"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(used)}
      >
        <span className="provider-usage-bar-fill" style={{ width: `${used}%` }} />
      </div>
    </div>
  );
}

function usedPercent(bucket: UsageBucket): number | undefined {
  if (bucket.unit !== "percent") return undefined;
  const used = bucket.used ?? (bucket.remaining !== undefined ? 100 - bucket.remaining : undefined);
  return used === undefined ? undefined : Math.min(100, Math.max(0, used));
}

function percentBucketLabel(bucket: UsageBucket, t: (key: string) => string): string {
  const key = {
    rolling: "providerUsage.windowRolling",
    weekly: "providerUsage.windowWeekly",
    monthly: "providerUsage.windowMonthly",
  }[bucket.id.toLowerCase()];
  const label = key ? t(key) : bucket.label;
  return bucket.groupLabel ? `${bucket.groupLabel} / ${label}` : label;
}

function formatResetRelative(seconds: number, locale: string, t: (key: string, params?: Record<string, string | number>) => string): string {
  const remainingMinutes = Math.max(1, Math.ceil((seconds * 1_000 - Date.now()) / 60_000));
  const days = Math.floor(remainingMinutes / 1_440);
  const hours = Math.floor((remainingMinutes % 1_440) / 60);
  const minutes = remainingMinutes % 60;
  const parts: string[] = [];
  if (days > 0) {
    parts.push(`${days}${t("providerUsage.unitDay")}`);
    if (hours > 0) parts.push(`${hours}${t("providerUsage.unitHour")}`);
  } else if (hours > 0) {
    parts.push(`${hours}${t("providerUsage.unitHour")}`);
    if (minutes > 0) parts.push(`${minutes}${t("providerUsage.unitMinute")}`);
  } else {
    parts.push(`${minutes}${t("providerUsage.unitMinute")}`);
  }
  const separator = locale.startsWith("zh") ? "" : " ";
  return t("providerUsage.resetsIn", { time: parts.join(separator) });
}

function formatBucket(bucket: UsageBucket, availableLabel: string): string {
  if (bucket.unit === "currency") return `${bucket.currency === "CNY" ? "CNY " : "$"}${formatAmount(bucket.remaining ?? bucket.limit)}`;
  if (bucket.remaining !== undefined && bucket.limit !== undefined) return `${formatAmount(bucket.remaining)} / ${formatAmount(bucket.limit)}`;
  return bucket.period ?? availableLabel;
}

function formatMetric(metric: UsageMetric): string {
  if (metric.unit === "currency") return `${metric.currency === "CNY" ? "CNY " : "$"}${metric.value}`;
  return String(metric.value);
}

function formatAmount(value: number | undefined): string {
  return value === undefined ? "-" : Number.isInteger(value) ? String(value) : value.toFixed(2);
}
