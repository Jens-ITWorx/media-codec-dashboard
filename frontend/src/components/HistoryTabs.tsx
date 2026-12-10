import type { MouseEvent } from "react";

import type { DashboardRoute } from "../lib/types";
import "./LedgerWorkspaceRegie.css";

const TABS: ReadonlyArray<{ label: string; route: Extract<DashboardRoute, "ledger" | "statistics" | "codecLab"> }> = [
  // Inzichten first: it answers what the work delivered and is where Resultaten lands (Afwerking slice 4).
  { label: "Inzichten", route: "statistics" },
  { label: "Geschiedenis", route: "ledger" },
  { label: "Codec Lab", route: "codecLab" },
];

/**
 * The tabs of the Resultaten screen. Each tab is
 * its own route and a real link, so `/ledger` and `/statistics` keep working
 * and a modified click opens a new browser tab. Not lazy: the tabs are usable
 * while the workspace below them is still loading.
 */
export function HistoryTabs({ onFollowRoute, route, routeHref }: {
  onFollowRoute: (event: MouseEvent<HTMLAnchorElement>, destination: DashboardRoute) => void;
  route: DashboardRoute;
  routeHref: (destination: DashboardRoute) => string;
}) {
  return (
    <nav aria-label="Onderdelen van Resultaten" className="gs-tabs">
      {TABS.map((tab) => (
        <a aria-current={route === tab.route ? "page" : undefined} href={routeHref(tab.route)} key={tab.route} onClick={(event) => onFollowRoute(event, tab.route)}>{tab.label}</a>
      ))}
    </nav>
  );
}
