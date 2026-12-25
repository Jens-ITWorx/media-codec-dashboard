import { lazy, Suspense, useState, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppShell } from "../components/AppShell";
import { OwnBlocker } from "../components/ui/BlockerLine";
import { readWorkspacePreferences } from "../lib/preferences";
import type { SystemSignal } from "../lib/systemSignal";
import type { DashboardRoute } from "../lib/types";

afterEach(() => {
  cleanup();
  localStorage.clear();
  for (const key of ["motion", "contrast", "light"]) delete document.documentElement.dataset[key];
});

const SIGNAL: SystemSignal = {
  status: "active",
  stages: [{ id: "processing", label: "Bezig", count: 1, current: true, tone: "default", route: "processing" }],
  event: null,
  todo: [],
};
// 14:02 local time, the clock the live dot shows.
const LAST_SUCCESS = new Date(2026, 11, 11, 14, 2).getTime();

type ShellOptions = { children?: ReactNode; live?: { lastSuccessfulAt: number | null; stale: boolean }; signal?: SystemSignal; onNavigate?: (route: DashboardRoute) => void; onSearch?: (scope: SearchScope, value: string) => void };
type SearchScope = "all" | "films" | "series";

/** The shell with the search state App keeps: the dialog, its text and its scope. */
function Shell({ children, route, live, signal, onNavigate, onSearch }: Required<Omit<ShellOptions, "children">> & { children?: ReactNode; route: DashboardRoute }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [scope, setScope] = useState<SearchScope>("all");
  return (
    <AppShell
      globalSearch={value}
      live={live}
      mainClassName="dashboard"
      navCounts={{}}
      onFollowRoute={() => undefined}
      onBlockerNavigate={onNavigate}
      onGlobalSearchChange={setValue}
      onSearch={() => onSearch(scope, value)}
      onSearchOpenChange={setOpen}
      onSearchScopeChange={setScope}
      platformHealth="ready"
      resetKey={route}
      route={route}
      routeHref={(destination) => destination === "overview" ? "/" : `/${destination}`}
      searchOpen={open}
      searchResults={<p>Resultaten van de bibliotheek</p>}
      searchScope={scope}
      signal={signal}
    >
      {children ?? <p>Werkruimte</p>}
    </AppShell>
  );
}

function renderShell(route: DashboardRoute = "overview", { children, live = { lastSuccessfulAt: LAST_SUCCESS, stale: false }, signal = SIGNAL, onNavigate = () => undefined, onSearch = () => undefined }: ShellOptions = {}) {
  return render(<Shell live={live} onNavigate={onNavigate} onSearch={onSearch} route={route} signal={signal}>{children}</Shell>);
}

const PRIMARY = ["Overzicht", "Bibliotheek", "Verwerking", "Kwaliteit", "Resultaten"];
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
    // Ctrl/Cmd+K opens the search dialog with its field ready.
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(screen.getByRole("searchbox", { name: "Zoek in de mediabibliotheek" })).toHaveFocus();
    expect(screen.getByRole("main")).toHaveTextContent("Werkruimte");
  });

  it("keeps a quiet bar: search, the light and motion buttons and Instellingen, with the body below", () => {
    const { container } = renderShell();
    const bar = screen.getByRole("banner");
    // Exactly these three buttons, in this order, by their accessible names.
    expect(within(bar).getAllByRole("button")).toEqual(["Zoeken", "Licht aan", "Beweging uit"].map((name) => within(bar).getByRole("button", { name })));
    expect(within(bar).getByRole("link", { name: "Instellingen" })).toHaveTextContent("Instellingen");
    // Search is one control in the bar; the field lives in the dialog it opens.
    expect(within(bar).queryByRole("searchbox")).toBeNull();
    expect(within(bar).getByRole("button", { name: "Zoeken" })).toHaveAttribute("aria-haspopup", "dialog");
    // Contrast lives in Instellingen and under C; there are no lenses and no toggle tracks any more.
    expect(within(bar).queryByRole("button", { name: /Contrast/ })).toBeNull();
    expect(screen.queryByRole("group", { name: "Focus-lens" })).toBeNull();
    expect(container.querySelector(".ds-toggle__track, .rk-nav__icon")).toBeNull();
    const order = [...bar.children].map((child) => child.className.split(" ")[0]);
    expect(order).toEqual(["rk-top__brand", "rk-nav", "rk-search", "rk-live", "rk-top__status", "rk-top__settings", "rk-toggles"]);

    // No strip, no glow and no grain: the body follows the blocker line.
    expect(screen.queryByRole("region", { name: "Signaalstrook" })).toBeNull();
    expect(container.querySelector(".ds-ambient, .ds-grain, .rk-strip")).toBeNull();
    const body = container.querySelector(".rk-body")!;
    // Details open in place on each screen: the body holds the page alone, with no column beside it.
    expect(body.children).toHaveLength(1);
    expect(body.querySelector(":scope > main#main-content")).toHaveClass("dashboard");
  });

  it("draws the brand as the shared mark with the name on one line (Hybride v3)", () => {
    renderShell();
    const brand = screen.getByRole("link", { name: "Media Codec" });
    expect(brand).toHaveAttribute("href", "/");
    expect(brand.querySelector("img")).toBeNull();
    expect(brand.querySelectorAll("svg.brand-mark")).toHaveLength(1);
    expect(brand.querySelectorAll(".rk-top__name br")).toHaveLength(0);
    expect(brand.querySelector(".rk-top__name")).toHaveTextContent(/^Media Codec$/);
  });

  it.each(["series", "films", "priorities", "quality", "ledger", "statistics", "codecLab", "settings"] as const)(
    "shows a blocker on %s",
    (route) => {
      const onNavigate = vi.fn();
      renderShell(route, { signal: { ...SIGNAL, status: "attention", event: { key: "storage", title: "Te weinig vrije ruimte", route: "processing" } }, onNavigate });
      expect(screen.getByRole("region", { name: "Blokkade" })).toHaveTextContent("Te weinig vrije ruimte");
      fireEvent.click(screen.getByRole("link", { name: "Blokkade bekijken" }));
      expect(onNavigate).toHaveBeenCalledWith("processing");
    },
  );

  const BLOCKED = { ...SIGNAL, status: "attention" as const, event: { key: "storage", title: "Te weinig vrije ruimte", route: "processing" as const } };
  const STALE_LIVE = { lastSuccessfulAt: LAST_SUCCESS, stale: true };
  const ANNOUNCED = "Te weinig vrije ruimte. Laatst bijgewerkt om 14:02. Wat van Tdarr komt, is onbekend.";
  /** What Overzicht and Verwerking render of the blocker once they are mounted. */
  const OwnScreen = () => <OwnBlocker block={BLOCKED.event} classes={{ root: "own", title: "own__title", detail: "own__detail", stale: "own__stale" }} stale="Laatst bijgewerkt om 14:02. Wat van Tdarr komt, is onbekend." />;
  const announcing = () => screen.queryAllByRole("status").filter((element) => element.textContent !== "");

  it.each(["overview", "processing"] as const)("shows the blocker once on %s when the mounted screen shows it as its heading", (route) => {
    renderShell(route, { children: <OwnScreen />, signal: BLOCKED, live: STALE_LIVE });
    // One Blokkade section (the screen's) and one live region that announces it.
    const regions = screen.getAllByRole("region", { name: "Blokkade" });
    expect(regions).toHaveLength(1);
    expect(regions[0]).toHaveClass("own");
    expect(announcing()).toHaveLength(1);
    expect(announcing()[0]).toHaveTextContent(ANNOUNCED);
  });

  it.each(["overview", "processing"] as const)("keeps the blocker line on %s while the screen is still loading (Suspense)", (route) => {
    const Never = lazy(() => new Promise<{ default: () => JSX.Element }>(() => undefined));
    renderShell(route, { children: <Suspense fallback={<p>Wordt geladen</p>}><Never /></Suspense>, signal: BLOCKED, live: STALE_LIVE });
    expect(screen.getByText("Wordt geladen")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Blokkade" })).toHaveTextContent("Te weinig vrije ruimte");
    expect(screen.getByRole("link", { name: "Blokkade bekijken" })).toBeInTheDocument();
    expect(announcing()).toHaveLength(1);
  });

  it.each(["overview", "processing"] as const)("keeps the blocker line on %s when the screen throws (error boundary)", (route) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const Broken = (): JSX.Element => { throw new Error("chunk failed"); };
    renderShell(route, { children: <Broken />, signal: BLOCKED, live: STALE_LIVE });
    expect(screen.getByRole("alert")).toHaveTextContent("De interface liep vast");
    expect(screen.getByRole("region", { name: "Blokkade" })).toHaveTextContent("Te weinig vrije ruimte");
    expect(announcing()).toHaveLength(1);
    error.mockRestore();
  });

  it("gives the blocker back to the line when the screen that showed it goes away", () => {
    const { rerender } = render(<Shell live={STALE_LIVE} onNavigate={() => undefined} onSearch={() => undefined} route="processing" signal={BLOCKED}><OwnScreen /></Shell>);
    const liveRegion = announcing()[0];
    expect(screen.getAllByRole("region", { name: "Blokkade" })).toHaveLength(1);
    rerender(<Shell live={STALE_LIVE} onNavigate={() => undefined} onSearch={() => undefined} route="processing" signal={BLOCKED}><p>Iets anders</p></Shell>);
    expect(screen.getByRole("region", { name: "Blokkade" })).toHaveClass("rk-blocker");
    // The same live region stays mounted with the same text, so nothing is announced a second time.
    expect(announcing()).toEqual([liveRegion]);
  });

  it("keeps the live region of the blocker line mounted without a blocker", () => {
    renderShell("films");
    expect(screen.queryByRole("region", { name: "Blokkade" })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(/^$/);
  });

  it("shows the stale line on every route", () => {
    renderShell("films", { live: { lastSuccessfulAt: new Date(2026, 11, 11, 14, 1).getTime(), stale: true } });
    expect(screen.getByRole("region", { name: "Blokkade" })).toHaveTextContent("Laatst bijgewerkt om 14:01. Wat van Tdarr komt, is onbekend.");
  });

  it("keeps the skip link focusing the page", () => {
    renderShell();
    fireEvent.click(screen.getByRole("link", { name: "Ga naar inhoud" }));
    expect(screen.getByRole("main")).toHaveFocus();
  });

  it("shows the time of the last live read next to a breathing dot while the system runs", () => {
    const { container } = renderShell();
    const live = container.querySelector(".rk-live")!;
    expect(live).toHaveTextContent("live · 14:02");
    // Rust (spec 8b): the dot stays, the fresh time appears on hover or focus of the live element.
    expect(live).toHaveClass("ds-reveal-host");
    expect(live.querySelector(".rk-live__time")).toHaveClass("ds-reveal-row");
    expect(live.querySelector(".rk-live__dot")).toHaveAttribute("data-stale", "false");
    expect(live.querySelector(".rk-live__dot")).toHaveAttribute("data-breathing", "true");
  });

  it("shows a dash without a successful live read", () => {
    const { container } = renderShell("overview", { live: { lastSuccessfulAt: null, stale: false } });
    expect(container.querySelector(".rk-live")).toHaveTextContent("onbevestigd · —");
  });

  it("marks stale live data", () => {
    const { container } = renderShell("overview", { live: { lastSuccessfulAt: LAST_SUCCESS, stale: true } });
    const live = container.querySelector(".rk-live")!;
    expect(live.querySelector(".rk-live__dot")).toHaveAttribute("data-stale", "true");
    expect(live.querySelector(".rk-live__dot")).toHaveAttribute("data-breathing", "false");
    const time = live.querySelector(".rk-live__time")!;
    expect(time).toHaveTextContent("verouderd · 14:02");
    expect(time).toHaveAttribute("data-stale", "true");
    // A stale read is a warning: always visible, never behind hover.
    expect(time).not.toHaveClass("ds-reveal-row");
  });

  it.each(["unconfirmed", "unreachable"] as const)("does not let the dot breathe when the status is %s", (status) => {
    const { container } = renderShell("overview", { signal: { ...SIGNAL, status } });
    const dot = container.querySelector(".rk-live__dot")!;
    expect(dot).toHaveAttribute("data-breathing", "false");
    expect(dot).toHaveAttribute("data-stale", "true");
  });

  it("marks Instellingen as the current page on its own route", () => {
    renderShell("settings");
    expect(screen.getByRole("link", { name: "Instellingen" })).toHaveAttribute("aria-current", "page");
  });
});

describe("AppShell search dialog", () => {
  const dialog = () => screen.queryByRole("dialog", { name: "Zoeken in je bibliotheek" });
  const field = () => within(dialog()!).getByRole("searchbox", { name: "Zoek in de mediabibliotheek" });
  const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

  it("opens from the Zoeken control, with / and with Ctrl or Cmd+K, and Escape returns focus to what opened it", () => {
    renderShell();
    const opener = within(screen.getByRole("banner")).getByRole("button", { name: "Zoeken" });
    expect(dialog()).toBeNull();

    fireEvent.click(opener);
    expect(field()).toHaveFocus();
    escape();
    expect(dialog()).toBeNull();
    expect(opener).toHaveFocus();

    const settings = screen.getByRole("link", { name: "Instellingen" });
    settings.focus();
    fireEvent.keyDown(settings, { key: "/" });
    expect(field()).toHaveFocus();
    escape();
    expect(dialog()).toBeNull();
    expect(settings).toHaveFocus();

    for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
      settings.focus();
      fireEvent.keyDown(settings, { key: "k", ...modifier });
      expect(field()).toHaveFocus();
      escape();
      expect(settings).toHaveFocus();
    }
  });

  it("keeps the choice of where to search and hands it over with the text", () => {
    const onSearch = vi.fn();
    renderShell("overview", { onSearch });
    fireEvent.click(within(screen.getByRole("banner")).getByRole("button", { name: "Zoeken" }));
    const scope = within(dialog()!).getByRole("combobox", { name: "Zoeken in" });
    expect(within(scope).getAllByRole("option").map((option) => option.textContent)).toEqual(["Alle media", "Films", "Series"]);
    fireEvent.change(scope, { target: { value: "series" } });
    fireEvent.change(field(), { target: { value: "Andor" } });
    fireEvent.click(within(dialog()!).getByRole("button", { name: "Zoeken" }));
    expect(onSearch).toHaveBeenCalledWith("series", "Andor");
    // The results App passes in stand under the form, in the same dialog.
    expect(within(dialog()!).getByText("Resultaten van de bibliotheek")).toBeInTheDocument();
  });

  it("lets no shell key fire while it is open or while typing in it", () => {
    renderShell();
    fireEvent.click(within(screen.getByRole("banner")).getByRole("button", { name: "Zoeken" }));
    for (const key of ["l", "m", "c", "/"]) fireEvent.keyDown(field(), { key });
    for (const key of ["l", "m", "c"]) fireEvent.keyDown(document.body, { key });
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    expect(readWorkspacePreferences()).toMatchObject({ contrast: "standard", light: "off", motion: "system" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(field()).toHaveFocus();
  });
});
