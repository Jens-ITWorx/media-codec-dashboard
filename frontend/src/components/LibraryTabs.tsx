import type { MouseEvent } from "react";

import type { DashboardRoute } from "../lib/types";
import "./LibraryWorkspaceRegie.css";

type LibraryTab = Extract<DashboardRoute, "films" | "series" | "priorities" | "library">;

const TABS: ReadonlyArray<{ label: string; name?: string; route: LibraryTab }> = [
  { label: "Films", route: "films" },
  { label: "Series", route: "series" },
  { label: "Besparing", name: "Grootste besparing", route: "priorities" },
  { label: "De wand", route: "library" },
];

/** The four views of Bibliotheek, the same row above the lists and above De wand. Each is its own route and a real link. */
export function LibraryTabs({ onFollowRoute, route, routeHref }: {
  onFollowRoute: (event: MouseEvent<HTMLAnchorElement>, destination: DashboardRoute) => void;
  route: DashboardRoute;
  routeHref: (destination: DashboardRoute) => string;
}) {
  return (
    <nav aria-label="Bibliotheek" className="bib-seg">
      {TABS.map((tab) => (
        <a aria-current={route === tab.route ? "page" : undefined} aria-label={tab.name} href={routeHref(tab.route)} key={tab.route} onClick={(event) => onFollowRoute(event, tab.route)}>{tab.label}</a>
      ))}
    </nav>
  );
}
