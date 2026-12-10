import type { DashboardRoute } from "./types";

export const ROUTE_PATHS: Record<DashboardRoute, string> = {
  codecLab: "/codec-lab",
  films: "/films",
  ledger: "/ledger",
  overview: "/",
  statistics: "/statistics",
  priorities: "/priorities",
  processing: "/processing",
  quality: "/quality",
  series: "/series",
  settings: "/settings",
};

/**
 * Public route names are deliberately boring and stable. These aliases keep
 * bookmarks and links from older dashboard releases working while the shell
 * presents the smaller task-oriented navigation.
 */
export const ROUTE_ALIASES: Record<string, DashboardRoute> = {
  "/codec-opportunities": "priorities",
  "/history": "ledger",
  "/insights": "statistics",
  "/library": "films",
  "/operations": "processing",
  "/quality-control": "quality",
};

function normalizePathname(pathname: string): string {
  return pathname.replace(/\/+/g, "/").replace(/\/+$/, "") || "/";
}

export function getRouteFromPathname(pathname: string): DashboardRoute {
  const normalized = normalizePathname(pathname);

  if (ROUTE_ALIASES[normalized]) {
    return ROUTE_ALIASES[normalized];
  }

  if (normalized === ROUTE_PATHS.codecLab) {
    return "codecLab";
  }
  if (normalized === ROUTE_PATHS.series) {
    return "series";
  }

  if (normalized === ROUTE_PATHS.films) {
    return "films";
  }

  if (normalized === ROUTE_PATHS.priorities) {
    return "priorities";
  }

  if (normalized === ROUTE_PATHS.quality) {
    return "quality";
  }

  if (normalized === ROUTE_PATHS.processing) {
    return "processing";
  }

  if (normalized === ROUTE_PATHS.statistics) {
    return "statistics";
  }

  if (normalized === ROUTE_PATHS.settings) {
    return "settings";
  }

  if (normalized === ROUTE_PATHS.ledger) {
    return "ledger";
  }

  return "overview";
}

export function getCanonicalRoutePath(route: DashboardRoute): string {
  return ROUTE_PATHS[route];
}

export function isResultsRoute(route: DashboardRoute): boolean {
  return route === "statistics" || route === "ledger" || route === "codecLab";
}
