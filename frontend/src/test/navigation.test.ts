import { describe, expect, it } from "vitest";

import { isDestinationActive } from "../components/Navigation";
import { getCanonicalRoutePath, getRouteFromPathname, parseWallLocation, ROUTE_ALIASES, ROUTE_PATHS, toWallSearch } from "../lib/navigation";
import { getPageCopy, PRIMARY_DESTINATIONS } from "../lib/routeConfig";

describe("dashboard route contract", () => {
  it("keeps the six daily destinations in one ordered navigation contract", () => {
    expect(PRIMARY_DESTINATIONS.map((destination) => destination.route)).toEqual([
      "overview",
      // Hybride v3: Bibliotheek opens on Films (/movies); Series, Grootste besparing and De wand (/bibliotheek) are its views.
      "films",
      // Hybride v3 details pass 2: the order of the mockups, Verwerking before Kwaliteit.
      "processing",
      "quality",
      // Afwerking slice 4: Resultaten lands on its first tab, Inzichten (/statistics); /ledger opens Geschiedenis.
      "statistics",
      "settings",
    ]);
  });

  it("calls the results destination Resultaten on wide screens and on the phone", () => {
    // Afwerking slice 4: Geschiedenis + Inzichten became one screen named Resultaten; the route stays /ledger.
    // "Resultaten" is no longer than "Verwerking", so it fits the five bottom tabs at 375 px.
    const results = PRIMARY_DESTINATIONS.find((destination) => destination.route === "statistics")!;
    expect(results).toMatchObject({ label: "Resultaten", shortLabel: "Resultaten" });
    const longest = Math.max(...PRIMARY_DESTINATIONS.filter((destination) => destination.route !== "settings" && destination.route !== "statistics").map((destination) => destination.shortLabel.length));
    expect(results.shortLabel.length).toBeLessThanOrEqual(longest);
  });

  it.each(Object.entries(ROUTE_PATHS) as Array<[keyof typeof ROUTE_PATHS, string]>) ("resolves the canonical %s route", (route, pathname) => {
      expect(getRouteFromPathname(`${pathname}/`)).toBe(route);
      expect(getCanonicalRoutePath(route)).toBe(pathname);
    });

  it.each([
    ["/library", "films"],
    ["/quality-control", "quality"],
    ["/operations", "processing"],
    ["/history", "ledger"],
    ["/insights", "statistics"],
    ["/codec-opportunities", "priorities"],
  ] as const)("keeps the legacy %s deep link on %s", (pathname, route) => {
    expect(getRouteFromPathname(`${pathname}/`)).toBe(route);
  });
  it("names both tabs of Resultaten in their page copy while the paths stay", () => {
    // Afwerking slice 4: one page name for /ledger and /statistics; each route names its own tab.
    expect(getPageCopy("ledger")).toMatchObject({ heading: "Resultaten", tab: "Geschiedenis" });
    expect(getPageCopy("statistics")).toMatchObject({ heading: "Resultaten", tab: "Inzichten" });
    expect(ROUTE_PATHS.ledger).toBe("/ledger");
    // Afwerking slice 2: /priorities is the view "Grootste besparing" of Bibliotheek; the page is named after it.
    expect(getPageCopy("priorities")).toMatchObject({ heading: "Grootste besparing", shortHeading: "Grootste besparing" });
    expect(ROUTE_PATHS.priorities).toBe("/priorities");
    expect(ROUTE_PATHS.statistics).toBe("/statistics");
  });

  it("resolves /bibliotheek to library", () => {
    expect(ROUTE_PATHS.library).toBe("/bibliotheek");
    expect(getRouteFromPathname("/bibliotheek")).toBe("library");
    expect(getRouteFromPathname("/bibliotheek/")).toBe("library");
    expect(getPageCopy("library")).toMatchObject({ heading: "Bibliotheek" });
  });

  it("keeps /library on films and every older alias", () => {
    // Old bookmarks do not change: /library stays the film list, not the wall.
    expect(ROUTE_ALIASES["/library"]).toBe("films");
    for (const [pathname, route] of Object.entries(ROUTE_ALIASES)) {
      expect(getRouteFromPathname(pathname), pathname).toBe(route);
    }
  });

  it("Bibliotheek nav goes to /films and stays active on library, films, series and priorities", () => {
    const library = PRIMARY_DESTINATIONS.find((destination) => destination.label === "Bibliotheek")!;
    expect(library.route).toBe("films");
    expect(ROUTE_PATHS[library.route]).toBe("/films");
    for (const route of ["library", "films", "series", "priorities"] as const) expect(isDestinationActive(route, library.route), route).toBe(true);
    for (const route of ["overview", "quality", "processing", "statistics", "ledger", "settings"] as const) expect(isDestinationActive(route, library.route), route).toBe(false);
    // No other destination claims the lists.
    expect(isDestinationActive("films", "quality")).toBe(false);
  });

  it("reads kind, shelf and title of the wall from the query", () => {
    expect(parseWallLocation("")).toEqual({ kind: "film", shelf: null, titleKey: null });
    expect(parseWallLocation("?soort=series&plank=3&titel=serie:series:v1:sonarr:default:1")).toEqual({ kind: "serie", shelf: 3, titleKey: "serie:series:v1:sonarr:default:1" });
    expect(parseWallLocation("?soort=films&plank=7&titel=film:123")).toEqual({ kind: "film", shelf: 7, titleKey: "film:123" });
    // Nonsense falls back: an unknown kind is films, a shelf is a whole number from 1, a title needs a shelf and its own kind.
    expect(parseWallLocation("?soort=boeken&plank=0")).toEqual({ kind: "film", shelf: null, titleKey: null });
    expect(parseWallLocation("?plank=2.5&titel=film:1")).toEqual({ kind: "film", shelf: null, titleKey: null });
    expect(parseWallLocation("?plank=2&titel=serie:x")).toEqual({ kind: "film", shelf: 2, titleKey: null });
  });

  it("writes kind, shelf, title and filters back in one order", () => {
    expect(toWallSearch({ kind: "film", shelf: null, titleKey: null }, new URLSearchParams())).toBe("");
    expect(toWallSearch({ kind: "serie", shelf: null, titleKey: null }, new URLSearchParams())).toBe("?soort=series");
    expect(toWallSearch({ kind: "film", shelf: 3, titleKey: "film:1" }, new URLSearchParams("status=niet"))).toBe("?plank=3&titel=film%3A1&status=niet");
    for (const search of ["?soort=series&plank=3&titel=serie%3Aa&q=one&status=deels", "?plank=1&codec=hevc"]) {
      const params = new URLSearchParams(search);
      const filters = new URLSearchParams([...params].filter(([key]) => !["soort", "plank", "titel"].includes(key)));
      expect(toWallSearch(parseWallLocation(search), filters)).toBe(search);
    }
  });
});
