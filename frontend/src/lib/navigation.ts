import type { DashboardRoute } from "./types";

export const ROUTE_PATHS: Record<DashboardRoute, string> = {
  codecLab: "/codec-lab",
  films: "/films",
  ledger: "/ledger",
  library: "/bibliotheek",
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

  if (normalized === ROUTE_PATHS.library) {
    return "library";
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

/**
 * Where De wand stands, as the address says it (`/bibliotheek?soort=series&plank=3&titel=serie:<id>`). Without
 * `soort` it is the films. A shelf is a whole number from 1; a title only counts with a shelf and of its own kind.
 * The filters (`q`, `status`, `codec`, `res`, `grootte`) are read by the wall itself (`filtersFromQuery`).
 */
export type WallLocation = { kind: "film" | "serie"; shelf: number | null; titleKey: string | null };

/** The film or series whose dossier De wand opens in its own list. */
export type WallDossier = { route: "films"; id: number; title: string } | { route: "series"; id: string; title: string };

export const WALL_LOCATION_KEYS = ["soort", "plank", "titel"] as const;

export function parseWallLocation(search: string): WallLocation {
  const params = new URLSearchParams(search);
  const kind = params.get("soort") === "series" ? "serie" : "film";
  const rawShelf = params.get("plank") ?? "";
  const shelf = /^[1-9]\d*$/.test(rawShelf) ? Number(rawShelf) : null;
  const title = params.get("titel") ?? "";
  const titleKey = shelf !== null && title.startsWith(`${kind}:`) && title.length > kind.length + 1 ? title : null;
  return { kind, shelf, titleKey };
}

/** The query of a wall location followed by its filters, in one stable order; "" for the plain wall of films. */
export function toWallSearch(location: WallLocation, filters: URLSearchParams): string {
  const params = new URLSearchParams();
  if (location.kind === "serie") params.set("soort", "series");
  if (location.shelf !== null) {
    params.set("plank", String(location.shelf));
    if (location.titleKey !== null) params.set("titel", location.titleKey);
  }
  for (const [key, value] of filters) if (!(WALL_LOCATION_KEYS as readonly string[]).includes(key)) params.append(key, value);
  const query = params.toString();
  return query ? `?${query}` : "";
}
