// @ts-expect-error Vitest executes this source-contract test in Node.
import { readFileSync } from "node:fs";
// @ts-expect-error Vitest executes this source-contract test in Node.
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Shelf, shelfItemLabel, type ShelfItem } from "../components/ui";
import { resetSpineColorsForTests } from "../hooks/useSpineColors";
import { neutralSpine, quietSpine } from "../lib/spineColor";

declare const process: { cwd(): string };
const shelfCss = readFileSync(resolve(process.cwd(), "src/components/ui/shelf.css"), "utf8");

const FRAME_WIDTH = 1000;
let coarse = false;
let observers: { callback: IntersectionObserverCallback; targets: Element[] }[] = [];
let imageLoads: string[] = [];

class FakeResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element) { this.callback([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver); }
  unobserve() {}
  disconnect() {}
}

class FakeIntersectionObserver {
  private readonly entry: { callback: IntersectionObserverCallback; targets: Element[] };
  constructor(callback: IntersectionObserverCallback) {
    this.entry = { callback, targets: [] };
    observers.push(this.entry);
  }
  observe(target: Element) { this.entry.targets.push(target); }
  unobserve() {}
  disconnect() { this.entry.targets = []; }
}

class FakeImage {
  crossOrigin = "";
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(url: string) {
    imageLoads.push(url);
    setTimeout(() => this.onerror?.(), 0);
  }
}

function bringIntoView() {
  act(() => {
    for (const observer of observers) {
      observer.callback(observer.targets.map((target) => ({ isIntersecting: true, target }) as IntersectionObserverEntry), {} as IntersectionObserver);
    }
  });
}

beforeEach(() => {
  coarse = false;
  observers = [];
  imageLoads = [];
  window.localStorage.clear();
  resetSpineColorsForTests();
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  vi.stubGlobal("Image", FakeImage);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(pointer: coarse)" ? coarse : false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("ds-shelf__frame") ? FRAME_WIDTH : 0;
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.motion;
});

const ITEMS: ShelfItem[] = [
  { key: "dune", title: "Dune", bytes: 94e9, outputBytes: 41e9, posterUrl: "/api/artwork/dune?variant=thumb" },
  { key: "heat", title: "Heat", bytes: 60e9, outputBytes: 30e9 },
  { key: "moon", title: "Moon", bytes: 20e9 },
];

function Controlled({ items = ITEMS, initial = null, onSelect }: { items?: ShelfItem[]; initial?: string | null; onSelect?: (key: string | null) => void }) {
  const [selected, setSelected] = useState<string | null>(initial);
  return <Shelf items={items} label="Hoofdplank" onSelect={(key) => { onSelect?.(key); setSelected(key); }} selectedKey={selected} shrink />;
}

const spine = (name: RegExp | string) => screen.getByRole("button", { name });

describe("shelfItemLabel", () => {
  it("names the title, the real size and what is left", () => {
    expect(shelfItemLabel({ key: "a", title: "Dune", bytes: 94e9, outputBytes: 41e9 })).toBe("Dune, 94 GB, nu 41 GB");
    expect(shelfItemLabel({ key: "a", title: "Dune", bytes: null })).toBe("Dune, grootte onbekend");
    expect(shelfItemLabel({ key: "a", title: "Dune", bytes: 94e9, share: 0.5, estimated: true })).toBe("Dune, 94 GB, geschat 47 GB");
  });

  it("never calls a size of zero known, and adds the detail", () => {
    expect(shelfItemLabel({ key: "a", title: "Dune", bytes: 0 })).toBe("Dune, grootte onbekend");
    expect(shelfItemLabel({ key: "a", title: "Dune", bytes: 94e9, outputBytes: 0 })).toBe("Dune, 94 GB");
    expect(shelfItemLabel({ key: "a", title: "S01E02", bytes: 1.2e9, detail: "al AV1" })).toBe("S01E02, 1,2 GB, al AV1");
  });
});

describe("Shelf", () => {
  it("is a named group of spines with one tab stop", () => {
    render(<Controlled />);
    const group = screen.getByRole("group", { name: "Hoofdplank" });
    expect(group).toBeVisible();
    const spines = within(group).getAllByRole("button");
    expect(spines.map((button) => button.getAttribute("aria-label"))).toEqual(["Dune, 94 GB, nu 41 GB", "Heat, 60 GB, nu 30 GB", "Moon, 20 GB"]);
    expect(spines.filter((button) => button.tabIndex === 0)).toHaveLength(1);
    expect(spines.every((button) => button.getAttribute("aria-pressed") === "false")).toBe(true);
  });

  it("chooses a spine on click and marks it pressed", () => {
    const onSelect = vi.fn();
    render(<Controlled onSelect={onSelect} />);
    fireEvent.click(spine(/^Heat/));
    expect(onSelect).toHaveBeenLastCalledWith("heat");
    const chosen = spine(/^Heat/);
    expect(chosen).toHaveAttribute("aria-pressed", "true");
    expect(chosen.tabIndex).toBe(0);
  });

  it("moves focus and choice with the arrow keys, Home and End, and lets go with Escape", () => {
    const onSelect = vi.fn();
    render(<Controlled onSelect={onSelect} />);
    const first = spine(/^Dune/);
    act(() => first.focus());
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(spine(/^Heat/)).toHaveFocus();
    expect(spine(/^Heat/)).toHaveAttribute("aria-pressed", "true");
    expect(onSelect).toHaveBeenLastCalledWith("heat");
    fireEvent.keyDown(spine(/^Heat/), { key: "End" });
    expect(spine(/^Moon/)).toHaveFocus();
    expect(spine(/^Moon/)).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(spine(/^Moon/), { key: "ArrowRight" });
    expect(spine(/^Moon/)).toHaveFocus();
    fireEvent.keyDown(spine(/^Moon/), { key: "ArrowLeft" });
    expect(spine(/^Heat/)).toHaveFocus();
    fireEvent.keyDown(spine(/^Heat/), { key: "Home" });
    expect(spine(/^Dune/)).toHaveFocus();
    expect(spine(/^Dune/)).toHaveAttribute("aria-pressed", "true");
    expect(screen.getAllByRole("button").filter((button) => button.tabIndex === 0)).toEqual([spine(/^Dune/)]);
    fireEvent.keyDown(spine(/^Dune/), { key: "Escape" });
    expect(onSelect).toHaveBeenLastCalledWith(null);
    expect(spine(/^Dune/)).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps focus and choice through a poll and does not shrink again", () => {
    const { rerender } = render(<Shelf items={ITEMS} label="Hoofdplank" onSelect={() => undefined} selectedKey="heat" shrink />);
    expect(spine(/^Dune/)).toHaveClass("ds-spine--shrink");
    expect(spine(/^Moon/)).not.toHaveClass("ds-spine--shrink");
    act(() => spine(/^Heat/).focus());
    for (const button of screen.getAllByRole("button")) fireEvent.animationEnd(button.querySelector(".ds-spine__body")!);

    const polled: ShelfItem[] = [{ ...ITEMS[0]!, outputBytes: 40e9 }, { ...ITEMS[1]!, outputBytes: 29e9 }, ITEMS[2]!, { key: "fargo", title: "Fargo", bytes: 30e9, outputBytes: 12e9 }];
    rerender(<Shelf items={polled} label="Hoofdplank" onSelect={() => undefined} selectedKey="heat" shrink />);
    expect(spine("Heat, 60 GB, nu 29 GB")).toHaveFocus();
    expect(spine(/^Heat/)).toHaveAttribute("aria-pressed", "true");
    expect(spine(/^Dune/)).not.toHaveClass("ds-spine--shrink");
    expect(spine(/^Heat/)).not.toHaveClass("ds-spine--shrink");
    // A key that is shown for the first time does shrink.
    expect(spine(/^Fargo/)).toHaveClass("ds-spine--shrink");
  });

  it("does not shrink when motion is off or the shelf does not ask for it", () => {
    document.documentElement.dataset.motion = "reduced";
    const { unmount } = render(<Shelf items={ITEMS} label="Hoofdplank" shrink />);
    expect(spine(/^Dune/)).not.toHaveClass("ds-spine--shrink");
    unmount();
    delete document.documentElement.dataset.motion;
    render(<Shelf items={ITEMS} label="Bibliotheek" />);
    expect(spine(/^Dune/)).not.toHaveClass("ds-spine--shrink");
  });

  it("keeps the group and shows the empty text on an empty shelf", () => {
    render(<Shelf empty="Er wacht niets." items={[]} label="Hoofdplank" />);
    const group = screen.getByRole("group", { name: "Hoofdplank" });
    expect(within(group).getByText("Er wacht niets.")).toBeVisible();
    expect(within(group).queryAllByRole("button")).toHaveLength(0);
  });

  it("says when the shelf is the last known one", () => {
    render(<Shelf items={ITEMS} label="Hoofdplank" stale="Laatst bekend om 14:01" />);
    expect(within(screen.getByRole("group", { name: "Hoofdplank" })).getByText("Laatst bekend om 14:01")).toBeVisible();
  });

  it("keeps a small file clickable at the minimum width with its real size, and draws unknown as an outline", () => {
    render(<Shelf items={[{ key: "big", title: "Big", bytes: 100e9 }, { key: "small", title: "Small", bytes: 300e6 }, { key: "x", title: "Mystery", bytes: null }]} label="Bibliotheek" size="library" />);
    const small = spine(/^Small/);
    expect(small).toHaveAttribute("title", "Small, 300 MB");
    expect(small.style.getPropertyValue("--spine-width")).toBe("24px");
    expect(spine(/^Big/).style.getPropertyValue("--spine-width")).toBe("140px");
    const unknown = spine("Mystery, grootte onbekend");
    expect(unknown).toHaveClass("ds-spine--unknown");
    expect(unknown.style.getPropertyValue("--spine-width")).toBe("36px");
  });

  it("gives a touch screen 44 px spines", () => {
    coarse = true;
    render(<Shelf items={[{ key: "big", title: "Big", bytes: 100e9 }, { key: "small", title: "Small", bytes: 300e6 }]} label="Bibliotheek" />);
    expect(spine(/^Small/).style.getPropertyValue("--spine-width")).toBe("44px");
  });

  it("draws the open space and the estimate", () => {
    render(<Shelf items={[{ key: "a", title: "Dune", bytes: 94e9, share: 0.5, estimated: true }, { key: "b", title: "Heat", bytes: 60e9, outputBytes: 70e9 }]} label="Hoofdplank" />);
    const dune = spine(/^Dune/);
    expect(dune).toHaveClass("ds-spine--estimated");
    expect(dune.style.getPropertyValue("--spine-share")).toBe("50%");
    expect(dune.querySelector(".ds-spine__free")).not.toBeNull();
    // A file that grew: a full spine without open space.
    const heat = spine(/^Heat/);
    expect(heat.querySelector(".ds-spine__free")).toBeNull();
    expect(heat.style.getPropertyValue("--spine-share")).toBe("100%");
  });

  it("shows the episode number across the spine and dims a spine on request", () => {
    render(<Shelf items={[{ key: "e1", title: "Pilot", short: "1", bytes: 1e9, dimmed: true, detail: "al AV1" }]} label="Seizoen 1" size="season" />);
    // The number on the spine is part of its name too (WCAG 2.5.3, label in name).
    const episode = spine("Pilot, aflevering 1, 1 GB, al AV1");
    expect(episode).toHaveClass("ds-spine--dimmed");
    expect(within(episode).getByText("1")).toHaveClass("ds-spine__short");
  });

  describe("titles on the spines (audit of De plank)", () => {
    /** The row of spines is 214 px high, as on a Bibliotheek shelf. */
    const tall = (height = 214) => vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("ds-shelf__spines") ? height : 0;
    });
    const fontOf = (name: RegExp) => Number.parseFloat(spine(name).style.getPropertyValue("--spine-font"));
    const shown = (name: RegExp) => spine(name).querySelector(".ds-spine__title")?.textContent ?? null;

    it("keeps the episode code of an episode spine whole and cuts the series name, with the full name for the screen reader", () => {
      tall(150);
      const episodes = [5, 6, 7, 8].map((number) => ({ key: `e${number}`, title: `Mammals (2024) · S01E0${number}`, bytes: 2e9 }));
      render(<Shelf items={[...episodes, { key: "big", title: "Big", bytes: 20e9 }]} label="Hierna" />);
      for (const number of [5, 6, 7, 8]) {
        const button = spine(new RegExp(`^Mammals \\(2024\\) · S01E0${number},`));
        expect(button.querySelector(".ds-spine__code")).toHaveTextContent(`S01E0${number}`);
        expect(button).toHaveAccessibleName(new RegExp(`^Mammals \\(2024\\) · S01E0${number}, 2 GB`));
      }
    });

    it("keeps neighbouring title sizes in one narrow range", () => {
      tall();
      render(<Shelf items={[{ key: "a", title: "Avatar", bytes: 90e9 }, { key: "b", title: "Brazil", bytes: 1e9 }, { key: "c", title: "Cars", bytes: 30e9 }]} label="Plank" />);
      const sizes = [/^Avatar/, /^Brazil/, /^Cars/].map(fontOf);
      for (const size of sizes) {
        expect(size).toBeGreaterThanOrEqual(13);
        expect(size).toBeLessThanOrEqual(20);
      }
      expect(shelfCss).toMatch(/font-size:\s*clamp\(13px, var\(--spine-font\), 20px\)/);
    });

    it("cuts a long title on a whole word with an ellipsis", () => {
      tall();
      const title = "The Lord of the Rings: The Return of the King (Extended Edition)";
      render(<Shelf items={[{ key: "lotr", title, bytes: 60e9 }, { key: "x", title: "X", bytes: 60e9 }]} label="Plank" />);
      const text = shown(/^The Lord/)!;
      expect(text.endsWith("…")).toBe(true);
      const kept = text.slice(0, -1);
      expect(title.startsWith(kept)).toBe(true);
      // The cut falls between two words: the next character of the full title is a space (or punctuation before one).
      expect(title.charAt(kept.length)).toMatch(/[\s:]/);
      expect(spine(/^The Lord/)).toHaveAccessibleName(new RegExp(`^${title.replace(/[()]/g, "\\$&")},`));
    });

    it("puts a plain title in the name span that carries the ellipsis, never as an anonymous flex item", () => {
      tall();
      render(<Shelf items={[{ key: "a", title: "Avatar", bytes: 90e9 }]} label="Plank" />);
      const title = spine(/^Avatar/).querySelector(".ds-spine__title")!;
      expect(title.children).toHaveLength(1);
      expect(title.firstElementChild).toHaveClass("ds-spine__name");
      expect(title.firstElementChild).toHaveTextContent("Avatar");
      // The flex title itself cannot show an ellipsis: the cut belongs to its child span.
      const css = shelfCss.replace(/\/\*[\s\S]*?\*\//g, "");
      const name = css.match(/\.ds-spine__name\s*\{([^}]*)\}/)?.[1] ?? "";
      for (const rule of [/min-height:\s*0/, /overflow:\s*hidden/, /text-overflow:\s*ellipsis/]) expect(name).toMatch(rule);
      expect(css.match(/\.ds-spine__title\s*\{([^}]*)\}/)?.[1] ?? "").not.toMatch(/text-overflow/);
    });

    it("drops the title of a spine too thin to carry it, but keeps its name", () => {
      tall();
      render(<Shelf items={[{ key: "thin", title: "Thin", bytes: 1e9, outputBytes: 2e8 }, { key: "huge", title: "Huge", bytes: 400e9 }]} label="Plank" />);
      expect(spine(/^Thin/).querySelector(".ds-spine__title")).toBeNull();
      expect(spine(/^Thin/)).toHaveAccessibleName(/^Thin, 1 GB/);
    });
  });

  it("caps the shrink delay, so the last spine of a long shelf does not wait seconds", () => {
    const many = Array.from({ length: 40 }, (_, index) => ({ key: `k${index}`, title: `Film ${index}`, bytes: 1e9, outputBytes: 5e8 }));
    render(<Shelf items={many} label="Lang" shrink />);
    const order = (title: string) => spine(new RegExp(`^${title},`)).style.getPropertyValue("--spine-order");
    expect(order("Film 3")).toBe("3");
    expect(order("Film 12")).toBe("12");
    expect(order("Film 39")).toBe("12");
  });

  it("puts the between node at its place among the spines", () => {
    render(<Shelf between={{ at: 1, node: <span>Nu bezig</span> }} items={ITEMS} label="Hoofdplank" />);
    const row = screen.getByRole("group", { name: "Hoofdplank" }).querySelector(".ds-shelf__spines")!;
    expect([...row.children].map((child) => child.textContent)).toEqual(["Dune", "Nu bezig", "Heat", "Moon"]);
  });

  it("asks for poster colours only once the shelf comes into view, and stays neutral when they fail", async () => {
    render(<Shelf items={ITEMS} label="Hoofdplank" />);
    expect(imageLoads).toEqual([]);
    expect(spine(/^Dune/).style.getPropertyValue("--spine-bg")).toBe("#675f53");
    bringIntoView();
    expect(imageLoads).toEqual(["/api/artwork/dune?variant=thumb"]);
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
    expect(spine(/^Dune/).style.getPropertyValue("--spine-bg")).toBe(neutralSpine("Dune").background);
  });

  it("gives spines without a poster colour a calm tint of their own, stable through a poll", () => {
    const titles = ["Mammals", "Dune", "Heat", "Arrival", "Alien - Earth", "Criminal Minds", "Agatha All Along", "Fight Club"];
    const items = titles.map((title) => ({ key: title, title, bytes: 5e9 }));
    const { rerender } = render(<Shelf items={items} label="Kwaliteit" />);
    const tints = () => titles.map((title) => spine(new RegExp(`^${title},`)).style.getPropertyValue("--spine-bg"));
    const first = tints();
    expect(new Set(first).size).toBeGreaterThanOrEqual(4);
    expect(first).toEqual(titles.map((title) => neutralSpine(title).background));
    rerender(<Shelf items={items.map((item) => ({ ...item }))} label="Kwaliteit" />);
    expect(tints()).toEqual(first);
  });

  it("lights the featured spine of a dense cabinet without marking it chosen, and drops the light once one is chosen (Hybride v3)", () => {
    const items = ["Arrival", "Heat", "Dune"].map((title) => ({ key: title, title, bytes: 5e9 }));
    const { rerender } = render(<Shelf dense featuredKey="Heat" items={items} label="De plank" />);
    expect(spine(/^Heat/)).toHaveClass("ds-spine--featured");
    expect(spine(/^Heat/)).not.toHaveAttribute("aria-pressed", "true");
    expect(spine(/^Arrival/)).not.toHaveClass("ds-spine--featured");
    rerender(<Shelf featuredKey="Heat" items={items} label="De plank" />);
    expect(spine(/^Heat/)).not.toHaveClass("ds-spine--featured");
    expect(shelfCss).toMatch(/\.ds-shelf--dense \.ds-spine--featured \{[^}]*transform: translateY\(-\d+px\)/);
  });

  it("builds a dense spine as a case: a cap, a label for its state, a side face, and never a cut-off name (Hybride v3 materiaal)", () => {
    render(<Shelf dense featuredKey="b" items={[{ key: "a", title: "The Walking Dead · S07E01", bytes: 5e9, tone: "done" }, { key: "b", title: "Heat", bytes: 5e9 }]} label="De plank" />);
    const done = spine(/^The Walking Dead/);
    expect(done.querySelector(".ds-spine__cap")).not.toBeNull();
    expect(done.querySelector(".ds-spine__label")).not.toBeNull();
    expect(done.querySelector(".ds-spine__side")).not.toBeNull();
    expect(done).toHaveClass("ds-spine--done");
    // Without a measured height nothing is known to fit whole, so no name is printed rather than a cut one.
    expect(done.textContent).toBe("");
    expect(done).toHaveAccessibleName(/^The Walking Dead · S07E01/);
    expect(shelfCss).toMatch(/\.ds-shelf--dense \.ds-spine--done \.ds-spine__label \{[^}]*inset 0 -2px 0 var\(--ds-accent\)/);
  });

  it("lets the open outline win for a done title of unknown size, and still says in its name that it is AV1", () => {
    render(<Shelf items={[{ key: "a", title: "Arrival", bytes: null, dimmed: true, detail: "al AV1" }, { key: "b", title: "Heat", bytes: 5e9 }]} label="Bibliotheek" />);
    const arrival = spine(/^Arrival/);
    expect(arrival).toHaveClass("ds-spine--unknown");
    expect(arrival).not.toHaveClass("ds-spine--dimmed");
    expect(arrival).toHaveAccessibleName("Arrival, grootte onbekend, al AV1");
  });

  it("lets a dimmed spine (done already) keep a quiet colour of its own instead of the near-white raised surface", () => {
    render(<Shelf items={[{ key: "a", title: "Arrival", bytes: 5e9, dimmed: true }, { key: "b", title: "Heat", bytes: 5e9 }]} label="Bibliotheek" />);
    expect(spine(/^Arrival/).style.getPropertyValue("--spine-bg")).toBe(quietSpine(neutralSpine("Arrival")).background);
    const dimmedRule = shelfCss.replace(/\/\*[\s\S]*?\*\//g, "").match(/\.ds-spine--dimmed \.ds-spine__body\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(dimmedRule).not.toMatch(/background/);
    expect(dimmedRule).not.toMatch(/var\(--ds-text-muted\)/);
  });

  it("gives a done spine a token mark, so it never reads as a neutral 'no poster colour yet' tint", () => {
    render(<Shelf items={[{ key: "a", title: "Arrival", bytes: 5e9, dimmed: true }, { key: "b", title: "Arrival", bytes: 5e9 }]} label="Bibliotheek" />);
    const [done, plain] = screen.getAllByRole("button", { name: /^Arrival/ });
    expect(done).toHaveClass("ds-spine--dimmed");
    expect(plain).not.toHaveClass("ds-spine--dimmed");
    const css = shelfCss.replace(/\/\*[\s\S]*?\*\//g, "");
    const dimmedRule = css.match(/\.ds-spine--dimmed \.ds-spine__body\s*\{([^}]*)\}/)?.[1] ?? "";
    // A solid band in its own token, a little under the top so the spine keeps its outline against the wall: not the
    // estimate stripes, not the unknown outline, not a tint of its own colour, and never the green of what runs now.
    expect(dimmedRule).toMatch(/box-shadow:\s*inset 0 \d+px 0 var\(--spine-bg\),\s*inset 0 \d+px 0 var\(--ds-done\)/);
    expect(dimmedRule).not.toMatch(/gradient|border|--ds-accent/);
    // The rule only touches done spines: a plain neutral spine has no such cap.
    expect(css.match(/\.ds-spine__body\s*\{([^}]*)\}/)?.[1] ?? "").not.toMatch(/box-shadow/);
  });

  it("asks for colours directly without IntersectionObserver or ResizeObserver", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    vi.stubGlobal("ResizeObserver", undefined);
    render(<Shelf items={ITEMS} label="Hoofdplank" />);
    expect(imageLoads).toEqual(["/api/artwork/dune?variant=thumb"]);
    expect(spine(/^Dune/).style.getPropertyValue("--spine-width")).not.toBe("");
  });

  it("lets the empty sentence wrap inside the frame instead of scrolling with nothing to focus (375 px)", () => {
    const { container, rerender } = render(<Shelf empty="Er staat nog niets op de plank, en deze zin is langer dan een telefoon breed is." items={[]} label="Hoofdplank" />);
    const row = container.querySelector(".ds-shelf__spines")!;
    expect(row).toHaveClass("ds-shelf__spines--empty");
    rerender(<Shelf items={ITEMS} label="Hoofdplank" />);
    expect(container.querySelector(".ds-shelf__spines")).not.toHaveClass("ds-shelf__spines--empty");
    // The rule itself: no max-content width, and the sentence may wrap and shrink.
    const css = shelfCss.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).toMatch(/\.ds-shelf__spines--empty\s*\{[^}]*width:\s*auto/);
    expect(css).toMatch(/\.ds-shelf__spines--empty\s+\.ds-shelf__empty\s*\{[^}]*min-width:\s*0[^}]*white-space:\s*normal|\.ds-shelf__spines--empty\s+\.ds-shelf__empty\s*\{[^}]*white-space:\s*normal[^}]*min-width:\s*0/);
  });

  it("has no axe violations when filled, empty or stale", async () => {
    const { rerender } = render(<main><Shelf items={ITEMS} label="Hoofdplank" selectedKey="dune" onSelect={() => undefined} /></main>);
    const check = async () => (await axe.run(document.body)).violations.map((violation) => violation.id);
    expect(await check()).toEqual([]);
    rerender(<main><Shelf empty="Er wacht niets." items={[]} label="Hoofdplank" /></main>);
    expect(await check()).toEqual([]);
    rerender(<main><Shelf items={ITEMS} label="Hoofdplank" stale="Laatst bekend om 14:01" /></main>);
    expect(await check()).toEqual([]);
  });
});
