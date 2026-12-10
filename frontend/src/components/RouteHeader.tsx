import { useEffect, useState } from "react";
import { Download, RefreshCw } from "lucide-react";

import { formatCount, formatFreshness } from "../lib/formatters";
import { getPageCopy } from "../lib/routeConfig";
import type { DashboardRoute, DashboardShellSnapshot, DashboardSyncState } from "../lib/types";

import { HealthChip, type PlatformHealth } from "./AppShell";
import { SyncBanner } from "./SyncBanner";
import { Icon, PageHeader, StatusChip } from "./ui";
import "./RouteHeader.css";

/** The age of the data is re-rendered on this rhythm, so "zojuist" does not stay on screen for an hour. */
const FRESHNESS_TICK_MS = 30_000;

function useNow(intervalMs: number): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function RouteHeader(props: Parameters<typeof RouteHeaderContent>[0]) {
  if (props.route === "settings") return null;
  return <RouteHeaderContent {...props} />;
}

function RouteHeaderContent({
  displayFetchedAt,
  displaySummary,
  displaySyncState,
  displayWarnings,
  error,
  isHydrating,
  isRefreshing,
  mediaExportUrl,
  onRefresh,
  overviewPhysicalTotal,
  platformHealth,
  route,
}: {
  displayFetchedAt: string | null | undefined;
  displaySummary: DashboardShellSnapshot["summary"] | undefined;
  displaySyncState: DashboardSyncState;
  displayWarnings: string[];
  error: string | null;
  isHydrating: boolean;
  isRefreshing: boolean;
  mediaExportUrl: string | null;
  onRefresh: () => void;
  overviewPhysicalTotal: number;
  platformHealth: PlatformHealth;
  route: DashboardRoute;
}) {
  const now = useNow(FRESHNESS_TICK_MS);
  const pageCopy = getPageCopy(route);
  const isOverviewRoute = route === "overview";
  const isCodecLabRoute = route === "codecLab";
  const syncNeedsAttention = Boolean(error) || displayWarnings.length > 0 || ["degraded", "error"].includes(displaySyncState.status);
  const showSyncBanner = !isCodecLabRoute && syncNeedsAttention && (!isOverviewRoute || displayWarnings.length === 0);
  const isReadOnly = route === "priorities";
  const syncedAt = displaySyncState.lastSuccessfulUpdateAt ?? displayFetchedAt ?? null;
  const freshness = formatFreshness(syncedAt, now);
  const freshnessText = isOverviewRoute && displaySummary && syncedAt ? freshness.label.replace(/^Bijgewerkt/, "bijgewerkt") : freshness.label;
  const stamp = syncedAt ? <time dateTime={syncedAt} title={freshness.title}>{freshnessText}</time> : freshnessText;
  // The source status lives once, in the top bar; the page header names the page and its actions.
  const description = isOverviewRoute && displaySummary
    ? <>{formatCount(overviewPhysicalTotal)} fysieke bestanden · {stamp}</>
    : stamp;

  return (
    <section className="route-header">
      <PageHeader
        actions={<>
          <span className="route-header__phone-status"><HealthChip health={platformHealth} /></span>
          {isReadOnly ? <StatusChip label="Alleen-lezen controle" tone="info" /> : null}
          <button className="ds-button" disabled={isRefreshing} onClick={onRefresh} type="button"><Icon icon={RefreshCw} /><span className="ds-button__label">{isRefreshing ? "Vernieuwen…" : "Vernieuwen"}</span></button>
          {mediaExportUrl ? <a className="ds-button" href={mediaExportUrl}><Icon icon={Download} /><span className="ds-button__label">CSV exporteren</span></a> : null}
        </>}
        description={isCodecLabRoute ? undefined : description}
        title={pageCopy.heading}
      />
      {showSyncBanner ? <SyncBanner compact syncState={displaySyncState} error={error} fetchedAt={displayFetchedAt ?? null} loading={isHydrating} warnings={displayWarnings} /> : null}
    </section>
  );
}
