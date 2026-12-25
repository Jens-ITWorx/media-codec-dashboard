import { useRef, type ReactNode } from "react";

import { useShellKeys } from "../hooks/useShellKeys";
import { useVisibleWarmup } from "../hooks/useVisibleWarmup";
import type { GpuStatus } from "../lib/gpuStatus";
import type { SystemSignal, SystemStatus } from "../lib/systemSignal";
import type { DashboardRoute } from "../lib/types";
import { BrandMark } from "./BrandMark";
import { RouteErrorBoundary } from "./RouteErrorBoundary";
import { PrimaryNavigation, SearchControl, SearchDialog } from "./Navigation";
import { StatusChip, type Tone } from "./ui";
import { BlockerClaimProvider, BlockerLine, useBlockerClaims } from "./ui/BlockerLine";
import { LightToggle, MotionToggle } from "./ui/MotionToggle";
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

/** What the top bar needs from the live polling: whether the last read is too old, and when the last one succeeded. */
export type LiveFreshness = { lastSuccessfulAt: number | null; stale: boolean };

const CLOCK = new Intl.DateTimeFormat("nl-BE", { hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * The live dot with the time of the last successful live read. Grey when the read is stale or the status is not
 * confirmed or unreachable; the time then says "verouderd" in coral where the data is old. It breathes only while
 * the system is confirmed active and the read is fresh.
 */
function LiveDot({ gpu, live, status }: { gpu?: GpuStatus; live: LiveFreshness; status: SystemStatus }) {
  const unknown = status === "unconfirmed" || status === "unreachable";
  const old = live.stale || status === "unreachable";
  const time = live.lastSuccessfulAt == null ? "—" : CLOCK.format(live.lastSuccessfulAt);
  const text = `${old ? "verouderd" : unknown || !live.lastSuccessfulAt ? "onbevestigd" : "live"} · ${time}`;
  return (
    <span className="rk-live ds-reveal-host" tabIndex={0} title={`Live status: ${text}`}>
      <span aria-hidden="true" key={live.lastSuccessfulAt} className="rk-live__dot" data-breathing={status === "active" && !live.stale} data-stale={live.stale || unknown} />
      {/* Rust: a fresh time waits for hover; "verouderd" is a warning and always stays visible. */}
      {/* Hybride v3: what the GPU does now stands beside the dot; the time of the read waits for hover. */}
      {gpu ? <span className="rk-live__gpu" data-state={gpu.state}>{gpu.label}</span> : null}
      <span className={old ? "rk-live__time" : "rk-live__time ds-reveal-row"} data-stale={old}>{text}</span>
    </span>
  );
}

export function AppShell({
  children,
  globalSearch,
  gpu,
  live,
  mainClassName,
  onBlockerNavigate,
  onFollowRoute,
  onGlobalSearchChange,
  onSearch,
  onSearchOpenChange,
  onSearchScopeChange,
  platformHealth,
  resetKey,
  route,
  routeHref,
  searchOpen,
  searchResults,
  searchScope,
  signal,
}: {
  children: ReactNode;
  globalSearch: string;
  /** The GPU line beside the live dot (`getGpuStatus`). */
  gpu?: GpuStatus;
  live: LiveFreshness;
  mainClassName: string;
  navCounts?: Partial<Record<DashboardRoute, string>>;
  /** Opens the route of the blocker, with the tab or section that holds it. */
  onBlockerNavigate: (destination: DashboardRoute) => void;
  onFollowRoute: (event: React.MouseEvent<HTMLAnchorElement>, destination: DashboardRoute) => void;
  onGlobalSearchChange: (value: string) => void;
  onSearch: () => void;
  onSearchOpenChange: (open: boolean) => void;
  onSearchScopeChange: (scope: "all" | "films" | "series") => void;
  platformHealth: PlatformHealth;
  resetKey: DashboardRoute;
  route: DashboardRoute;
  routeHref: (destination: DashboardRoute) => string;
  searchOpen: boolean;
  /** What App shows under the search form once a search ran. */
  searchResults?: ReactNode;
  searchScope: "all" | "films" | "series";
  signal: SystemSignal;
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
  // Escape returns focus to what opened the search: the control, or what had focus when / or Ctrl/Cmd+K was pressed.
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const searchOpenerRef = useRef<HTMLElement | null>(null);
  const openSearch = () => {
    const active = document.activeElement;
    searchOpenerRef.current = active instanceof HTMLElement && active !== document.body ? active : searchButtonRef.current;
    onSearchOpenChange(true);
  };
  useShellKeys(openSearch);
  // Overzicht and Verwerking show the blocker as their heading once they are mounted and claim it; until then (their
  // chunk loads, fails, or the screen throws) the line stays. Never hidden by route alone.
  const { claimed, claims } = useBlockerClaims();

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content" onClick={(event) => { event.preventDefault(); document.getElementById("main-content")?.focus(); }}>Ga naar inhoud</a>
      <header className="rk-top">
        {/* The mark: three standing spines, the last one green, and the name on two lines. */}
        <a aria-label="Media Codec" className="rk-top__brand" href={routeHref("overview")} onClick={(event) => onFollowRoute(event, "overview")}>
          <BrandMark />
          <span className="rk-top__name">Media Codec</span>
        </a>
        <PrimaryNavigation onFollowRoute={onFollowRoute} route={route} routeHref={routeHref} />
        <SearchControl buttonRef={searchButtonRef} onOpen={openSearch} />
        <LiveDot gpu={gpu} live={live} status={signal.status} />
        {/* The one place that states source status on wide screens; phones show it in the page header. */}
        <span className="rk-top__status" tabIndex={0} title={HEALTH_LABELS[platformHealth]}><HealthChip health={platformHealth} /></span>
        <a aria-current={route === "settings" ? "page" : undefined} className="rk-top__settings" href={routeHref("settings")} onClick={(event) => onFollowRoute(event, "settings")} title="Instellingen"><svg aria-hidden="true" className="rk-icon" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg><span className="ds-visually-hidden">Instellingen</span></a>
        {/* Contrast lives in Instellingen › Weergave and under C. On a phone these two move there as well. */}
        <span aria-label="Weergave" className="rk-toggles" role="group">
          <LightToggle />
          <MotionToggle />
        </span>
      </header>
      <SearchDialog onChange={onGlobalSearchChange} onClose={() => onSearchOpenChange(false)} onScopeChange={onSearchScopeChange} onSubmit={onSearch} open={searchOpen} returnFocusRef={searchOpenerRef} scope={searchScope} value={globalSearch}>
        {searchResults}
      </SearchDialog>
      <BlockerLine claimed={claimed} freshness={live} onNavigate={onBlockerNavigate} signal={signal} />
      {/* Details open in place on each screen; nothing stands beside the page. */}
      <div className="rk-body">
        <main className={mainClassName} id="main-content" tabIndex={-1}>
          <BlockerClaimProvider claims={claims}><RouteErrorBoundary resetKey={resetKey}>{children}</RouteErrorBoundary></BlockerClaimProvider>
        </main>
      </div>
    </div>
  );
}
