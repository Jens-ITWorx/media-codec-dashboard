// @ts-expect-error Vitest executes this source-contract test in Node.
import { readFileSync } from "node:fs";
// @ts-expect-error Vitest executes this source-contract test in Node.
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ShelfZoom } from "../components/ShelfZoom";
import { resetSpineColorsForTests } from "../hooks/useSpineColors";
import type { LibraryWallPayload, WallFilm, WallSeries } from "../lib/types";
import { packWall, toWallEntries, type WallFilters, type WallShelf } from "../lib/wall";

declare const process: { cwd(): string };
const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

const GB = 1e9;

let nextId = 1;
function film(title: string, gb: number, codec: WallFilm["codec"] = "av1", extra: Partial<WallFilm> = {}): WallFilm {
  const id = nextId++;
  return { id, title, year: "2021", bytes: gb * GB, status: codec === "av1" ? "av1" : codec === "unknown" ? "unknown" : "non-av1", codec, posterUrl: null, resolution: "1080p", ...extra };
}

function payload(films: WallFilm[], series: WallSeries[] = []): LibraryWallPayload {
  return {
    generatedAt: "2026-12-17T10:00:00.000Z",
    totals: { bytes: 0, av1Bytes: 0, hevcBytes: 0, h264Bytes: 0, otherBytes: 0, unknownBytes: 0, films: { count: films.length, bytes: 0 }, series: { count: series.length, bytes: 0 } },
    films,
    series,
    unsized: { films: 0, episodes: 0 },
  };
}

/** Shelf 1: ten AV1 films of 100 GB. Shelf 2: 49 films, exactly 1 TB, six of them (119 GB) still to convert. Shelf 3: one film. */
function filmFixture() {
  nextId = 1;
  const first = Array.from({ length: 10 }, (_, i) => film(`Groot ${i + 1}`, 100));
  const todo = [film("Dune", 30, "h265", { posterUrl: "https://image.example/dune.jpg", resolution: "2160p" }), film("Heat", 25, "h264"), film("Alien", 20, "h265"), film("Brazil", 19, "h265"), film("Fargo", 15, "h264"), film("Tiny", 10, "h265")];
  const done = [film("Arrival", 41), ...Array.from({ length: 42 }, (_, i) => film(`Rustig ${i + 1}`, 20))];
  const third = [film("Moon", 5)];
  const entries = toWallEntries(payload([...first, ...todo, ...done, ...third])).films;
  return packWall(entries, "film");
}

const ONE_PIECE: WallSeries = { id: "series:v1:sonarr:default:1", title: "One Piece", episodes: 1100, bytes: 714 * GB, av1Bytes: 500 * GB, hevcBytes: 200 * GB, h264Bytes: 14 * GB, otherBytes: 0, unknownBytes: 0, posterUrl: null };
const TASKMASTER: WallSeries = { id: "series:v1:sonarr:default:2", title: "Taskmaster", episodes: 150, bytes: 200 * GB, av1Bytes: 200 * GB, hevcBytes: 0, h264Bytes: 0, otherBytes: 0, unknownBytes: 0, posterUrl: null };
const seriesFixture = () => packWall(toWallEntries(payload([], [ONE_PIECE, TASKMASTER])).series, "serie");

const NO_FILTERS: WallFilters = { q: "", status: "alle", codec: "alle", res: "alle", grootte: "alle" };

let railWidth = 0;
let railScroll = 0;

class FakeResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element) { this.callback([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver); }
  unobserve() {}
  disconnect() {}
}

class FakeImage {
  crossOrigin = "";
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_url: string) { setTimeout(() => this.onerror?.(), 0); }
}

const scrolled = vi.fn();

beforeEach(() => {
  railWidth = 0;
  railScroll = 0;
  window.localStorage.clear();
  resetSpineColorsForTests();
  delete document.documentElement.dataset.motion;
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.stubGlobal("Image", FakeImage);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("zoom-rail") ? railWidth : 0;
  });
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("zoom-rail") ? railScroll : 0;
  });
  scrolled.mockReset();
  Element.prototype.scrollIntoView = scrolled;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.motion;
});

type Props = Parameters<typeof ShelfZoom>[0];

function renderZoom(overrides: Partial<Props> = {}) {
  const props: Props = {
    shelves: filmFixture(), shelf: 2, titleKey: null, columns: { rows: 2, columns: 2 }, filters: NO_FILTERS, hasUnknown: false,
    onFilters: vi.fn(), onShelf: vi.fn(), onTitle: vi.fn(), onBack: vi.fn(), onOpenDossier: vi.fn(),
    ...overrides,
  };
  const view = render(<main><ShelfZoom {...props} /></main>);
  return { ...view, props, rerenderZoom: (next: Partial<Props>) => view.rerender(<main><ShelfZoom {...props} {...next} /></main>) };
}

const text = (element: Element | null | undefined) => element?.textContent?.replace(/\s+/g, " ").trim();
/** The two lines of facts, as they are shown. */
const facts = (container: HTMLElement) => [...container.querySelectorAll(".zoom-facts > span")].map(text);
const spines = (container: HTMLElement) => [...container.querySelectorAll<HTMLButtonElement>(".zoom-spine")];
const spine = (container: HTMLElement, key: string) => container.querySelector<HTMLButtonElement>(`.zoom-spine[data-key="${key}"]`)!;
const keyOf = (shelves: WallShelf[], title: string) => shelves.flatMap((shelf) => shelf.spines).find((part) => part.entry.title === title)!.entry.key;
const pick = (container: HTMLElement) => container.querySelector(".zoom-pick");

describe("ShelfZoom", () => {
  it("heading and facts", () => {
    const shelves = filmFixture();
    expect(shelves).toHaveLength(3);
    const { container, rerenderZoom } = renderZoom({ shelves });
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Plank 2\s*Films$/);
    expect(facts(container)).toEqual(["49 films · 1,00 TB", "6 nog om te zetten (119 GB)"]);
    rerenderZoom({ shelf: 1 });
    expect(facts(container)).toEqual(["10 films · 1,00 TB", "Alles al in AV1"]);
    rerenderZoom({ shelves: seriesFixture(), shelf: 1 });
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Plank 1\s*Series$/);
    expect(facts(container)).toEqual(["2 series · 0,91 TB", "1 nog om te zetten (214 GB)"]);
  });

  it("steps between shelves", () => {
    const { props, rerenderZoom } = renderZoom();
    fireEvent.click(screen.getByRole("button", { name: "Vorige plank" }));
    expect(props.onShelf).toHaveBeenLastCalledWith(1);
    fireEvent.click(screen.getByRole("button", { name: "Volgende plank" }));
    expect(props.onShelf).toHaveBeenLastCalledWith(3);
    rerenderZoom({ shelf: 1 });
    expect(screen.getByRole("button", { name: "Vorige plank" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Volgende plank" })).toBeEnabled();
    rerenderZoom({ shelf: 3 });
    expect(screen.getByRole("button", { name: "Volgende plank" })).toBeDisabled();
    const mini = screen.getByRole("group", { name: /in de wand/ });
    const marks = within(mini).getAllByRole("button");
    expect(marks).toHaveLength(3);
    expect(marks[2]).toHaveAttribute("aria-current", "true");
    fireEvent.click(within(mini).getByRole("button", { name: /^Plank 1\b/ }));
    expect(props.onShelf).toHaveBeenLastCalledWith(1);
  });

  it("spines are one tab stop with arrows", () => {
    const { container, props } = renderZoom();
    const all = spines(container);
    expect(all).toHaveLength(49);
    expect(all.filter((button) => button.tabIndex === 0)).toHaveLength(1);
    // The tab stop is on the chosen spine (the default: the first one still to convert).
    expect(all.find((button) => button.tabIndex === 0)).toBe(spine(container, keyOf(props.shelves, "Dune")));
    all[0]!.focus();
    fireEvent.keyDown(all[0]!, { key: "ArrowRight" });
    expect(spines(container)[1]).toHaveFocus();
    expect(spines(container).filter((button) => button.tabIndex === 0)).toEqual([spines(container)[1]]);
    fireEvent.keyDown(spines(container)[1]!, { key: "ArrowLeft" });
    expect(spines(container)[0]).toHaveFocus();
    fireEvent.keyDown(spines(container)[0]!, { key: "ArrowLeft" });
    expect(spines(container)[0]).toHaveFocus();
    fireEvent.keyDown(spines(container)[0]!, { key: "End" });
    expect(spines(container)[48]).toHaveFocus();
    fireEvent.keyDown(spines(container)[48]!, { key: "Enter" });
    expect(props.onTitle).toHaveBeenLastCalledWith(spines(container)[48]!.dataset.key);
    fireEvent.click(spines(container)[3]!);
    expect(props.onTitle).toHaveBeenLastCalledWith(spines(container)[3]!.dataset.key);
  });

  it("wide spines lie down, thin spines stay silent", () => {
    railWidth = 1420;
    const { container, rerenderZoom } = renderZoom();
    const tiny = spine(container, "film:16");
    expect(tiny).toHaveClass("zoom-spine--thin");
    expect(parseFloat(tiny.style.getPropertyValue("--zoom-w"))).toBeLessThan(21);
    // From 21 px a spine carries its title, never below the 13 px floor.
    const fargo = spine(container, "film:15");
    expect(parseFloat(fargo.style.getPropertyValue("--zoom-w"))).toBe(21);
    expect(fargo).not.toHaveClass("zoom-spine--thin");
    expect(fargo).toHaveTextContent("Fargo");
    for (const each of spines(container)) expect(parseFloat(each.style.getPropertyValue("--zoom-fs"))).toBeGreaterThanOrEqual(13);
    expect(tiny.textContent).toBe("");
    expect(tiny).toHaveAccessibleName("Tiny, 10 GB, nog in HEVC");
    const dune = spine(container, "film:11");
    expect(dune).not.toHaveClass("zoom-spine--thin");
    expect(dune).not.toHaveClass("zoom-spine--wide");
    expect(dune).toHaveTextContent("Dune");
    expect(dune).toHaveTextContent("2021");
    expect(dune).toHaveAccessibleName("Dune, 30 GB, nog in HEVC");

    rerenderZoom({ shelves: seriesFixture(), shelf: 1 });
    const onePiece = spine(container, `serie:${ONE_PIECE.id}`);
    expect(parseFloat(onePiece.style.getPropertyValue("--zoom-w"))).toBeGreaterThan(110);
    expect(onePiece).toHaveClass("zoom-spine--wide");
    expect(onePiece).toHaveTextContent("1.100 afl.");
    expect(onePiece).toHaveAccessibleName("One Piece, 714 GB, 70 % AV1");
  });

  it("the chosen title sits under the shelf", () => {
    const shelves = filmFixture();
    const { container, props, rerenderZoom } = renderZoom({ shelves, titleKey: keyOf(shelves, "Arrival") });
    const below = pick(container)!;
    // In the flow, after the cabinet, never over it.
    expect(container.querySelector(".zoom-cabinet")!.compareDocumentPosition(below) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(below as HTMLElement).getByRole("heading", { level: 3 })).toHaveTextContent("Arrival");
    expect(text(below.querySelector(".zoom-pick__kind"))).toBe("Film · 2021 · 1080p");
    expect(text(below.querySelector(".zoom-pick__size"))).toBe("41 GB");
    const status = below.querySelector(".zoom-pick__status")!;
    expect(text(status)).toBe("Al in AV1");
    expect(status.className).not.toMatch(/accent/);
    expect(status).toHaveClass("zoom-pick__status--done");
    expect(spine(container, keyOf(shelves, "Arrival"))).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(below as HTMLElement).getByRole("button", { name: "Dossier openen" }));
    expect(props.onOpenDossier).toHaveBeenCalledWith(expect.objectContaining({ key: keyOf(shelves, "Arrival"), title: "Arrival" }));

    rerenderZoom({ titleKey: keyOf(shelves, "Heat") });
    expect(text(pick(container)!.querySelector(".zoom-pick__status"))).toBe("Nog in H.264");
    const dune = keyOf(shelves, "Dune");
    rerenderZoom({ titleKey: dune });
    expect(pick(container)!.querySelector("img")?.getAttribute("src")).toBe(`/api/artwork?variant=card&url=${encodeURIComponent("https://image.example/dune.jpg")}`);

    const series = seriesFixture();
    rerenderZoom({ shelves: series, shelf: 1, titleKey: `serie:${ONE_PIECE.id}` });
    expect(text(pick(container)!.querySelector(".zoom-pick__kind"))).toBe("Serie · 1.100 afleveringen");
    expect(text(pick(container)!.querySelector(".zoom-pick__status"))).toBe("70 % al in AV1 · nog 214 GB");
    // Green means "running now" only: the zoom never uses the accent.
    expect(read("src/components/ShelfZoom.css")).not.toContain("--ds-accent");
    expect(read("src/components/ShelfZoom.css")).toMatch(/\.zoom-pick__status--done\s*\{[^}]*color:\s*var\(--ds-text-muted\)/);
  });

  it("default choice", () => {
    const shelves = filmFixture();
    const { container, rerenderZoom } = renderZoom({ shelves });
    // The first spine (Arrival) is AV1; the first one still to convert is Dune.
    expect(spines(container)[0]).toHaveAttribute("data-key", keyOf(shelves, "Arrival"));
    expect(spine(container, keyOf(shelves, "Dune"))).toHaveAttribute("aria-pressed", "true");
    expect(within(pick(container) as HTMLElement).getByRole("heading", { level: 3 })).toHaveTextContent("Dune");
    // A title that is no longer in the library falls back to the default.
    rerenderZoom({ titleKey: "film:999" });
    expect(spine(container, keyOf(shelves, "Dune"))).toHaveAttribute("aria-pressed", "true");
    rerenderZoom({ shelf: 1, titleKey: null });
    expect(spines(container)[0]).toHaveAttribute("aria-pressed", "true");
    expect(container.querySelectorAll('.zoom-spine[aria-pressed="true"]')).toHaveLength(1);
  });

  it("a refresh keeps the chosen title", () => {
    const shelves = filmFixture();
    const moon = keyOf(shelves, "Moon");
    const { container, props, rerenderZoom } = renderZoom({ shelves, shelf: 3, titleKey: moon });
    expect(props.onShelf).not.toHaveBeenCalled();
    // A poll: a new film came in and Moon now stands on shelf 2.
    const moved = filmFixture();
    const [, second, third] = moved;
    second!.spines.push(third!.spines[0]!);
    const refreshed = [moved[0]!, second!, { ...third!, spines: [{ entry: toWallEntries(payload([film("Nieuw", 4)])).films[0]!, bytes: 4 * GB, continued: false }] }];
    rerenderZoom({ shelves: refreshed, shelf: 3, titleKey: moon });
    expect(props.onShelf).toHaveBeenCalledTimes(1);
    expect(props.onShelf).toHaveBeenCalledWith(2);
    expect(props.onTitle).not.toHaveBeenCalled();
    expect(within(pick(container) as HTMLElement).getByRole("heading", { level: 3 })).toHaveTextContent("Moon");
    rerenderZoom({ shelves: refreshed, shelf: 2, titleKey: moon });
    expect(props.onShelf).toHaveBeenCalledTimes(1);
    expect(spine(container, moon)).toHaveAttribute("aria-pressed", "true");

    // Without a title in the address the default choice stays when the shelf gets a bigger todo in front.
    const plain = filmFixture();
    rerenderZoom({ shelves: plain, shelf: 2, titleKey: null });
    const dune = keyOf(plain, "Dune");
    expect(spine(container, dune)).toHaveAttribute("aria-pressed", "true");
    const grown = filmFixture();
    const bigger = toWallEntries(payload([film("Avatar", 60, "h264")])).films[0]!;
    grown[1]!.spines.unshift({ entry: bigger, bytes: bigger.bytes, continued: false });
    rerenderZoom({ shelves: grown, shelf: 2, titleKey: null });
    expect(spine(container, dune)).toHaveAttribute("aria-pressed", "true");
    expect(spine(container, bigger.key)).toHaveAttribute("aria-pressed", "false");
    expect(props.onTitle).not.toHaveBeenCalled();
  });

  it("another codec is work to do, named as such", () => {
    nextId = 1;
    const shelves = packWall(toWallEntries(payload([film("Oud", 12, "other"), film("Nieuw", 20)])).films, "film");
    const { container } = renderZoom({ shelves, shelf: 1, titleKey: keyOf(shelves, "Oud") });
    expect(facts(container)).toEqual(["2 films · 0,03 TB", "1 nog om te zetten (12 GB)"]);
    const oud = spine(container, keyOf(shelves, "Oud"));
    expect(oud).toHaveClass("zoom-spine--todo");
    expect(oud).toHaveClass("zoom-spine--h264");
    expect(oud).not.toHaveClass("zoom-spine--unknown");
    expect(oud).toHaveAccessibleName("Oud, 12 GB, nog in andere codec");
    expect(text(pick(container)!.querySelector(".zoom-pick__status"))).toBe("Nog in andere codec");
  });

  it("Escape lets go, then goes back", () => {
    const shelves = filmFixture();
    const { container, props } = renderZoom({ shelves, titleKey: keyOf(shelves, "Heat") });
    const heat = spine(container, keyOf(shelves, "Heat"));
    heat.focus();
    fireEvent.keyDown(heat, { key: "Escape" });
    expect(props.onTitle).toHaveBeenCalledWith(null);
    expect(props.onBack).not.toHaveBeenCalled();
    expect(container.querySelector('.zoom-spine[aria-pressed="true"]')).toBeNull();
    expect(pick(container)!.children).toHaveLength(0);
    fireEvent.keyDown(heat, { key: "Escape" });
    expect(props.onBack).toHaveBeenCalledTimes(1);
    expect(props.onTitle).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "← Hele wand" }));
    expect(props.onBack).toHaveBeenCalledTimes(2);
  });

  it("Escape in a search field with text stays in the field", () => {
    const shelves = filmFixture();
    const { props } = renderZoom({ shelves, titleKey: keyOf(shelves, "Heat"), filters: { ...NO_FILTERS, q: "dune" } });
    const search = screen.getByRole("searchbox", { name: "Zoek een film" });
    fireEvent.keyDown(search, { key: "Escape" });
    expect(props.onTitle).not.toHaveBeenCalled();
    expect(props.onBack).not.toHaveBeenCalled();
  });

  it("a shelf that vanished says so", () => {
    const { container, props } = renderZoom({ shelf: 9 });
    expect(screen.getByText("Deze plank staat niet meer op de wand.")).toBeInTheDocument();
    expect(spines(container)).toHaveLength(0);
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "← Hele wand" }));
    expect(props.onBack).toHaveBeenCalledTimes(1);
    expect(props.onShelf).not.toHaveBeenCalled();
  });

  it("measures the rail when it appears after a vanished shelf", () => {
    railWidth = 1420;
    const shelves = filmFixture();
    const { container, rerenderZoom } = renderZoom({ shelves, shelf: 9 });
    expect(container.querySelector(".zoom-rail")).toBeNull();
    rerenderZoom({ shelf: 1 });
    // Shelf 1: ten films of 100 GB over 1,4 px per GB, as wide as on a fresh zoom.
    expect(spines(container)[0]!.style.getPropertyValue("--zoom-w")).toBe("140px");
  });

  it("offers Onbekend when the kind has such a title, as the wall does", () => {
    const { rerenderZoom } = renderZoom();
    expect(within(screen.getByRole("group", { name: "Status" })).queryByRole("button", { name: "Onbekend" })).toBeNull();
    rerenderZoom({ hasUnknown: true });
    expect(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Onbekend" })).toBeInTheDocument();
  });

  it("filters still apply", () => {
    const shelves = filmFixture();
    const { container, props } = renderZoom({ shelves, filters: { ...NO_FILTERS, status: "niet" } });
    const arrival = spine(container, keyOf(shelves, "Arrival"));
    expect(arrival).toHaveClass("zoom-spine--dim");
    expect(arrival).toHaveAccessibleName("Arrival, 41 GB, al in AV1");
    expect(arrival).toHaveTextContent("Arrival");
    expect(spine(container, keyOf(shelves, "Dune"))).not.toHaveClass("zoom-spine--dim");
    expect(container.querySelectorAll(".zoom-spine--dim")).toHaveLength(43);
    // The filter bar sits above the shelf and reports new filters.
    const status = screen.getByRole("group", { name: "Status" });
    expect(status.compareDocumentPosition(container.querySelector(".zoom-cabinet")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(within(status).getByRole("button", { name: "Al in AV1" }));
    expect(props.onFilters).toHaveBeenCalledWith({ ...NO_FILTERS, status: "av1" });
  });

  it("the shelf scrolls in its own frame", () => {
    railWidth = 1420;
    railScroll = 2840;
    const { container } = renderZoom();
    expect(text(container.querySelector(".zoom-foot__view"))).toBe("50 % van de plank in beeld");
    railScroll = 1420;
    fireEvent.scroll(container.querySelector(".zoom-rail")!);
    expect(text(container.querySelector(".zoom-foot__view"))).toBe("hele plank in beeld");
    const css = read("src/components/ShelfZoom.css");
    expect(css).toMatch(/\.zoom-rail\s*\{[^}]*overflow-x:\s*auto/);
    // A grid track of minmax(0, 1fr): the cabinet never grows to the width of the shelf, so the rail scrolls.
    expect(css).toMatch(/\.zoom\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(css).toMatch(/\.zoom\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.zoom-niche\s*\{[^}]*height:\s*clamp\(240px,\s*40vh,\s*340px\)/);
  });

  it("phone: the buttons of the zoom are full tap targets", () => {
    const css = read("src/components/ShelfZoom.css");
    const phone = css.split("@media (max-width: 780px)").slice(1).join("\n");
    const ruleFor = (selector: string) => [...phone.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((match) => match[1]!.split(",").map((part: string) => part.trim()).includes(selector))?.[2];
    expect(ruleFor(".zoom-back")).toMatch(/min-height:\s*var\(--ds-tap-target\)/);
    expect(ruleFor(".zoom-step .ds-button")).toMatch(/min-height:\s*var\(--ds-tap-target\)/);
    expect(ruleFor(".zoom-step .ds-button")).toMatch(/(?:^|;)\s*(?:min-)?width:\s*var\(--ds-tap-target\)/);
  });

  it("the shelves of the mini wall are at least 12 px to hit, and still look 5 px thin", () => {
    const css = read("src/components/ShelfZoom.css");
    const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((match) => match[1]!.trim() === ".zoom-mini__shelf")?.[2] ?? "";
    const px = (name: string) => rule.match(new RegExp(`(?:^|;)${name}:([^;]+)`))?.[1]!.trim().split(/\s+/).map((value: string) => Number.parseFloat(value)) ?? [];
    const [height] = px("height");
    const [padTop, , padBottom = padTop] = px("padding");
    const [marginTop, , marginBottom = marginTop] = px("margin");
    // Buttons are border-box: the hit area is the height, the bar is what is left inside the padding.
    expect(height).toBeGreaterThanOrEqual(12);
    expect(height! - padTop! - padBottom!).toBe(5);
    expect(rule).toMatch(/background-clip:\s*content-box/);
    // Negative margins keep the grid rows (and so the look) as they were.
    expect(height! + marginTop! + marginBottom!).toBe(5);
    expect(css).toMatch(/\.zoom-mini__shelf::after\s*\{[^}]*inset:\s*3px auto 4px 0/);
  });

  it("reduced motion", () => {
    document.documentElement.dataset.motion = "full";
    const shelves = filmFixture();
    const { container, unmount } = renderZoom({ shelves });
    expect(container.querySelector(".zoom")).toHaveClass("zoom--moving");
    fireEvent.click(spine(container, keyOf(shelves, "Heat")));
    expect(scrolled).toHaveBeenLastCalledWith({ inline: "nearest", block: "nearest", behavior: "smooth" });
    unmount();

    document.documentElement.dataset.motion = "reduced";
    const again = renderZoom({ shelves });
    expect(again.container.querySelector(".zoom")).not.toHaveClass("zoom--moving");
    fireEvent.click(spine(again.container, keyOf(shelves, "Heat")));
    expect(scrolled).toHaveBeenLastCalledWith({ inline: "nearest", block: "nearest", behavior: "instant" });
    // Every moving rule waits for the motion class.
    const css = read("src/components/ShelfZoom.css");
    for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (/(?<![\w-])(?:transition|animation)\s*:\s*(?!none)|scroll-behavior:\s*smooth/.test(rule[2]!)) expect(rule[1]!.trim()).toMatch(/^\.zoom--moving /);
    }
  });

  it("has no axe violations", async () => {
    const check = async () => (await axe.run(document.body)).violations.map((violation) => violation.id);
    const shelves = filmFixture();
    const { rerenderZoom } = renderZoom({ shelves, filters: { ...NO_FILTERS, status: "niet" } });
    expect(await check()).toEqual([]);
    rerenderZoom({ shelves: seriesFixture(), shelf: 1, titleKey: `serie:${ONE_PIECE.id}`, filters: NO_FILTERS });
    expect(await check()).toEqual([]);
  });
});
