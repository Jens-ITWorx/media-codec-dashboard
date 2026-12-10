import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LibraryWorkspace } from "../components/LibraryWorkspace";
import { DEFAULT_FILTERS } from "../lib/dashboardDefaults";
import type { DashboardItem, MediaWorkspacePayload, SeriesLibraryItem, SeriesWorkspacePayload } from "../lib/types";

type Props = ComponentProps<typeof LibraryWorkspace>;

const FILMS: DashboardItem[] = [
  { codecNormalized: "h265", id: 1, mediaType: "movie", path: "/mnt/movies/arrival.mkv", posterUrl: "https://example.test/arrival.jpg", resolution: "2160p", sizeBytes: 21_500_000_000, source: "radarr", status: "non-av1", title: "Arrival" } as DashboardItem,
  { codecNormalized: "av1", id: 2, mediaType: "movie", path: "/mnt/movies/dune.mkv", resolution: "1080p", sizeBytes: 4_000_000_000, source: "radarr", status: "av1", title: "Dune" } as DashboardItem,
];

const ANDOR: SeriesLibraryItem = { av1Count: 18, backlogCount: 69, episodeCount: 87, id: "sonarr:1", items: [], latestImportedAt: null, status: "non-av1", title: "Andor", unknownCount: 0 };

const mediaState = (overrides: Partial<Props["filmsState"]> = {}): Props["filmsState"] => ({
  data: null, error: null, hasMore: false, loadMore: vi.fn(async () => undefined), loading: false, loadingMore: false,
  queryResolved: true, refresh: vi.fn(async () => undefined), refreshing: false, shell: null, ...overrides,
} as unknown as Props["filmsState"]);

const filmsData = (items: DashboardItem[], selected: DashboardItem | null = items[0] ?? null): MediaWorkspacePayload => ({
  activeItemId: selected?.id ?? null, items, page: { hasMore: false, limit: 100, offset: 0, returned: items.length, total: items.length },
  selectedItem: selected, totalCount: items.length, visibleCount: items.length,
} as unknown as MediaWorkspacePayload);

const seriesState = (overrides: Partial<Props["seriesState"]> = {}): Props["seriesState"] => ({
  data: null, detailError: null, detailLoading: false, error: null, hasMore: false, loadMore: vi.fn(async () => undefined), loading: false,
  loadingMore: false, queryResolved: true, refresh: vi.fn(async () => undefined), refreshing: false, shell: null, ...overrides,
} as unknown as Props["seriesState"]);

const seriesData = (selected: SeriesLibraryItem | null): SeriesWorkspacePayload => ({
  activeSeriesId: ANDOR.id, page: { hasMore: false, limit: 100, offset: 0, returned: 1, total: 1 }, selectedSeries: selected,
  series: [{ ...ANDOR }], totalCount: 1, visibleCount: 1,
} as unknown as SeriesWorkspacePayload);

function props(overrides: Partial<Props> = {}): Props {
  return {
    activeFilters: false,
    chosenItem: null,
    filmsState: mediaState({ data: filmsData(FILMS) }),
    filters: DEFAULT_FILTERS,
    isHydrating: false,
    isRefreshing: false,
    onFiltersChange: vi.fn(),
    onFollowRoute: vi.fn((event) => event.preventDefault()),
    onOpenQuality: vi.fn(),
    onResetFilters: vi.fn(),
    onRetry: vi.fn(),
    onSelectFilm: vi.fn(),
    onSelectPriority: vi.fn(),
    onSelectSeries: vi.fn(),
    prioritiesState: mediaState(),
    route: "films",
    routeHref: (route) => `/${route}?search=film`,
    selectedFilmId: 1,
    selectedPriorityId: null,
    selectedSeriesId: null,
    seriesState: seriesState(),
    shell: null,
    synced: true,
    ...overrides,
  };
}

const narrow = () => vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(max-width: 1180px)", media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.localStorage.clear(); });

describe("LibraryWorkspace", () => {
  it("only requests integrity data after the operator opens Bestandscontrole", async () => {
    await import("../components/LibraryIntegrityPanel");
    const fetcher = vi.fn().mockResolvedValue(Response.json({ scan: null, items: [], offset: 0, limit: 25 }));
    vi.stubGlobal("fetch", fetcher);
    render(<LibraryWorkspace {...props()} />);
    expect(fetcher.mock.calls.filter(([url]) => String(url).startsWith("/api/library-integrity"))).toHaveLength(0);
    const toggle = screen.getByRole("button", { name: "Bestandscontrole" });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByRole("button", { name: "Volledige controle starten" })).toBeVisible();
    expect(fetcher.mock.calls.filter(([url]) => String(url).startsWith("/api/library-integrity"))).toHaveLength(1);
  });
  it("puts the Films / Series switch in the filter row as real links that keep the filters", () => {
    const onFollowRoute = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(<LibraryWorkspace {...props({ onFollowRoute: onFollowRoute as unknown as Props["onFollowRoute"] })} />);
    const filterRow = screen.getByRole("region", { name: "Mediafilters" });
    const nav = within(filterRow).getByRole("navigation", { name: "Bibliotheek" });
    const films = within(nav).getByRole("link", { name: "Films" });
    const series = within(nav).getByRole("link", { name: "Series" });
    expect(films).toHaveAttribute("aria-current", "page");
    expect(series).not.toHaveAttribute("aria-current");
    expect(series).toHaveAttribute("href", "/series?search=film");
    // Afwerking slice 2: the third view of Bibliotheek, a real link to /priorities with the full name as accessible name.
    const savings = within(nav).getByRole("link", { name: "Grootste besparing" });
    expect(savings).toHaveTextContent("Besparing");
    expect(savings).toHaveAttribute("href", "/priorities?search=film");
    expect(savings).not.toHaveAttribute("aria-current");
    expect(within(nav).getAllByRole("link").map((link) => link.textContent)).toEqual(["Films", "Series", "Besparing"]);
    // Switch first, then the status choice.
    expect(nav.compareDocumentPosition(within(filterRow).getByRole("group", { name: "Codecstatus" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(series);
    expect(onFollowRoute).toHaveBeenCalledOnce();
    expect(onFollowRoute).toHaveBeenCalledWith(expect.anything(), "series");
  });

  it("shows /priorities as the Besparing view of Bibliotheek, with the same switch", () => {
    const onFollowRoute = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(<LibraryWorkspace {...props({ filmsState: mediaState(), onFollowRoute: onFollowRoute as unknown as Props["onFollowRoute"], prioritiesState: mediaState({ data: filmsData(FILMS) }), route: "priorities", selectedFilmId: null, selectedPriorityId: 1 })} />);
    const nav = screen.getByRole("navigation", { name: "Bibliotheek" });
    expect(within(nav).getByRole("link", { name: "Grootste besparing" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Films" })).not.toHaveAttribute("aria-current");
    expect(screen.queryByRole("navigation", { name: "Weergave kwaliteitsworkflow" })).not.toBeInTheDocument();
    expect(screen.queryByText("Codec-inventaris")).not.toBeInTheDocument();
    fireEvent.click(within(nav).getByRole("link", { name: "Films" }));
    expect(onFollowRoute).toHaveBeenCalledWith(expect.anything(), "films");
    // Codec chances open as a list, with the ranked files in rows.
    expect(screen.getByRole("table", { name: "Gerangschikte bestanden titels" })).toBeInTheDocument();
  });

  it("states the common reason of the Besparing view once and keeps a differing reason on its row", () => {
    const status = "Bekende niet-AV1-codec biedt een opslagkans";
    const common = "H.264/AVC krijgt voorrang voor de grootste codecwinst";
    const items = [
      { ...FILMS[0], id: 11, priorityReasons: [status, common, "Groot bestand boven 8 GB"], status: "non-av1", title: "Arrival" },
      { ...FILMS[0], id: 12, priorityReasons: [status, common], status: "non-av1", title: "Blade Runner" },
      { ...FILMS[0], id: 13, priorityReasons: [status, common], status: "non-av1", title: "Contact" },
      { ...FILMS[0], codecNormalized: "unknown", id: 14, priorityReasons: ["Codec vraagt handmatige controle", "Codec kon nog niet betrouwbaar worden herkend"], status: "unknown", title: "Dune" },
    ] as DashboardItem[];
    render(<LibraryWorkspace {...props({ filmsState: mediaState(), prioritiesState: mediaState({ data: filmsData(items) }), route: "priorities", selectedFilmId: null, selectedPriorityId: 11 })} />);
    const table = screen.getByRole("table", { name: "Gerangschikte bestanden titels" });
    // Once, above the list, with how many rows it covers; never under a title.
    // (The detail of the chosen file lists its own reasons; that is another region.)
    expect(within(screen.getByRole("region", { name: "Gerangschikte bestanden" })).getAllByText(common, { exact: false })).toHaveLength(1);
    expect(table).not.toHaveTextContent(common);
    expect(screen.getByText(/Reden bij 3 van de 4 getoonde bestanden:/)).toHaveTextContent(common);
    // A reason that only restates the Status column is never the row's reason.
    expect(table).not.toHaveTextContent(status);
    expect(table).not.toHaveTextContent("Codec vraagt handmatige controle");
    // The differing reason stays on its own row, as a tag.
    const dune = screen.getByRole("button", { name: /^Dune,/ });
    expect(within(dune).getByText("Codec kon nog niet betrouwbaar worden herkend")).toHaveClass("ds-tag");
  });

  it("shows no reason line when every reason only restates the status", () => {
    const status = "Bekende niet-AV1-codec biedt een opslagkans";
    const items = [
      { ...FILMS[0], id: 21, priorityReasons: [status], status: "non-av1", title: "Arrival" },
      { ...FILMS[0], id: 22, priorityReasons: [status], status: "non-av1", title: "Blade Runner" },
    ] as DashboardItem[];
    render(<LibraryWorkspace {...props({ filmsState: mediaState(), prioritiesState: mediaState({ data: filmsData(items) }), route: "priorities", selectedFilmId: null, selectedPriorityId: 21 })} />);
    expect(screen.queryByText(/^Reden bij/)).not.toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Gerangschikte bestanden titels" })).not.toHaveTextContent(status);
  });

  it("shows the detail beside the list on a wide screen and says when it was not chosen", () => {
    const onSelectFilm = vi.fn();
    const { rerender } = render(<LibraryWorkspace {...props({ onSelectFilm })} />);
    const detail = screen.getByLabelText("Mediadetails");
    expect(detail.closest(".bib-side")).not.toBeNull();
    expect(within(detail).getByRole("heading", { name: "Arrival" })).toBeInTheDocument();
    expect(screen.getByText(/Geen titel gekozen\. Dit is de eerste titel van deze selectie/)).toBeInTheDocument();
    for (const card of screen.getAllByRole("button", { name: /^(Arrival|Dune),/ })) expect(card).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Dune,/ }));
    expect(onSelectFilm).toHaveBeenCalledWith(2);
    // The real flow: the route state now holds the chosen film.
    rerender(<LibraryWorkspace {...props({ chosenItem: "films:2", onSelectFilm, selectedFilmId: 2 })} />);
    expect(within(screen.getByLabelText("Mediadetails")).getByRole("heading", { name: "Dune" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Dune,/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /^Arrival,/ })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText(/Geen titel gekozen/)).not.toBeInTheDocument();
    // A wide screen never opens the drawer.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not mark a choice that belongs to another route", () => {
    render(<LibraryWorkspace {...props({ chosenItem: "priorities:1" })} />);
    expect(screen.getByRole("button", { name: /^Arrival,/ })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText(/Geen titel gekozen/)).toBeInTheDocument();
  });

  it("opens the detail in the drawer on a narrow screen and returns focus to the card", () => {
    narrow();
    const onSelectFilm = vi.fn();
    const { rerender } = render(<LibraryWorkspace {...props({ onSelectFilm })} />);
    // Only the list; nothing was chosen, so no detail and no guarded action is on the page.
    expect(screen.queryByLabelText("Mediadetails")).not.toBeInTheDocument();
    // No "Tik op een titel" sentence: what a card does is self-evident (Afwerking slice 2 review).
    expect(screen.queryByText(/^Tik op een/)).not.toBeInTheDocument();

    const card = screen.getByRole("button", { name: /^Dune,/ });
    card.focus();
    fireEvent.click(card);
    expect(onSelectFilm).toHaveBeenCalledWith(2);
    rerender(<LibraryWorkspace {...props({ chosenItem: "films:2", onSelectFilm, selectedFilmId: 2 })} />);
    // The drawer is named after the title it shows.
    const dialog = screen.getByRole("dialog", { name: "Dune" });
    expect(screen.queryByRole("dialog", { name: "Details" })).not.toBeInTheDocument();
    expect(within(dialog).getByRole("heading", { name: "Dune" })).toBeInTheDocument();
    expect(within(dialog).queryByText(/Geen titel gekozen/)).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Sluiten" })).toHaveFocus();

    fireEvent.click(within(dialog).getByRole("button", { name: "Sluiten" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Dune,/ })).toHaveFocus();
  });

  it("closes the drawer when the chosen title drops out of the list instead of showing another title", () => {
    narrow();
    const { rerender } = render(<LibraryWorkspace {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: /^Dune,/ }));
    rerender(<LibraryWorkspace {...props({ chosenItem: "films:2", selectedFilmId: 2 })} />);
    expect(within(screen.getByRole("dialog")).getByRole("heading", { name: "Dune" })).toBeInTheDocument();

    // A poll returns the list without the chosen film; the selection falls back to the first title.
    const withoutDune = mediaState({ data: filmsData([FILMS[0]!]) });
    rerender(<LibraryWorkspace {...props({ chosenItem: "films:2", filmsState: withoutDune, selectedFilmId: 2 })} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Mediadetails")).not.toBeInTheDocument();
    rerender(<LibraryWorkspace {...props({ chosenItem: "films:2", filmsState: withoutDune, selectedFilmId: 1 })} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // It stays closed when the title comes back: the operator opens it again.
    rerender(<LibraryWorkspace {...props({ chosenItem: "films:2", selectedFilmId: 2 })} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Dune,/ })).toHaveAttribute("aria-pressed", "true");
  });

  it("selects with the arrow keys on a narrow screen without opening the drawer", () => {
    narrow();
    const onSelectFilm = vi.fn();
    render(<LibraryWorkspace {...props({ onSelectFilm })} />);
    const first = screen.getByRole("button", { name: /^Arrival,/ });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(onSelectFilm).toHaveBeenCalledWith(2);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows a failed series detail once, in the drawer, with a retry", () => {
    narrow();
    const onRetry = vi.fn();
    const state = seriesState({ data: seriesData(null), detailError: "Afleveringen niet bereikbaar" });
    render(<LibraryWorkspace {...props({ chosenItem: "series:sonarr:1", onRetry, route: "series", selectedFilmId: null, selectedSeriesId: "sonarr:1", seriesState: state })} />);
    fireEvent.click(screen.getByRole("button", { name: /^Andor,/ }));
    // No title is shown, so the drawer keeps its generic name.
    const dialog = screen.getByRole("dialog", { name: "Details" });
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Afleveringen niet bereikbaar");
    fireEvent.click(within(dialog).getByRole("button", { name: "Opnieuw" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("shows a failed series detail once beside the list on a wide screen", () => {
    const onRetry = vi.fn();
    const state = seriesState({ data: seriesData(null), detailError: "Afleveringen niet bereikbaar" });
    render(<LibraryWorkspace {...props({ chosenItem: "series:sonarr:1", onRetry, route: "series", selectedFilmId: null, selectedSeriesId: "sonarr:1", seriesState: state })} />);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert").closest(".bib-side")).not.toBeNull();
    fireEvent.click(within(screen.getByRole("alert").closest<HTMLElement>(".bib-side")!).getByRole("button", { name: "Opnieuw" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("shows the series detail with its AV1 share on the card", () => {
    render(<LibraryWorkspace {...props({ route: "series", selectedFilmId: null, seriesState: seriesState({ data: seriesData(ANDOR) }) })} />);
    const card = screen.getByRole("button", { name: /^Andor,/ });
    expect(card.querySelector<HTMLElement>(".bib-share > span")!.style.width).toBe("21%");
    expect(card.querySelector(".bib-card__line")).toHaveTextContent(/^18 van 87 AV1$/);
    expect(within(screen.getByLabelText("Seriedetails")).getByRole("heading", { name: "Andor" })).toBeInTheDocument();
    expect(screen.getByText(/Geen titel gekozen/)).toBeInTheDocument();
  });

  it("names the columns of the series list after the counters of a series", () => {
    window.localStorage.setItem("media-fidelity:library-view", "list");
    render(<LibraryWorkspace {...props({ route: "series", selectedFilmId: null, seriesState: seriesState({ data: seriesData(ANDOR) }) })} />);
    const table = screen.getByRole("table", { name: "Seriebibliotheek titels" });
    expect(within(table).getAllByRole("columnheader").map((header) => header.textContent)).toEqual(["Titel", "Type", "AV1", "Status", "Niet-AV1", "Afleveringen"]);
  });

  it("says in Dutch that the codec inventory has nothing for the active filters", () => {
    render(<LibraryWorkspace {...props({ activeFilters: true, prioritiesState: mediaState({ data: filmsData([]) }), route: "priorities", selectedFilmId: null })} />);
    expect(screen.getByText("Geen niet-AV1-bestanden of bestanden met een onbekende codec gevonden met de actieve filters.")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/non-AV1/i);
  });

  it("tells empty filters from a library that never synchronised and from an error", () => {
    const onResetFilters = vi.fn();
    const onRetry = vi.fn();
    const empty = mediaState({ data: filmsData([]) });
    const { rerender } = render(<LibraryWorkspace {...props({ activeFilters: true, filmsState: empty, onResetFilters, selectedFilmId: null })} />);
    const list = screen.getByRole("region", { name: "Filmbibliotheek" });
    expect(within(list).getByText("Geen titels voor deze filters")).toBeInTheDocument();
    fireEvent.click(within(list).getByRole("button", { name: "Filters wissen" }));
    expect(onResetFilters).toHaveBeenCalledOnce();
    rerender(<LibraryWorkspace {...props({ filmsState: empty, selectedFilmId: null, synced: false })} />);
    expect(screen.getByText("De bibliotheek is nog niet gesynchroniseerd")).toBeInTheDocument();
    rerender(<LibraryWorkspace {...props({ filmsState: mediaState({ error: "Cache niet bereikbaar" }), onRetry, selectedFilmId: null })} />);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent("Cache niet bereikbaar");
    fireEvent.click(screen.getByRole("button", { name: "Opnieuw" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("shows poster placeholders while the first page loads", () => {
    const { container } = render(<LibraryWorkspace {...props({ filmsState: mediaState({ loading: true }), isHydrating: true, selectedFilmId: null })} />);
    expect(screen.getByText("Bibliotheek laden...")).toBeInTheDocument();
    expect(container.querySelectorAll(".bib-skeleton-poster").length).toBeGreaterThanOrEqual(8);
    expect(screen.queryByText(/Geen titels/)).not.toBeInTheDocument();
  });
});
