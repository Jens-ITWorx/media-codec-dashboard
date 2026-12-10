import { describe, expect, it } from "vitest";

import { getCanonicalRoutePath, getRouteFromPathname, ROUTE_PATHS } from "../lib/navigation";
import { getPageCopy, PRIMARY_DESTINATIONS } from "../lib/routeConfig";

describe("dashboard route contract", () => {
  it("keeps the six daily destinations in one ordered navigation contract", () => {
    expect(PRIMARY_DESTINATIONS.map((destination) => destination.route)).toEqual([
      "overview",
      "films",
      "quality",
      "processing",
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
});
