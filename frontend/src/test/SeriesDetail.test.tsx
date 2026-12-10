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

  it("groups episodes per season with the season counts and the shared technical values once", () => {
    const base = createSeriesItem();
    const episode = (id: number, code: string, status: "av1" | "non-av1", overrides: Partial<SeriesLibraryItem["items"][number]> = {}) => ({
      ...base.items[1]!, id, secondaryTitle: code, status, codecRaw: status === "av1" ? "AV1" : "h265", codecNormalized: (status === "av1" ? "av1" : "h265") as SeriesLibraryItem["items"][number]["codecNormalized"],
      resolution: "1080p", qualityProfile: "HDTV-1080p", path: `/mnt/series/X/${code}.mkv`, ...overrides,
    });
    const item: SeriesLibraryItem = {
      ...base, av1Count: 1, backlogCount: 4, unknownCount: 0, episodeCount: 5,
      items: [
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
    const seasons = panel.querySelectorAll("details");
    expect(seasons).toHaveLength(2);
    const s1 = seasons[0]!;
    const s2 = seasons[1]!;
    expect(s1.querySelector("summary")).toHaveTextContent("S01 · 2 afleveringen · 1 AV1");
    expect(s2.querySelector("summary")).toHaveTextContent("S02 · 3 afleveringen · 0 AV1");
    // The first season with non-AV1 episodes is open; the other one is collapsed.
    expect(s1).toHaveAttribute("open");
    expect(s2).not.toHaveAttribute("open");
    // Season 2: codec and profile are the same for all three, so the header says them once; the rows only differ.
    expect(within(s2.querySelector("summary")!).getByText("h265 · HDTV-1080p")).toBeInTheDocument();
    expect(within(s2).queryAllByText(/HDTV-1080p/)).toHaveLength(1);
    const rows = within(s2).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual(["S02E01Niet-AV11080p", "S02E02Niet-AV11080p", "S02E03Niet-AV1720p"]);
    // Season 1 mixes codecs: the codec stays in each row, the shared resolution and profile go to the header.
    expect(within(s1.querySelector("summary")!).getByText("1080p · HDTV-1080p")).toBeInTheDocument();
    expect(within(s1).getAllByRole("listitem").map((row) => row.textContent)).toEqual(["S01E01AV1AV1", "S01E02Niet-AV1h265"]);
  });

  it("keeps the filter: a season shows only its matching episodes and says how many are shown", () => {
    render(<SeriesDetail item={createSeriesItem()} />);

    const panel = screen.getByRole("tabpanel");
    const season = panel.querySelector("details")!;
    expect(season.querySelector("summary")).toHaveTextContent("S01 · 3 afleveringen · 1 AV1 · 1 getoond");
    expect(within(season).getAllByRole("listitem")).toHaveLength(1);
    expect(season).toHaveAttribute("open");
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
