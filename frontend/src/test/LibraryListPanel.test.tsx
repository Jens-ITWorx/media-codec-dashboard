import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LibraryListPanel, type LibraryListEntry } from "../components/LibraryListPanel";

const ITEMS: LibraryListEntry[] = [
  { id: 1, status: "non-av1", title: "First film" },
  { id: 2, status: "av1", title: "Second film" },
];

const POSTERS: LibraryListEntry[] = [
  { accessibleName: "Andor, Serie, 18 van 87 afleveringen in AV1, 69 niet-AV1", codec: "18/87 AV1", id: "s1", imageUrl: "https://example.test/andor.jpg", kind: "Serie", line: "18 van 87 AV1", resolution: "69 niet-AV1", share: { done: 18, percent: 21, total: 87 }, status: "non-av1", title: "Andor" },
  { codec: "HEVC", id: "f1", imageUrl: null, kind: "Film", line: "Niet-AV1", share: null, status: "non-av1", title: "Dune" },
  { codec: "Onbekend", id: "f2", imageUrl: null, kind: "Film", line: "Codec onbekend", lineTone: "unknown", share: null, status: "unknown", title: "Mystery" },
];

const base = { emptyMessage: "Geen films", meta: "3 titels", onSelect: () => undefined, title: "Films" };

afterEach(() => { cleanup(); window.localStorage.clear(); });

describe("LibraryListPanel", () => {
  it("shows the codec once, coloured by its AV1 status, instead of a second Status column that repeats it", () => {
    render(<LibraryListPanel {...base} defaultView="list" items={POSTERS.slice(1)} selectedId={null} />);
    expect(screen.queryByRole("columnheader", { name: "Status" })).toBeNull();
    const codec = screen.getByText("HEVC");
    expect(codec).toHaveClass("bib-status", "bib-status--non-av1");
  });

  it("keeps list shortcuts scoped to a focused row and moves focus with selection", () => {
    const onSelect = vi.fn();
    const onActivate = vi.fn();
    render(
      <LibraryListPanel
        emptyMessage="No films"
        items={ITEMS}
        meta="2 films"
        onSelect={onSelect}
        onActivate={onActivate}
        selectedId={1}
        title="Film browser"
      />,
    );

    const firstRow = screen.getByRole("button", { name: /First film/i });
    const secondRow = screen.getByRole("button", { name: /Second film/i });
    expect(firstRow).toHaveAttribute("tabindex", "0");
    expect(secondRow).toHaveAttribute("tabindex", "-1");

    firstRow.focus();
    fireEvent.keyDown(firstRow, { key: "ArrowDown" });

    expect(onSelect).toHaveBeenCalledWith(2);
    expect(secondRow).toHaveFocus();
    expect(onActivate).not.toHaveBeenCalled();
    fireEvent.click(secondRow);
    expect(onActivate).toHaveBeenCalledOnce();
    // The opener is handed over so a drawer can return focus to it.
    expect(onActivate).toHaveBeenCalledWith(secondRow);
  });

  it("shows request failures instead of a successful empty-state message", () => {
    render(
      <LibraryListPanel
        emptyMessage="Everything is ready"
        error="The media cache could not be loaded."
        items={[]}
        meta="0 films"
        onSelect={() => undefined}
        selectedId={null}
        title="Film browser"
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("could not be loaded");
    expect(screen.queryByText("Everything is ready")).not.toBeInTheDocument();
  });

  it("keeps the first visible row reachable when the selected item is filtered out", () => {
    render(
      <LibraryListPanel
        emptyMessage="No films"
        items={ITEMS}
        meta="2 films"
        onSelect={() => undefined}
        selectedId={99}
        title="Film browser"
      />,
    );

    expect(screen.getByRole("button", { name: /First film/i })).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("button", { name: /Second film/i })).toHaveAttribute("tabindex", "-1");
  });

  it("shows the title as text under every poster, then the status line, and the badge that was there", () => {
    render(<LibraryListPanel {...base} compact defaultView="posters" items={POSTERS} selectedId={null} />);
    const andor = screen.getByRole("button", { name: /Andor/ });
    // The grid offers both proxied sizes and says how wide a cell is; the larger one is the fallback.
    const image = andor.querySelector(".ds-poster--grid img");
    expect(image).toHaveAttribute("src", "/api/artwork?variant=card&url=https%3A%2F%2Fexample.test%2Fandor.jpg");
    expect(image).toHaveAttribute("srcset", "/api/artwork?variant=thumb&url=https%3A%2F%2Fexample.test%2Fandor.jpg 185w, /api/artwork?variant=card&url=https%3A%2F%2Fexample.test%2Fandor.jpg 342w");
    expect(image).toHaveAttribute("sizes", "(max-width: 780px) 33vw, (max-width: 1180px) 20vw, 160px");
    expect(andor.querySelector(".ds-poster__badge")).toHaveTextContent("18/87 AV1");
    // The title is text under the poster, also while the image loads; the status line follows it without the type.
    expect(andor.querySelector(".bib-card__title")).toHaveClass("ds-reveal-row");
    expect(andor.querySelector(".bib-card__share")).toHaveTextContent("21%");
    expect(andor.querySelector(".bib-card__title")).toHaveTextContent(/^Andor$/);
    expect(andor.querySelector(".bib-card__title + .bib-card__line")).toHaveTextContent(/^18 van 87 AV1$/);
    expect(andor.querySelector(".bib-card__poster + .bib-card__title")).not.toBeNull();
    expect(andor).toHaveAttribute("title", "Andor");
    const dune = screen.getByRole("button", { name: /Dune/ });
    // Without artwork the poster area shows a quiet glyph, never an empty block; the title line is the one place for the title.
    expect(dune.querySelector(".ds-poster img")).toBeNull();
    expect(dune.querySelector(".ds-poster svg")).toHaveAttribute("aria-hidden", "true");
    expect(within(dune).getAllByText("Dune")).toHaveLength(1);
    expect(dune.querySelector(".bib-card__title")).toHaveTextContent(/^Dune$/);
    expect(dune.querySelector(".bib-card__line")).toHaveTextContent(/^Niet-AV1$/);
    // An image that fails falls back to the same glyph; the badge stays the only text in the poster.
    fireEvent.error(andor.querySelector(".ds-poster--grid img")!);
    expect(andor.querySelector(".ds-poster img")).toBeNull();
    expect(andor.querySelector(".ds-poster svg")).not.toBeNull();
    expect(within(andor).getAllByText("Andor")).toHaveLength(1);
    expect(andor.querySelector(".ds-poster")).toHaveTextContent(/^18\/87 AV1$/);
    expect(dune.querySelector(".ds-poster__badge")).toHaveTextContent("HEVC");
  });

  it("draws the AV1 share only when the entry carries both numbers", () => {
    render(<LibraryListPanel {...base} compact defaultView="posters" items={POSTERS} selectedId={null} />);
    const share = screen.getByRole("button", { name: /Andor/ }).querySelector<HTMLElement>(".bib-share > span");
    expect(share).not.toBeNull();
    expect(parseFloat(share!.style.width)).toBeCloseTo(100 * 18 / 87);
    expect(screen.getByRole("button", { name: /Dune/ }).querySelector(".bib-share")).toBeNull();
    expect(screen.getByRole("button", { name: /Mystery/ }).querySelector(".bib-share")).toBeNull();
    // The meaning of the bar is explained once, and only when a bar is shown.
    expect(screen.getByText("De koperen streep toont welk deel van de titel al AV1 is.")).toBeInTheDocument();
    cleanup();
    render(<LibraryListPanel {...base} compact defaultView="posters" items={POSTERS.slice(1)} selectedId={null} />);
    expect(screen.queryByText(/koperen streep/)).not.toBeInTheDocument();
  });

  it("keeps an unknown codec visible as words on the card and in the row", () => {
    render(<LibraryListPanel {...base} compact defaultView="posters" items={POSTERS} selectedId={null} />);
    const card = screen.getByRole("button", { name: /Mystery/ });
    // One statement of the unknown codec, not "Codec Onbekend, Onbekend" and the line again.
    expect(card).toHaveAccessibleName("Mystery, Film, Codec onbekend");
    expect(screen.getByRole("button", { name: /Dune/ })).toHaveAccessibleName("Dune, Film, Codec HEVC, Niet-AV1");
    expect(card.querySelector(".bib-card__line")).toHaveTextContent("Codec onbekend");
    fireEvent.click(screen.getByRole("button", { name: "Lijst" }));
    const row = screen.getByRole("button", { name: /Mystery/ }).closest("tr")!;
    expect(within(row).getAllByText("Onbekend").length).toBeGreaterThan(0);
    expect(within(row).queryByText("AV1")).not.toBeInTheDocument();
  });

  it("names a series in episodes, in Dutch, and leaves out a badge that has no numbers", () => {
    render(<LibraryListPanel {...base} compact defaultView="posters" items={[
      { accessibleName: "Severance, Serie, 10 van 12 afleveringen in AV1, 2 met onbekende codec", codec: "10/12 AV1", id: "s2", kind: "Serie", line: "2 codec onbekend · 10 van 12 AV1", resolution: "0 niet-AV1", size: "12 afl.", status: "unknown", title: "Severance" },
      { badge: null, id: "s3", kind: "Serie", line: "aantallen onbekend", status: "unknown", title: "Dark" },
    ]} selectedId={null} />);
    const severance = screen.getByRole("button", { name: /^Severance,/ });
    // Not "Codec 10/12 AV1, Resolutie 0 niet-AV1, Grootte 12 afl.": the counters of a series are not film fields.
    expect(severance).toHaveAccessibleName("Severance, Serie, 10 van 12 afleveringen in AV1, 2 met onbekende codec");
    expect(severance.querySelector(".ds-poster__badge")).toHaveTextContent("10/12 AV1");
    const dark = screen.getByRole("button", { name: /^Dark,/ });
    expect(dark.querySelector(".ds-poster__badge")).toBeNull();
    // An entry without its own name: the line under the poster is announced once.
    expect(dark).toHaveAccessibleName("Dark, Serie, Codec onbekend, aantallen onbekend");
    // The row of a series carries the same name as its card.
    fireEvent.click(screen.getByRole("button", { name: "Lijst" }));
    expect(screen.getByRole("button", { name: /^Severance,/ })).toHaveAccessibleName("Severance, Serie, 10 van 12 afleveringen in AV1, 2 met onbekende codec");
  });

  it("heads the counters of a series with what they count, not with the columns of a film", () => {
    render(<LibraryListPanel {...base} columnLabels={{ codec: "AV1", resolution: "Niet-AV1", size: "Afleveringen" }} compact items={[
      { accessibleName: "Severance, Serie, 10 van 12 afleveringen in AV1", codec: "10/12 AV1", id: "s2", kind: "Serie", resolution: "2 niet-AV1", size: "12 afl.", status: "non-av1", title: "Severance" },
    ]} selectedId={null} />);
    const table = screen.getByRole("table", { name: "Films titels" });
    expect(within(table).getAllByRole("columnheader").map((header) => header.textContent)).toEqual(["Titel", "Type", "AV1", "Niet-AV1", "Afleveringen"]);
    expect(within(table).getAllByRole("cell").slice(1).map((cell) => cell.textContent)).toEqual(["Serie", "10/12 AV1", "2 niet-AV1", "12 afl."]);
  });

  it("announces a mixed list with its type and does not repeat what the line says", () => {
    render(<LibraryListPanel {...base} compact defaultView="posters" items={[
      { codec: "H265", id: 9, kind: "Aflevering", line: "Aflevering · Niet-AV1", resolution: "1080p", score: 71, scoreBand: "high", size: "2,1 GB", status: "non-av1", title: "Andor S01E02" },
    ]} selectedId={null} />);
    const card = screen.getByRole("button", { name: /^Andor S01E02,/ });
    expect(card).toHaveAccessibleName("Andor S01E02, Aflevering, Codec H265, Niet-AV1, Resolutie 1080p, Grootte 2,1 GB, Codeckans 71, Hoog");
    // The list mixes films and episodes: the visible line keeps the type word.
    expect(card.querySelector(".bib-card__line")).toHaveTextContent("Aflevering · Niet-AV1");
  });

  it("marks a card only when it is the chosen one", () => {
    const onSelect = vi.fn();
    const { rerender } = render(<LibraryListPanel {...base} compact defaultView="posters" items={POSTERS} onSelect={onSelect} selectedId={null} />);
    for (const button of screen.getAllByRole("button", { name: /Andor|Dune|Mystery/ })) expect(button).toHaveAttribute("aria-pressed", "false");
    // Without a choice the first card is the one Tab reaches.
    expect(screen.getByRole("button", { name: /Andor/ })).toHaveAttribute("tabindex", "0");
    fireEvent.click(screen.getByRole("button", { name: /Dune/ }));
    expect(onSelect).toHaveBeenCalledWith("f1");
    rerender(<LibraryListPanel {...base} compact defaultView="posters" items={POSTERS} onSelect={onSelect} selectedId="f1" />);
    expect(screen.getByRole("button", { name: /Dune/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /Dune/ })).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("button", { name: /Andor/ })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: /Andor/ })).toHaveAttribute("tabindex", "-1");
  });

  it("moves through the posters with the arrow keys without opening the detail", () => {
    const onSelect = vi.fn();
    const onActivate = vi.fn();
    render(<LibraryListPanel {...base} compact defaultView="posters" items={POSTERS} onActivate={onActivate} onSelect={onSelect} selectedId={null} />);
    const first = screen.getByRole("button", { name: /Andor/ });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(onSelect).toHaveBeenCalledWith("f1");
    expect(screen.getByRole("button", { name: /Dune/ })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("button", { name: /Dune/ }), { key: "End" });
    expect(onSelect).toHaveBeenLastCalledWith("f2");
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("shows the list as rows with the same columns, a thumbnail and right-aligned size", () => {
    const onSelect = vi.fn();
    render(<LibraryListPanel {...base} compact items={[
      { codec: "H265", id: 5, imageUrl: "https://example.test/p.jpg", kind: "Film", reason: "HEVC/H.265 biedt een gerichte opslagkans", resolution: "2160p", score: 92, scoreBand: "critical", size: "21,5 GB", status: "non-av1", title: "Movie 01 (2020)" },
    ]} onSelect={onSelect} selectedId={null} />);
    const table = screen.getByRole("table", { name: "Films titels" });
    expect(within(table).getAllByRole("columnheader").map((header) => header.textContent)).toEqual(["Titel", "Codeckans", "Type", "Codec", "Resolutie", "Grootte"]);
    const button = within(table).getByRole("button", { name: /Movie 01/ });
    // The row's own reason is part of its name (Afwerking slice 2 review).
    expect(button).toHaveAccessibleName("Movie 01 (2020), Film, Codec H265, Niet-AV1, Resolutie 2160p, Grootte 21,5 GB, Codeckans 92, Kritiek, Reden: HEVC/H.265 biedt een gerichte opslagkans");
    // The score has a column of its own; the band is a Dutch word there too, never the raw value.
    const score = button.closest("tr")!.querySelectorAll("td")[1]!;
    expect(score).toHaveTextContent(/^92\s*Kritiek$/);
    expect(button.closest("tr")).not.toHaveTextContent("critical");
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(button.querySelector(".ds-poster--thumb img")).toHaveAttribute("src", "/api/artwork?variant=thumb&url=https%3A%2F%2Fexample.test%2Fp.jpg");
    // The row says why it is ranked here; the score stands in the column beside it.
    expect(button).toHaveTextContent("HEVC/H.265 biedt een gerichte opslagkans");
    const cells = within(button.closest("tr")!).getAllByRole("cell");
    expect(cells.slice(1).map((cell) => cell.textContent)).toEqual(["92 Kritiek", "Film", "H265", "2160p", "21,5 GB"]);
    expect(cells[5]).toHaveClass("ds-rows__cell--end");
    fireEvent.click(button);
    expect(onSelect).toHaveBeenCalledWith(5);
  });

  it("writes the counts of the shared reason in Dutch notation", () => {
    const reason = "H.264/AVC krijgt voorrang voor de grootste codecwinst";
    const items = Array.from({ length: 1001 }, (_, index) => ({ id: index, reason, status: "non-av1" as const, title: `Titel ${index}` }));
    render(<LibraryListPanel {...base} compact items={items} selectedId={null} />);
    expect(screen.getByText(/^Reden bij/)).toHaveTextContent(`Reden bij 1.001 van de 1.001 getoonde bestanden: ${reason}`);
  });

  it("shows the loading state as placeholders in the final layout with one announcement", () => {
    const { container } = render(<LibraryListPanel {...base} compact defaultView="posters" items={[]} loading selectedId={null} />);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("Bibliotheek laden...");
    expect(container.querySelector(".bib-grid[aria-busy=\"true\"]")).not.toBeNull();
    expect(container.querySelectorAll(".bib-grid .bib-skeleton-poster").length).toBeGreaterThanOrEqual(8);
    expect(screen.queryByText("Geen films")).not.toBeInTheDocument();
  });

  it("tells filters that match nothing from a library that was never synchronised", () => {
    const onResetFilters = vi.fn();
    const { rerender } = render(<LibraryListPanel {...base} emptyKind="filters" items={[]} onResetFilters={onResetFilters} selectedId={null} />);
    expect(screen.getByText("Geen titels voor deze filters")).toBeInTheDocument();
    expect(screen.getByText("Geen films")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Filters wissen" }));
    expect(onResetFilters).toHaveBeenCalledOnce();
    rerender(<LibraryListPanel {...base} emptyKind="unsynced" items={[]} onResetFilters={onResetFilters} selectedId={null} />);
    expect(screen.getByText("De bibliotheek is nog niet gesynchroniseerd")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Filters wissen" })).not.toBeInTheDocument();
    expect(screen.queryByText("Geen titels voor deze filters")).not.toBeInTheDocument();
    rerender(<LibraryListPanel {...base} emptyKind="none" items={[]} selectedId={null} />);
    expect(screen.getByText("Geen titels in deze bibliotheek")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("announces a failed load once at the list and offers a retry", () => {
    const onRetry = vi.fn();
    render(<LibraryListPanel {...base} emptyKind="filters" error="Cache niet bereikbaar" items={[]} onRetry={onRetry} selectedId={null} />);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent("Cache niet bereikbaar");
    expect(screen.queryByText("Geen titels voor deze filters")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Opnieuw" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("keeps the last results and marks them as stale when a refresh fails", () => {
    const onRetry = vi.fn();
    render(<LibraryListPanel {...base} error="Cache niet bereikbaar" items={ITEMS} onRetry={onRetry} selectedId={null} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Cache niet bereikbaar De laatste beschikbare resultaten blijven zichtbaar.");
    expect(screen.getByRole("button", { name: /First film/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Opnieuw" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("loads the next page on demand and not twice at once", () => {
    const onLoadMore = vi.fn();
    const { rerender } = render(<LibraryListPanel {...base} hasMore items={ITEMS} loadMoreLabel="Nog 25 laden" onLoadMore={onLoadMore} selectedId={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Nog 25 laden" }));
    expect(onLoadMore).toHaveBeenCalledOnce();
    rerender(<LibraryListPanel {...base} hasMore items={ITEMS} loadMoreLabel="Nog 25 laden" loadingMore onLoadMore={onLoadMore} selectedId={null} />);
    expect(screen.getByRole("button", { name: "Meer laden…" })).toBeDisabled();
  });

  it("keeps the previous results visible and dimmed while a new search is pending, and says so once", () => {
    const { rerender } = render(<LibraryListPanel {...base} items={ITEMS} selectedId={null} updating />);
    expect(screen.getByText("First film")).toBeInTheDocument();
    expect(screen.queryByText("Bibliotheek laden...")).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Films titels" })).toHaveClass("bib-browser--updating");
    expect(screen.getByRole("group", { name: "Films titels" })).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText("Bijwerken…")).toHaveAttribute("role", "status");
    rerender(<LibraryListPanel {...base} items={ITEMS} selectedId={null} />);
    expect(screen.queryByText("Bijwerken…")).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Films titels" })).not.toHaveClass("bib-browser--updating");
  });
});
