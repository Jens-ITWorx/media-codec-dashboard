import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { SeriesDetail } from "../components/SeriesDetail";
import type { SeriesLibraryItem } from "../lib/types";

afterEach(cleanup);

function createSeriesItem(): SeriesLibraryItem {
  return {
    id: "series:andor::mnt/series/andor",
    av1Count: 1,
    backlogCount: 1,
    episodeCount: 3,
    items: [
      {
        id: 101,
        title: "Andor",
        secondaryTitle: "S01E01",
        source: "sonarr",
        mediaType: "episode",
        codecRaw: "AV1",
        codecNormalized: "av1",
        status: "av1",
        resolution: "2160p",
        qualityProfile: "WEBDL-2160p",
        path: "/mnt/series/Andor/Season 01/Andor.S01E01.mkv",
        lastImportedAt: "2026-07-09T10:00:00.000Z",
      },
      {
        id: 102,
        title: "Andor",
        secondaryTitle: "S01E02",
        source: "sonarr",
        mediaType: "episode",
        codecRaw: "HEVC",
        codecNormalized: "h265",
        status: "non-av1",
        resolution: "2160p",
        qualityProfile: "WEBDL-2160p",
        path: "/mnt/series/Andor/Season 01/Andor.S01E02.mkv",
        lastImportedAt: "2026-07-09T11:00:00.000Z",
      },
      {
        id: 103,
        title: "Andor",
        secondaryTitle: "S01E03",
        source: "sonarr",
        mediaType: "episode",
        codecRaw: "MPEG4",
        codecNormalized: "unknown",
        status: "unknown",
        resolution: "1080p",
        qualityProfile: "WEBDL-1080p",
        path: "/mnt/series/Andor/Season 01/Andor.S01E03.mkv",
        lastImportedAt: "2026-07-09T12:00:00.000Z",
      },
    ],
    latestImportedAt: "2026-07-09T12:00:00.000Z",
    posterUrl: "https://images.example.test/andor-poster.jpg",
    backdropUrl: "https://images.example.test/andor-backdrop.jpg",
    status: "non-av1",
    title: "Andor",
    unknownCount: 1,
  };
}

describe("SeriesDetail", () => {
  it("focuses the episode inventory on non-AV1 files by default while still allowing a full inventory view", () => {
    render(<SeriesDetail item={createSeriesItem()} />);

    const backlogTab = screen.getByRole("tab", { name: "Niet-AV1" });
    const allEpisodesTab = screen.getByRole("tab", { name: "Alle afleveringen" });

    expect(backlogTab).toHaveAttribute("aria-selected", "true");
    expect(backlogTab).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", backlogTab.id);
    expect(screen.getByText("S01E02")).toBeInTheDocument();
    expect(screen.queryByText("S01E01")).not.toBeInTheDocument();

    fireEvent.click(allEpisodesTab);

    expect(allEpisodesTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("S01E01")).toBeInTheDocument();
    expect(screen.getByText("S01E03")).toBeInTheDocument();
  });

  it("states the counts once, as tiles, without the same numbers in a sentence above (Afwerking slice 6)", () => {
    const { container } = render(<SeriesDetail item={createSeriesItem()} />);

    const hero = container.querySelector(".detail-hero")!;
    expect(hero).not.toHaveTextContent(/\d+ afleveringen|in AV1|\d+ niet-AV1/);
    const tiles = screen.getByRole("region", { name: "Codecs in deze serie" });
    expect(within(tiles).getByText("Afleveringen").nextElementSibling).toHaveTextContent("3");
  });

  it("puts every season on its own shelf with the episode numbers, specials and Overig last", () => {
    const base = createSeriesItem();
    const episode = (id: number, code: string | null, status: "av1" | "non-av1", overrides: Partial<SeriesLibraryItem["items"][number]> = {}) => ({
      ...base.items[1]!, id, secondaryTitle: code, status, codecRaw: status === "av1" ? "AV1" : "h265", codecNormalized: (status === "av1" ? "av1" : "h265") as SeriesLibraryItem["items"][number]["codecNormalized"],
      resolution: "1080p", qualityProfile: "HDTV-1080p", path: `/mnt/series/X/${code ?? "los"}.mkv`, sizeBytes: id * 1e9, ...overrides,
    });
    const item: SeriesLibraryItem = {
      ...base, av1Count: 1, backlogCount: 6, unknownCount: 0, episodeCount: 7,
      items: [
        episode(9, null, "non-av1", { secondaryTitle: "Making of" }),
        episode(8, "S00E01", "non-av1"),
        episode(1, "S01E01", "av1"),
        episode(2, "S01E02", "non-av1"),
        episode(3, "S02E01", "non-av1"),
        episode(4, "S02E02", "non-av1"),
        episode(5, "S02E03", "non-av1", { resolution: "720p" }),
      ],
    };
    render(<SeriesDetail item={item} />);
    fireEvent.click(screen.getByRole("tab", { name: "Alle afleveringen" }));

    const panel = screen.getByRole("tabpanel");
    const shelves = within(panel).getAllByRole("group");
    expect(shelves.map((shelf) => shelf.getAttribute("aria-label"))).toEqual(["S01: 2 GB tot 1 GB per aflevering", "S02: 5 GB tot 3 GB per aflevering", "Specials: 8 GB", "Overig: 9 GB"]);
    // One shelf per season; the episode number stands horizontally on its spine.
    const s1 = within(shelves[0]!).getAllByRole("button");
    expect(s1.map((spine) => spine.querySelector(".ds-spine__short")?.textContent)).toEqual(["1", "2"]);
    // An AV1 episode is dimmed and says so; the others carry their codec.
    expect(s1[0]).toHaveAccessibleName("S01E01, aflevering 1, 1 GB, al AV1");
    expect(s1[0]).toHaveClass("ds-spine--dimmed");
    expect(s1[1]).toHaveAccessibleName("S01E02, aflevering 2, 2 GB, HEVC");
    // The season heading keeps its counts, and the technical values every episode shares, once.
    expect(screen.getByRole("heading", { name: "S01 · 2 afleveringen · 1 AV1" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "S02 · 3 afleveringen · 0 AV1" })).toBeInTheDocument();
    expect(within(panel).getByText("h265 · HDTV-1080p")).toBeInTheDocument();
  });

  it("fills the block under the seasons with the chosen episode and gives Escape back to the spine", () => {
    const { container } = render(<SeriesDetail item={createSeriesItem()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Alle afleveringen" }));
    const block = screen.getByRole("region", { name: "Gekozen aflevering" });
    expect(block).toHaveTextContent("Kies een rug om de aflevering te bekijken.");
    expect(block).not.toHaveClass("series-pick--open");
    const spine = screen.getByRole("button", { name: /^S01E02,/ });
    fireEvent.click(spine);
    expect(spine).toHaveAttribute("aria-pressed", "true");
    expect(within(block).getByText("S01E02")).toBeInTheDocument();
    expect(block).toHaveClass("series-pick--open");
    expect(block).toHaveTextContent("Niet-AV1");
    expect(block).toHaveTextContent("HEVC");
    expect(block).toHaveTextContent("2160p");
    expect(block).toHaveTextContent("grootte onbekend");
    const close = within(block).getByRole("button", { name: "Sluiten" });
    close.focus();
    // Escape is used here: the block around the detail does not close as well.
    expect(fireEvent.keyDown(close, { key: "Escape" })).toBe(false);
    expect(block).toHaveTextContent("Kies een rug om de aflevering te bekijken.");
    expect(spine).toHaveAttribute("aria-pressed", "false");
    expect(spine).toHaveFocus();
    fireEvent.click(spine);
    spine.focus();
    expect(fireEvent.keyDown(spine, { key: "Escape" })).toBe(false);
    expect(spine).toHaveAttribute("aria-pressed", "false");
    // Nothing chosen: Escape is left to the block around the detail.
    expect(fireEvent.keyDown(spine, { key: "Escape" })).toBe(true);
    expect(container.querySelector("details.episode-season")).toBeNull();
  });

  it("keeps the filter: a season shows only its matching episodes and says how many are shown", () => {
    render(<SeriesDetail item={createSeriesItem()} />);

    const panel = screen.getByRole("tabpanel");
    expect(within(panel).getByRole("heading", { name: "S01 · 3 afleveringen · 1 AV1 · 1 getoond" })).toBeInTheDocument();
    expect(within(within(panel).getByRole("group", { name: /^S01/ })).getAllByRole("button")).toHaveLength(1);
  });

  it("supports roving keyboard navigation across the inventory tabs", () => {
    render(<SeriesDetail item={createSeriesItem()} />);

    const backlogTab = screen.getByRole("tab", { name: "Niet-AV1" });
    fireEvent.keyDown(backlogTab, { key: "End" });

    const allEpisodesTab = screen.getByRole("tab", { name: "Alle afleveringen" });
    expect(allEpisodesTab).toHaveFocus();
    expect(allEpisodesTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", allEpisodesTab.id);
  });

  it("falls back to a valid tab when a same-series refresh removes the active view", () => {
    const item = createSeriesItem();
    const { rerender } = render(<SeriesDetail item={item} />);

    fireEvent.click(screen.getByRole("tab", { name: "AV1 aanwezig" }));
    expect(screen.getByRole("tab", { name: "AV1 aanwezig" })).toHaveAttribute("aria-selected", "true");

    rerender(
      <SeriesDetail
        item={{
          ...item,
          av1Count: 0,
          episodeCount: 2,
          items: item.items.filter((episode) => episode.status !== "av1"),
        }}
      />,
    );

    expect(screen.queryByRole("tab", { name: "AV1 aanwezig" })).not.toBeInTheDocument();
    const tabs = screen.getAllByRole("tab");
    const selectedTabs = tabs.filter((tab) => tab.getAttribute("aria-selected") === "true");
    const tabbableTabs = tabs.filter((tab) => tab.getAttribute("tabindex") === "0");
    const panel = screen.getByRole("tabpanel");

    expect(selectedTabs).toHaveLength(1);
    expect(tabbableTabs).toEqual(selectedTabs);
    expect(selectedTabs[0]).toHaveAccessibleName("Niet-AV1");
    expect(selectedTabs[0]).toHaveAttribute("aria-controls", panel.id);
    expect(panel).toHaveAttribute("aria-labelledby", selectedTabs[0].id);
  });
});
