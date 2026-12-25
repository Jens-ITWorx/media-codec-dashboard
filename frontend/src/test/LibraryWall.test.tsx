// @ts-expect-error Vitest executes this source-contract test in Node.
import { readFileSync } from "node:fs";
// @ts-expect-error Vitest executes this source-contract test in Node.
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LibraryWall } from "../components/LibraryWall";
import { resetSpineColorsForTests } from "../hooks/useSpineColors";
import { toArtworkProxyUrl } from "../lib/artwork";
import type { LibraryWallPayload } from "../lib/types";
import { matchesWall, packWall, toWallEntries, type WallFilters } from "../lib/wall";

// Counted, to prove that a tooltip does not draw the wall again.
vi.mock("../lib/wall", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/wall")>();
  return { ...actual, matchesWall: vi.fn(actual.matchesWall) };
});

declare const process: { cwd(): string };
const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

const TB = 1e12;
const GB = 1e9;

const PAYLOAD: LibraryWallPayload = {
  generatedAt: "2026-12-17T10:00:00.000Z",
  totals: {
    bytes: 47.4 * TB, av1Bytes: 0, hevcBytes: 0, h264Bytes: 0, otherBytes: 0, unknownBytes: 0,
    films: { count: 3, bytes: 50 * GB }, series: { count: 2, bytes: 2.7 * TB },
  },
  films: [
    { id: 1, title: "Dune", year: "2021", bytes: 30 * GB, status: "non-av1", codec: "h265", posterUrl: "/api/artwork?url=dune", resolution: "2160p" },
    { id: 2, title: "Heat", year: "1995", bytes: 15 * GB, status: "av1", codec: "av1", posterUrl: null, resolution: "1080p" },
    { id: 3, title: "Moon", year: "2009", bytes: 5 * GB, status: "av1", codec: "av1", posterUrl: null, resolution: "1080p" },
  ],
  series: [
    { id: "series:v1:sonarr:default:1", title: "One Piece", episodes: 1100, bytes: 2.3 * TB, av1Bytes: 1.1 * TB, hevcBytes: 1.0 * TB, h264Bytes: 0.2 * TB, otherBytes: 0, unknownBytes: 0, posterUrl: null },
    { id: "series:v1:sonarr:default:2", title: "Taskmaster", episodes: 150, bytes: 0.4 * TB, av1Bytes: 0.4 * TB, hevcBytes: 0, h264Bytes: 0, otherBytes: 0, unknownBytes: 0, posterUrl: null },
  ],
  unsized: { films: 0, episodes: 0 },
};

const NO_FILTERS: WallFilters = { q: "", status: "alle", codec: "alle", res: "alle", grootte: "alle" };

let width = 1440;

class FakeResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element) { this.callback([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver); }
  unobserve() {}
  disconnect() {}
}

const requested: string[] = [];

class FakeImage {
  crossOrigin = "";
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(url: string) { requested.push(url); setTimeout(() => this.onerror?.(), 0); }
}

beforeEach(() => {
  width = 1440;
  requested.length = 0;
  window.localStorage.clear();
  resetSpineColorsForTests();
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.stubGlobal("Image", FakeImage);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("library-wall") ? width : 0;
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Props = Parameters<typeof LibraryWall>[0];

function renderWall(overrides: Partial<Props> = {}) {
  const props: Props = {
    data: PAYLOAD, error: null, isLoading: false, kind: "film", filters: NO_FILTERS,
    onKind: vi.fn(), onFilters: vi.fn(), onRetry: vi.fn(), onZoom: vi.fn(), onOpenList: vi.fn(),
    ...overrides,
  };
  const view = render(<main><LibraryWall {...props} /></main>);
  return { ...view, props, rerenderWall: (next: Partial<Props>) => view.rerender(<main><LibraryWall {...props} {...next} /></main>) };
}

const shelves = () => screen.getAllByRole("button", { name: /^Plank \d+/ });
const sentence = (container: HTMLElement) => container.querySelector(".library-wall__sentence")?.textContent?.replace(/\s+/g, " ").trim();

describe("LibraryWall", () => {
  it("says the size in one sentence", () => {
    const { container } = renderWall();
    const tabs = within(screen.getByRole("tablist", { name: "Soort" })).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent?.replace(/\s+/g, " ").trim())).toEqual(["Films 50 GB", "Series 2,7 TB"]);
    expect(sentence(container)).toBe("3 films op 1 plank. 40 % staat al in AV1; nog 30 GB wacht.");
    expect(screen.getByText("van 47,4 TB in de hele bibliotheek")).toBeInTheDocument();
  });

  it("one button per shelf, with its facts", () => {
    renderWall();
    const entries = toWallEntries(PAYLOAD);
    expect(shelves()).toHaveLength(packWall(entries.films, "film").length);
    expect(shelves()[0]).toHaveAccessibleName("Plank 1, films, 3 titels, 0,05 TB, 1 nog om te zetten");
  });

  it("spines are decoration", () => {
    const { container } = renderWall();
    const spines = [...container.querySelectorAll<HTMLElement>(".wall-spine")];
    expect(spines).toHaveLength(3);
    for (const spine of spines) {
      expect(spine).toHaveAttribute("aria-hidden", "true");
      expect(spine.tabIndex).toBe(-1);
      expect(spine.tagName).not.toBe("BUTTON");
    }
  });

  it("roving focus", () => {
    renderWall({ kind: "serie" });
    const all = shelves();
    expect(all).toHaveLength(3);
    expect(all.filter((shelf) => shelf.tabIndex === 0)).toHaveLength(1);
    all[0]!.focus();
    fireEvent.keyDown(all[0]!, { key: "ArrowDown" });
    expect(shelves()[1]).toHaveFocus();
    expect(shelves().filter((shelf) => shelf.tabIndex === 0)).toEqual([shelves()[1]]);
    fireEvent.keyDown(shelves()[1]!, { key: "ArrowUp" });
    expect(shelves()[0]).toHaveFocus();
    fireEvent.keyDown(shelves()[0]!, { key: "End" });
    expect(shelves()[2]).toHaveFocus();
    fireEvent.keyDown(shelves()[2]!, { key: "Home" });
    expect(shelves()[0]).toHaveFocus();
  });

  it("roving focus across bays: left and right move a whole column, and nothing past the ends", () => {
    const height = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 300 });
    try {
      const big = { ...PAYLOAD, series: [{ ...PAYLOAD.series[0]!, bytes: 20.5 * TB, av1Bytes: 20.5 * TB, hevcBytes: 0, h264Bytes: 0 }] };
      const { container } = renderWall({ data: big, kind: "serie" });
      // 21 shelves in 300 px: three bays of seven.
      expect(container.querySelectorAll(".wall-bay")).toHaveLength(3);
      const all = shelves();
      expect(all).toHaveLength(21);
      all[0]!.focus();
      fireEvent.keyDown(all[0]!, { key: "ArrowRight" });
      expect(shelves()[7]).toHaveFocus();
      fireEvent.keyDown(shelves()[7]!, { key: "ArrowLeft" });
      expect(shelves()[0]).toHaveFocus();
      fireEvent.keyDown(shelves()[0]!, { key: "ArrowLeft" });
      fireEvent.keyDown(shelves()[0]!, { key: "ArrowUp" });
      expect(shelves()[0]).toHaveFocus();
      fireEvent.keyDown(shelves()[0]!, { key: "End" });
      expect(shelves()[20]).toHaveFocus();
      fireEvent.keyDown(shelves()[20]!, { key: "ArrowRight" });
      fireEvent.keyDown(shelves()[20]!, { key: "ArrowDown" });
      expect(shelves()[20]).toHaveFocus();
      expect(shelves().filter((shelf) => shelf.tabIndex === 0)).toEqual([shelves()[20]]);
    } finally {
      Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
    }
  });

  it("the tooltip follows the mouse without drawing the wall again", () => {
    const { container } = renderWall({ filters: { ...NO_FILTERS, status: "niet" } });
    const dune = container.querySelector<HTMLElement>('.wall-spine[data-key="film:1"]')!;
    const counted = vi.mocked(matchesWall);
    counted.mockClear();
    fireEvent.mouseMove(dune, { clientX: 120, clientY: 80 });
    const tip = container.querySelector<HTMLElement>(".wall-tip");
    expect(tip).toHaveTextContent("Dune · 30 GB · HEVC · 2160p");
    expect(tip).toHaveAttribute("aria-hidden", "true");
    expect(tip!.style.left).toBe("120px");
    fireEvent.mouseMove(dune, { clientX: 140, clientY: 80 });
    expect(tip!.style.left).toBe("140px");
    expect(counted).not.toHaveBeenCalled();
    expect(container.querySelector('.wall-spine[data-key="film:1"]')).toBe(dune);
    fireEvent.mouseLeave(dune);
    expect(container.querySelector(".wall-tip")).toBeNull();
    expect(counted).not.toHaveBeenCalled();
  });

  it("the tooltip goes when the kind or the filters change", () => {
    const { container, rerenderWall } = renderWall();
    const point = () => fireEvent.mouseMove(container.querySelector<HTMLElement>('.wall-spine[data-key="film:1"]')!, { clientX: 120, clientY: 80 });
    point();
    expect(container.querySelector(".wall-tip")).not.toBeNull();
    rerenderWall({ filters: { ...NO_FILTERS, status: "niet" } });
    expect(container.querySelector(".wall-tip")).toBeNull();
    point();
    expect(container.querySelector(".wall-tip")).not.toBeNull();
    rerenderWall({ kind: "serie" });
    expect(container.querySelector(".wall-tip")).toBeNull();
  });

  it("samples poster colours through the thumb proxy, as the zoom does", () => {
    renderWall();
    expect(requested).toEqual([toArtworkProxyUrl("/api/artwork?url=dune", "thumb")]);
  });

  it("clicking a spine zooms with that title", () => {
    const { container, props } = renderWall();
    fireEvent.click(container.querySelector('.wall-spine[data-key="film:1"]')!);
    expect(props.onZoom).toHaveBeenCalledWith(1, "film:1");
    expect(props.onZoom).toHaveBeenCalledTimes(1);
    fireEvent.click(shelves()[0]!);
    expect(props.onZoom).toHaveBeenLastCalledWith(1, null);
  });

  it("switches between Films and Series", () => {
    const { container, props, rerenderWall } = renderWall();
    const tabs = within(screen.getByRole("tablist", { name: "Soort" })).getAllByRole("tab");
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(tabs[0]!, { key: "ArrowRight" });
    expect(props.onKind).toHaveBeenCalledWith("serie");
    expect(tabs[1]).toHaveFocus();
    fireEvent.click(tabs[0]!);
    expect(props.onKind).toHaveBeenLastCalledWith("film");
    expect(screen.getByRole("combobox", { name: "Resolutie" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Grootte" })).toBeInTheDocument();

    rerenderWall({ kind: "serie" });
    expect(screen.getByRole("tab", { name: /Series/ })).toHaveAttribute("aria-selected", "true");
    expect(sentence(container)).toBe("2 series op 3 planken. 56 % staat al in AV1; nog 1,2 TB wacht, waarvan 200 GB in H.264.");
    expect(shelves()[0]).toHaveAccessibleName("Plank 1, series, 1 titel, 1,0 TB, 1 nog om te zetten");
    expect(shelves()[2]).toHaveAccessibleName("Plank 3, series, 2 titels, 0,7 TB, 1 nog om te zetten");
    expect(screen.queryByRole("combobox", { name: "Resolutie" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Grootte" })).toBeNull();
    const status = screen.getByRole("group", { name: "Status" });
    expect(within(status).getAllByRole("button").map((button) => button.textContent)).toEqual(["Alles", "Nog om te zetten", "Deels omgezet", "Helemaal AV1"]);
  });

  it("filters dim, never remove", () => {
    const { container, rerenderWall } = renderWall({ filters: { ...NO_FILTERS, status: "niet" } });
    const spines = [...container.querySelectorAll(".wall-spine")];
    expect(spines).toHaveLength(3);
    expect(container.querySelector('.wall-spine[data-key="film:2"]')).toHaveClass("wall-spine--dim");
    expect(container.querySelector('.wall-spine[data-key="film:3"]')).toHaveClass("wall-spine--dim");
    expect(container.querySelector('.wall-spine[data-key="film:1"]')).not.toHaveClass("wall-spine--dim");
    expect(shelves()[0]!.querySelector(".wall-shelf__nr")?.textContent).toBe("1 · 1");
    expect(shelves()[0]).toHaveAccessibleName("Plank 1, films, 3 titels, 0,05 TB, 1 nog om te zetten, 1 past");
    expect(sentence(container)).toBe("1 van 3 films past, samen 30 GB, alles nog om te zetten. De rest staat gedimd op zijn plek.");

    rerenderWall({ filters: { ...NO_FILTERS, q: "e" } });
    expect(container.querySelectorAll(".wall-spine")).toHaveLength(3);
    expect(shelves()[0]!.querySelector(".wall-shelf__nr")?.textContent).toBe("1 · 2");
    expect(shelves()[0]).toHaveAccessibleName("Plank 1, films, 3 titels, 0,05 TB, 1 nog om te zetten, 2 passen");
    expect(sentence(container)).toBe("2 van 3 films passen, samen 45 GB, waarvan 30 GB nog om te zetten. De rest staat gedimd op zijn plek.");

    rerenderWall({ filters: NO_FILTERS });
    expect(container.querySelector(".wall-spine--dim")).toBeNull();
    expect(shelves()[0]!.querySelector(".wall-shelf__nr")?.textContent).toBe("1");
  });

  it("filter bar", () => {
    const { props, rerenderWall } = renderWall();
    const onFilters = props.onFilters as ReturnType<typeof vi.fn>;
    fireEvent.change(screen.getByRole("searchbox", { name: "Zoek een film" }), { target: { value: "dun" } });
    expect(onFilters).toHaveBeenLastCalledWith({ ...NO_FILTERS, q: "dun" });
    fireEvent.click(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Nog om te zetten" }));
    expect(onFilters).toHaveBeenLastCalledWith({ ...NO_FILTERS, status: "niet" });
    fireEvent.click(within(screen.getByRole("group", { name: "Codec" })).getByRole("button", { name: "H.264" }));
    expect(onFilters).toHaveBeenLastCalledWith({ ...NO_FILTERS, codec: "h264" });
    fireEvent.change(screen.getByRole("combobox", { name: "Resolutie" }), { target: { value: "4k" } });
    expect(onFilters).toHaveBeenLastCalledWith({ ...NO_FILTERS, res: "4k" });
    fireEvent.change(screen.getByRole("combobox", { name: "Grootte" }), { target: { value: "groot" } });
    expect(onFilters).toHaveBeenLastCalledWith({ ...NO_FILTERS, grootte: "groot" });
    expect(screen.queryByRole("button", { name: "Filters wissen" })).toBeNull();
    expect(within(screen.getByRole("group", { name: "Status" })).queryByRole("button", { name: "Onbekend" })).toBeNull();

    rerenderWall({ filters: { ...NO_FILTERS, q: "dun", codec: "hevc" } });
    expect(within(screen.getByRole("group", { name: "Codec" })).getByRole("button", { name: "HEVC" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Filters wissen" }));
    expect(onFilters).toHaveBeenLastCalledWith(NO_FILTERS);

    const unknown = { ...PAYLOAD, films: [...PAYLOAD.films, { id: 4, title: "Brazil", year: "1985", bytes: 8 * GB, status: "unknown" as const, codec: "unknown" as const, posterUrl: null, resolution: null }] };
    rerenderWall({ data: unknown, filters: NO_FILTERS });
    expect(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Onbekend" })).toBeInTheDocument();
    rerenderWall({ data: unknown, kind: "serie" });
    expect(within(screen.getByRole("group", { name: "Status" })).queryByRole("button", { name: "Onbekend" })).toBeNull();
  });

  it("unsized titles are reported", () => {
    const { props } = renderWall({ data: { ...PAYLOAD, unsized: { films: 2, episodes: 40 } } });
    expect(screen.getByText("2 films en 40 afleveringen zonder bekende grootte staan niet op de wand.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Naar de lijst" }));
    expect(props.onOpenList).toHaveBeenCalledWith("films");
    fireEvent.click(screen.getByRole("button", { name: "Alle films als lijst" }));
    expect(props.onOpenList).toHaveBeenCalledTimes(2);
  });

  it("a dimmed spine stays dimmed when pointed at", () => {
    const css = read("src/components/LibraryWall.css");
    const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((match) => match[1]!.split(",").map((part: string) => part.trim()).includes(".wall-spine--dim:hover"));
    expect(rule?.[2]).toMatch(/filter:\s*brightness\(\.3\) saturate\(\.15\)/);
  });

  it("unknown codec has an outline, no cap", () => {
    const data = { ...PAYLOAD, films: [...PAYLOAD.films, { id: 4, title: "Brazil", year: "1985", bytes: 8 * GB, status: "unknown" as const, codec: "unknown" as const, posterUrl: null, resolution: null }] };
    const { container } = renderWall({ data });
    const brazil = container.querySelector('.wall-spine[data-key="film:4"]');
    expect(brazil).toHaveClass("wall-spine--unknown");
    expect(brazil).not.toHaveClass("wall-spine--todo");
    expect(container.querySelector('.wall-spine[data-key="film:1"]')).toHaveClass("wall-spine--todo");
    expect(container.querySelector('.wall-spine[data-key="film:2"]')).not.toHaveClass("wall-spine--todo");
    // Not counted as AV1: 20 of 58 GB.
    expect(sentence(container)).toBe("4 films op 1 plank. 34 % staat al in AV1; nog 30 GB wacht.");
  });

  it("another codec (MPEG-2, VC-1…) is work to do: poster colour, H.264 cap, counted as todo", () => {
    const data = { ...PAYLOAD, films: [...PAYLOAD.films, { id: 4, title: "Brazil", year: "1985", bytes: 8 * GB, status: "non-av1" as const, codec: "other" as const, posterUrl: null, resolution: "576i" }] };
    const { container } = renderWall({ data });
    const brazil = container.querySelector<HTMLElement>('.wall-spine[data-key="film:4"]')!;
    expect(brazil).not.toHaveClass("wall-spine--unknown");
    expect(brazil).toHaveClass("wall-spine--todo");
    expect(brazil).toHaveClass("wall-spine--h264");
    expect(sentence(container)).toBe("4 films op 1 plank. 34 % staat al in AV1; nog 38 GB wacht, waarvan 8 GB in H.264 of ouder.");
    expect(shelves()[0]).toHaveAccessibleName("Plank 1, films, 4 titels, 0,06 TB, 2 nog om te zetten");
    expect(container.querySelector(".wall-legend")).toHaveTextContent("Nog in H.264 of ouder");
    expect(container.querySelector(".wall-legend")).not.toHaveTextContent("Open omtrek");
    fireEvent.mouseMove(brazil, { clientX: 10, clientY: 10 });
    expect(container.querySelector(".wall-tip")).toHaveTextContent("Brazil · 8 GB · andere codec · 576i");
    // Not an unknown: the Onbekend filter is not offered for it.
    expect(within(screen.getByRole("group", { name: "Status" })).queryByRole("button", { name: "Onbekend" })).toBeNull();
  });

  it("loading shows a ghost wall", () => {
    const { container } = renderWall({ data: null, isLoading: true });
    const tabs = within(screen.getByRole("tablist", { name: "Soort" })).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent?.replace(/\s+/g, " ").trim())).toEqual(["Films —", "Series —"]);
    expect(sentence(container)).toBe("—");
    expect(container.querySelectorAll(".wall-niche").length).toBeGreaterThan(0);
    expect(container.querySelector(".wall-spine")).toBeNull();
    expect(screen.queryAllByRole("button", { name: /^Plank \d+/ })).toHaveLength(0);
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(container.querySelector('[class*="spinner"]')).toBeNull();
  });

  it("error keeps the last wall", () => {
    const { props } = renderWall({ error: "Netwerk weg" });
    expect(shelves()).toHaveLength(1);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("De wand kon niet worden opgemeten");
    expect(alert).toHaveTextContent("Netwerk weg");
    fireEvent.click(within(alert).getByRole("button", { name: "Opnieuw" }));
    expect(props.onRetry).toHaveBeenCalled();
  });

  it("empty: the library's own empty state, no cabinet", () => {
    const { container } = renderWall({ data: { ...PAYLOAD, films: [], series: [], unsized: { films: 0, episodes: 0 } } });
    expect(screen.getByText("De bibliotheek is nog niet gesynchroniseerd")).toBeInTheDocument();
    expect(container.querySelector(".ds-empty")).not.toBeNull();
    expect(container.querySelector(".wall-cabinet")).toBeNull();
    expect(screen.queryAllByRole("button", { name: /^Plank \d+/ })).toHaveLength(0);
  });

  it("partial: a missing kind says so in words, the other kind works", () => {
    const data = { ...PAYLOAD, series: [] };
    const { container, rerenderWall } = renderWall({ data, kind: "serie" });
    const tabs = within(screen.getByRole("tablist", { name: "Soort" })).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent?.replace(/\s+/g, " ").trim())).toEqual(["Films 50 GB", "Series niet beschikbaar"]);
    expect(screen.getByText("Series niet beschikbaar", { selector: "p" })).toBeInTheDocument();
    expect(container.querySelector(".wall-cabinet")).toBeNull();
    rerenderWall({ data, kind: "film" });
    expect(container.querySelector(".wall-cabinet")).not.toBeNull();
    expect(shelves()).toHaveLength(1);
    // Titles without a size are not "missing": that kind is reported by the unsized line instead.
    rerenderWall({ data: { ...data, unsized: { films: 0, episodes: 12 } }, kind: "serie" });
    expect(screen.queryByText("Series niet beschikbaar", { selector: "p" })).toBeNull();
  });

  it("phone: one bay, filters folded", () => {
    width = 375;
    const { container, props } = renderWall({ kind: "serie", filters: { ...NO_FILTERS, status: "niet", codec: "hevc" } });
    expect(container.querySelectorAll(".wall-bay")).toHaveLength(1);
    expect(within(container.querySelector<HTMLElement>(".wall-bay")!).getAllByRole("button", { name: /^Plank \d+/ })).toHaveLength(3);
    expect(screen.queryByRole("group", { name: "Status" })).toBeNull();
    const toggle = screen.getByRole("button", { name: "Filters (2)" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("group", { name: "Status" })).toBeInTheDocument();
    expect(props.onFilters).not.toHaveBeenCalled();
    for (const shelf of shelves()) expect(shelf).toHaveClass("wall-shelf");
    const css = read("src/components/LibraryWall.css");
    const phone = css.split("@media (max-width: 780px)").slice(1).join("\n");
    expect(phone).toMatch(/\.wall-shelf\s*\{[^}]*min-height:\s*var\(--ds-tap-target\)/);
    // Every control of the filter bar is a full tap target on a phone.
    for (const selector of [".wall-filters__toggle", ".wall-filters__option", ".wall-filters__select", ".wall-filters__search input", ".wall-link", ".wall-filters__clear"]) {
      const rule = [...phone.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((match) => match[1]!.split(",").map((part: string) => part.trim()).includes(selector));
      expect(rule?.[2], selector).toMatch(/min-height:\s*var\(--ds-tap-target\)/);
    }
    // The Status segment of Series is wider than a phone: its options wrap instead of pushing the page sideways.
    expect(phone).toMatch(/\.wall-filters__group\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(read("src/design/tokens.css")).toMatch(/--ds-tap-target:\s*44px;/);
  });

  it("has no axe violations", async () => {
    const check = async () => (await axe.run(document.body)).violations.map((violation) => violation.id);
    const { rerenderWall } = renderWall({ data: { ...PAYLOAD, unsized: { films: 2, episodes: 0 } }, filters: { ...NO_FILTERS, status: "niet" } });
    expect(await check()).toEqual([]);
    rerenderWall({ data: null, isLoading: true });
    expect(await check()).toEqual([]);
    rerenderWall({ data: PAYLOAD, error: "Netwerk weg" });
    expect(await check()).toEqual([]);
  });
});
