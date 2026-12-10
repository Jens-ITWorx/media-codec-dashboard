import { createRef } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppShell } from "../components/AppShell";
import type { DashboardRoute } from "../lib/types";

afterEach(cleanup);

function renderShell(route: DashboardRoute = "overview") {
  return render(
    <AppShell
      globalSearch=""
      inputRef={createRef<HTMLInputElement>()}
      mainClassName="dashboard"
      navCounts={{}}
      onFollowRoute={() => undefined}
      onGlobalSearchChange={() => undefined}
      onSearch={() => undefined}
      onSearchScopeChange={() => undefined}
      platformHealth="ready"
      resetKey={route}
      route={route}
      routeHref={(destination) => destination === "overview" ? "/" : `/${destination}`}
      searchScope="films"
    >
      <p>Werkruimte</p>
    </AppShell>,
  );
}

const PRIMARY = ["Overzicht", "Bibliotheek", "Kwaliteit", "Verwerking", "Resultaten"];
const primaryLinks = () => within(screen.getByRole("navigation", { name: "Hoofdnavigatie" })).getAllByRole("link");
const currentPrimary = () => primaryLinks().filter((link) => link.getAttribute("aria-current") === "page").map((link) => link.querySelector(".rk-nav__label")?.textContent);

describe("AppShell", () => {
  it("offers the five destinations in one top navigation, without a collapsible sidebar", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const { container } = renderShell();

    expect(screen.queryByRole("button", { name: /Navigatie (in|uit)klappen/ })).not.toBeInTheDocument();
    expect(container.querySelector(".sidebar")).toBeNull();
    expect(primaryLinks().map((link) => link.querySelector(".rk-nav__label")?.textContent)).toEqual(PRIMARY);

    // Afwerking slice 4: the results screen is Resultaten in the top bar and in the bottom tabs; it lands on its
    // first tab, Inzichten (/statistics).
    const resultsLink = screen.getByRole("link", { name: "Resultaten" });
    expect(resultsLink).toHaveAttribute("href", "/statistics");
    expect(resultsLink.querySelector(".rk-nav__short")).toHaveTextContent("Resultaten");
    expect(screen.queryByText("Historie")).not.toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Instellingen" })).toHaveLength(1);
    // The shell no longer remembers a sidebar state.
    expect(setItem).not.toHaveBeenCalled();
    setItem.mockRestore();
  });

  it("states the source status once, in the top bar, with an icon", () => {
    const { container } = renderShell();
    expect(screen.getAllByText("Bronnen bijgewerkt")).toHaveLength(1);
    expect(container.querySelector(".rk-top .ds-status--ok svg")).not.toBeNull();
    expect(screen.queryByText("Verbonden bronnen")).not.toBeInTheDocument();
  });

  it("has no Meer menu: Grootste besparing lives in Bibliotheek and Inzichten on the Resultaten screen", () => {
    const { container } = renderShell("priorities");
    expect(container.querySelector(".rk-more")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Aanvullende werkruimtes" })).not.toBeInTheDocument();
    expect(screen.queryByText("Meer")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Codec-inventaris" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Inzichten" })).not.toBeInTheDocument();
    // Only the five destinations, the brand, the gear and the skip link remain as links in the shell.
    expect(screen.getAllByRole("navigation")).toHaveLength(1);
  });

  it.each([
    ["overview", ["Overzicht"]],
    ["series", ["Bibliotheek"]],
    ["films", ["Bibliotheek"]],
    // Grootste besparing is a view of Bibliotheek (Afwerking slice 2).
    ["priorities", ["Bibliotheek"]],
    ["ledger", ["Resultaten"]],
    // Geschiedenis and Inzichten are the two tabs of the Resultaten screen.
    ["statistics", ["Resultaten"]],
    ["settings", []],
  ] as const)("marks the right destination as current on %s", (route, expected) => {
    renderShell(route);
    expect(currentPrimary()).toEqual(expected);
  });

  it("puts the skip link first and keeps search reachable by name", () => {
    renderShell();
    expect(screen.getAllByRole("link")[0]).toHaveTextContent("Ga naar inhoud");
    expect(screen.getByRole("searchbox", { name: "Zoek in de mediabibliotheek" })).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveTextContent("Werkruimte");
  });

  it("marks Instellingen as the current page on its own route", () => {
    renderShell("settings");
    expect(screen.getByRole("link", { name: "Instellingen" })).toHaveAttribute("aria-current", "page");
  });
});
