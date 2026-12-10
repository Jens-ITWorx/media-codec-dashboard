import type { ReactNode, RefObject } from "react";

import { useVisibleWarmup } from "../hooks/useVisibleWarmup";
import type { DashboardRoute } from "../lib/types";
import { RouteErrorBoundary } from "./RouteErrorBoundary";
import { GlobalSearch, PrimaryNavigation, SettingsIcon } from "./Navigation";
import { StatusChip, type Tone } from "./ui";
import "./shell.css";

export type PlatformHealth = "attention" | "ready" | "syncing" | "unknown";

const HEALTH_LABELS: Record<PlatformHealth, string> = {
  attention: "Bronwaarschuwing",
  ready: "Bronnen bijgewerkt",
  syncing: "Synchroniseert",
  unknown: "Bronstatus niet bevestigd",
};
const HEALTH_TONES: Record<PlatformHealth, Tone> = { attention: "warning", ready: "ok", syncing: "info", unknown: "unknown" };

/** Source status. The top bar shows it on wide screens, the page header on phones; never both. */
export function HealthChip({ health }: { health: PlatformHealth }) {
  return <StatusChip label={HEALTH_LABELS[health]} tone={HEALTH_TONES[health]} />;
}

export function AppShell({
  children,
  globalSearch,
  inputRef,
  mainClassName,
  navCounts,
  onFollowRoute,
  onGlobalSearchChange,
  onSearch,
  onSearchScopeChange,
  platformHealth,
  resetKey,
  route,
  routeHref,
  searchScope,
}: {
  children: ReactNode;
  globalSearch: string;
  inputRef: RefObject<HTMLInputElement>;
  mainClassName: string;
  navCounts: Partial<Record<DashboardRoute, string>>;
  onFollowRoute: (event: React.MouseEvent<HTMLAnchorElement>, destination: DashboardRoute) => void;
  onGlobalSearchChange: (value: string) => void;
  onSearch: () => void;
  onSearchScopeChange: (scope: "all" | "films" | "series") => void;
  platformHealth: PlatformHealth;
  resetKey: DashboardRoute;
  route: DashboardRoute;
  routeHref: (destination: DashboardRoute) => string;
  searchScope: "all" | "films" | "series";
}) {
  // Pull the heavier read-only workspace chunks in after the initial shell has
  // settled so Quality, Insights and History open as near-instant route changes
  // on the LAN without delaying the first dashboard paint. The shared warmup
  // lifecycle resumes after hidden tabs and owns timer/listener cleanup.
  useVisibleWarmup({
    enabled: true,
    initialDelayMs: 1_800,
    warm: async () => {
      await Promise.all([
        import("./QualityAuditWorkspace"),
        import("./StatisticsWorkspace"),
        import("./LedgerWorkspace"),
      ]);
      return true;
    },
  });

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content" onClick={(event) => { event.preventDefault(); document.getElementById("main-content")?.focus(); }}>Ga naar inhoud</a>
      <header className="rk-top">
        <a className="rk-top__brand" href={routeHref("overview")} onClick={(event) => onFollowRoute(event, "overview")}>
          <img alt="" height="32" src="/media-codec-dashboard-icon.svg" width="32" />
          <span>Media Fidelity Control</span>
        </a>
        <PrimaryNavigation navCounts={navCounts} onFollowRoute={onFollowRoute} route={route} routeHref={routeHref} />
        <GlobalSearch inputRef={inputRef} onChange={onGlobalSearchChange} onScopeChange={onSearchScopeChange} onSubmit={onSearch} scope={searchScope} value={globalSearch} />
        {/* The one place that states source status on wide screens; phones show it in the page header. */}
        <span className="rk-top__status" title={HEALTH_LABELS[platformHealth]}><HealthChip health={platformHealth} /></span>
        <a aria-current={route === "settings" ? "page" : undefined} aria-label="Instellingen" className="rk-top__settings" href={routeHref("settings")} onClick={(event) => onFollowRoute(event, "settings")} title="Instellingen"><SettingsIcon /></a>
      </header>
      <main className={mainClassName} id="main-content" tabIndex={-1}>
        <RouteErrorBoundary resetKey={resetKey}>{children}</RouteErrorBoundary>
      </main>
    </div>
  );
}
