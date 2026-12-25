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
    onViewChange: vi.fn(),
    prioritiesState: mediaState(),
    route: "films",
    routeHref: (route) => `/${route}?search=film`,
    selectedFilmId: 1,
    selectedPriorityId: null,
    selectedSeriesId: null,
    seriesState: seriesState(),
    shell: null,
    storedView: null,
    synced: true,
    ...overrides,
  };
}

/** The covers view: the poster grid; a chosen title opens in the same block under the list as on the shelves. */
const covers = { storedView: "covers" } as const;

const narrow = () => vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(max-width: 780px)", media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));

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
    // Hybride v3: the third tab of Bibliotheek reads "Besparing", a real link to /priorities with the full name as
    // accessible name.
    const savings = screen.getByRole("link", { name: "Grootste besparing" });
    expect(savings).toHaveTextContent(/^Besparing$/);
    expect(savings).toHaveAttribute("href", "/priorities?search=film");
    expect(savings).not.toHaveAttribute("aria-current");
    expect(within(nav).getAllByRole("link").map((link) => link.textContent)).toEqual(["Films", "Series", "Besparing", "De wand"]);
    // Switch first, then the status choice.
    expect(nav.compareDocumentPosition(within(filterRow).getByRole("group", { name: "Codecstatus" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(series);
    expect(onFollowRoute).toHaveBeenCalledOnce();
    expect(onFollowRoute).toHaveBeenCalledWith(expect.anything(), "series");
  });

  it("shows /priorities as the Besparing view of Bibliotheek, with the same switch", () => {
    const onFollowRoute = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(<LibraryWorkspace {...props({ filmsState: mediaState(), onFollowRoute: onFollowRoute as unknown as Props["onFollowRoute"], prioritiesState: mediaState({ data: filmsData(FILMS) }), route: "priorities", selectedFilmId: null, selectedPriorityId: 1, storedView: "list" })} />);
    const nav = screen.getByRole("navigation", { name: "Bibliotheek" });
    expect(screen.getByRole("link", { name: "Grootste besparing" })).toHaveAttribute("aria-current", "page");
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
    render(<LibraryWorkspace {...props({ filmsState: mediaState(), prioritiesState: mediaState({ data: filmsData(items) }), route: "priorities", selectedFilmId: null, selectedPriorityId: 11, storedView: "list" })} />);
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
    render(<LibraryWorkspace {...props({ filmsState: mediaState(), prioritiesState: mediaState({ data: filmsData(items) }), route: "priorities", selectedFilmId: null, selectedPriorityId: 21, storedView: "list" })} />);
    expect(screen.queryByText(/^Reden bij/)).not.toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Gerangschikte bestanden titels" })).not.toHaveTextContent(status);
  });

  it("keeps the first title unselected until chosen and returns focus from the block", () => {
    const onSelectFilm = vi.fn();
    const { rerender } = render(<LibraryWorkspace {...props({ onSelectFilm })} />);
    expect(screen.queryByLabelText("Mediadetails")).not.toBeInTheDocument();
    for (const card of screen.getAllByRole("button", { name: /^(Arrival|Dune),/ })) expect(card).toHaveAttribute("aria-pressed", "false");
    const card = screen.getByRole("button", { name: /^Dune,/ });
    fireEvent.click(card);
    expect(onSelectFilm).toHaveBeenCalledWith(2);
    rerender(<LibraryWorkspace {...props({ chosenItem: "films:2", onSelectFilm, selectedFilmId: 2 })} />);
    expect(within(screen.getByLabelText("Mediadetails")).getByRole("heading", { name: "Dune" })).toBeInTheDocument();
    expect(card).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /^Arrival,/ })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByLabelText("Mediadetails")).not.toBeInTheDocument();
    expect(card).toHaveFocus();
  });

  it("does not mark a choice that belongs to another route", () => {
    render(<LibraryWorkspace {...props({ chosenItem: "priorities:1" })} />);
    expect(screen.getByRole("button", { name: /^Arrival,/ })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByLabelText("Mediadetails")).not.toBeInTheDocument();
  });

  it("never lists a fully AV1 series under Nog om te zetten", () => {
    const allAv1 = { ...ANDOR, av1Count: 87, backlogCount: 0 };
    const filtered = { ...seriesData(allAv1), series: [allAv1] };
    render(<LibraryWorkspace {...props({ activeFilters: true, filters: { ...DEFAULT_FILTERS, status: "non-av1" }, route: "series", seriesState: seriesState({ data: filtered }) })} />);
    expect(screen.queryByRole("button", { name: /^Andor,/ })).toBeNull();
    expect(screen.getByText("Alles in deze weergave is al AV1.")).toBeInTheDocument();
  });

  it("opens the detail in the block under the covers on a narrow screen and returns focus to the card", () => {
    narrow();
    const onSelectFilm = vi.fn();
    const { rerender } = render(<LibraryWorkspace {...props({ ...covers, onSelectFilm })} />);
    // Only the list; nothing was chosen, so no detail and no guarded action is on the page.
    expect(screen.queryByLabelText("Mediadetails")).not.toBeInTheDocument();
    // No "Tik op een titel" sentence: what a card does is self-evident (Afwerking slice 2 review).
    expect(screen.queryByText(/^Tik op een/)).not.toBeInTheDocument();

    const card = screen.getByRole("button", { name: /^Dune,/ });
    card.focus();
    fireEvent.click(card);
    expect(onSelectFilm).toHaveBeenCalledWith(2);
    rerender(<LibraryWorkspace {...props({ ...covers, chosenItem: "films:2", onSelectFilm, selectedFilmId: 2 })} />);
    // De plank: in place, in the block under the list, never in a dialog; focus stays on the card.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const block = screen.getByRole("region", { name: "Gekozen titel" });
    expect(block).toHaveClass("bib-pick--open");
    expect(within(block).getByRole("heading", { name: "Dune" })).toBeInTheDocument();
    expect(within(block).queryByText(/Geen titel gekozen/)).not.toBeInTheDocument();
    expect(card).toHaveFocus();

    fireEvent.click(within(block).getByRole("button", { name: "Sluiten" }));
    expect(screen.queryByRole("region", { name: "Gekozen titel" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Dune,/ })).toHaveFocus();
    // Escape from the block returns to the card as well.
    fireEvent.click(screen.getByRole("button", { name: /^Arrival,/ }));
    rerender(<LibraryWorkspace {...props({ ...covers, chosenItem: "films:1", onSelectFilm, selectedFilmId: 1 })} />);
    within(screen.getByRole("region", { name: "Gekozen titel" })).getByRole("button", { name: "Sluiten" }).focus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Gekozen titel" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Arrival,/ })).toHaveFocus();
  });

  it("closes the block when the chosen title drops out of the list instead of showing another title", () => {
    narrow();
    const pick = () => screen.queryByRole("region", { name: "Gekozen titel" });
    const { rerender } = render(<LibraryWorkspace {...props(covers)} />);
    fireEvent.click(screen.getByRole("button", { name: /^Dune,/ }));
    rerender(<LibraryWorkspace {...props({ ...covers, chosenItem: "films:2", selectedFilmId: 2 })} />);
    expect(within(pick()!).getByRole("heading", { name: "Dune" })).toBeInTheDocument();

    // A poll returns the list without the chosen film; the selection falls back to the first title.
    const withoutDune = mediaState({ data: filmsData([FILMS[0]!]) });
    rerender(<LibraryWorkspace {...props({ ...covers, chosenItem: "films:2", filmsState: withoutDune, selectedFilmId: 2 })} />);
    expect(pick()).toBeNull();
    expect(screen.queryByLabelText("Mediadetails")).not.toBeInTheDocument();
    rerender(<LibraryWorkspace {...props({ ...covers, chosenItem: "films:2", filmsState: withoutDune, selectedFilmId: 1 })} />);
    expect(pick()).toBeNull();

    // It stays closed when the title comes back: the operator opens it again.
    rerender(<LibraryWorkspace {...props({ ...covers, chosenItem: "films:2", selectedFilmId: 2 })} />);
    expect(pick()).toBeNull();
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

  it("shows a failed series detail once, in the block, with a retry on a narrow screen", () => {
    narrow();
    const onRetry = vi.fn();
    const state = seriesState({ data: seriesData(null), detailError: "Afleveringen niet bereikbaar" });
    render(<LibraryWorkspace {...props({ chosenItem: "series:sonarr:1", onRetry, route: "series", selectedFilmId: null, selectedSeriesId: "sonarr:1", seriesState: state })} />);
    fireEvent.click(screen.getByRole("button", { name: /^Andor,/ }));
    const dialog = screen.getByRole("region", { name: "Gekozen titel" });
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Afleveringen niet bereikbaar");
    fireEvent.click(within(dialog).getByRole("button", { name: "Opnieuw" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("shows a failed series detail once under the list on a wide screen", () => {
    const onRetry = vi.fn();
    const state = seriesState({ data: seriesData(null), detailError: "Afleveringen niet bereikbaar" });
    render(<LibraryWorkspace {...props({ chosenItem: "series:sonarr:1", onRetry, route: "series", selectedFilmId: null, selectedSeriesId: "sonarr:1", seriesState: state })} />);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert").closest(".bib-pick--open")).not.toBeNull();
    fireEvent.click(within(screen.getByRole("alert").closest<HTMLElement>(".bib-pick")!).getByRole("button", { name: "Opnieuw" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("shows the series detail with its AV1 share on the card", () => {
    render(<LibraryWorkspace {...props({ route: "series", selectedFilmId: null, seriesState: seriesState({ data: seriesData(ANDOR) }) })} />);
    const card = screen.getByRole("button", { name: /^Andor,/ });
    expect(parseFloat(card.querySelector<HTMLElement>(".bib-share > span")!.style.width)).toBeCloseTo(100 * 18 / 87);
    expect(card.querySelector(".bib-card__line")).toHaveTextContent(/^18 van 87 AV1$/);
    expect(screen.queryByLabelText("Seriedetails")).toBeNull();
  });

  it("names the columns of the series list after the counters of a series", () => {
    render(<LibraryWorkspace {...props({ route: "series", selectedFilmId: null, seriesState: seriesState({ data: seriesData(ANDOR) }), storedView: "list" })} />);
    const table = screen.getByRole("table", { name: "Seriebibliotheek titels" });
    expect(within(table).getAllByRole("columnheader").map((header) => header.textContent)).toEqual(["Titel", "Type", "AV1", "Niet-AV1", "Afleveringen"]);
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

  it("shows empty shelves while the first page loads, and poster placeholders in the covers view", () => {
    const { container, rerender } = render(<LibraryWorkspace {...props({ filmsState: mediaState({ loading: true }), isHydrating: true, selectedFilmId: null, storedView: "size" })} />);
    expect(screen.getByText("Bibliotheek laden...")).toBeInTheDocument();
    expect(container.querySelectorAll(".bib-skeleton-shelf").length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText(/Geen titels/)).not.toBeInTheDocument();
    rerender(<LibraryWorkspace {...props({ ...covers, filmsState: mediaState({ loading: true }), isHydrating: true, selectedFilmId: null })} />);
    expect(container.querySelectorAll(".bib-skeleton-poster").length).toBeGreaterThanOrEqual(8);
  });

  describe("De plank", () => {
    const shelfProps = (overrides?: Partial<Parameters<typeof props>[0]>) => props({ storedView: "size", ...overrides });
    const many = (count: number, offset = 0): DashboardItem[] => Array.from({ length: count }, (_, index) => ({
      ...FILMS[0]!, id: offset + index + 1, sizeBytes: (200 - offset - index) * 1e9, title: `Film ${offset + index + 1}`,
    }) as DashboardItem);
    const wide = (width: number) => vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("bib-shelves") ? width : 0;
    });
    afterEach(() => vi.restoreAllMocks());

    it("offers Covers, Lijst, Op grootte and Op titel for films, with Covers as the default", () => {
      const onViewChange = vi.fn();
      const onFiltersChange = vi.fn();
      const { rerender } = render(<LibraryWorkspace {...props({ onFiltersChange, onViewChange })} />);
      const views = screen.getByRole("group", { name: "Bibliotheekweergave" });
      expect(within(views).getAllByRole("button").map((button) => button.textContent)).toEqual(["Covers", "Lijst", "Op grootte", "Op titel"]);
      expect(within(views).getByRole("button", { name: "Covers" })).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(within(views).getByRole("button", { name: "Op titel" }));
      expect(onViewChange).toHaveBeenCalledWith("title");
      // The view decides the order: the sort the view asks for goes to the server (App, withViewSort), not into the filters.
      expect(onFiltersChange).not.toHaveBeenCalled();
      // A sort the operator chose is let go, so the shelves follow the view they asked for.
      rerender(<LibraryWorkspace {...props({ filters: { ...DEFAULT_FILTERS, direction: "desc", sort: "updated" }, onFiltersChange, onViewChange })} />);
      fireEvent.click(screen.getByRole("button", { name: "Op titel" }));
      expect(onFiltersChange).toHaveBeenCalledWith({ ...DEFAULT_FILTERS, direction: "asc", sort: "default" });
      rerender(<LibraryWorkspace {...props({ onViewChange, storedView: "posters" })} />);
      expect(screen.getByRole("button", { name: "Covers" })).toHaveAttribute("aria-pressed", "true");
    });

    it("puts 100 films at 1360 px on 4 shelves, each with its range, and adds shelves for Meer laden", () => {
      wide(1360);
      const first = many(100);
      const page = (items: DashboardItem[], hasMore: boolean) => mediaState({ data: { ...filmsData(items, null), page: { hasMore, limit: 100, offset: 0, returned: items.length, total: 130 }, totalCount: 130, visibleCount: 130 } as MediaWorkspacePayload, hasMore });
      const onLoadMore = vi.fn(async () => undefined);
      const { container, rerender } = render(<LibraryWorkspace {...shelfProps({ filmsState: { ...page(first, true), loadMore: onLoadMore }, selectedFilmId: null })} />);
      const shelves = () => screen.getAllByRole("group", { name: /^Plank \d+/ });
      expect(shelves()).toHaveLength(4);
      expect(shelves().map((shelf) => within(shelf).getAllByRole("button").length)).toEqual([30, 30, 30, 10]);
      expect(shelves()[0]).toHaveAccessibleName("Plank 1: 200 GB tot 171 GB per film");
      expect(container.querySelector(".bib-shelf")).toHaveTextContent("200 GB tot 171 GB per film");
      const before = shelves().map((shelf) => within(shelf).getAllByRole("button").map((button) => button.getAttribute("aria-label")));
      fireEvent.click(screen.getByRole("button", { name: /laden/ }));
      expect(onLoadMore).toHaveBeenCalledOnce();
      rerender(<LibraryWorkspace {...shelfProps({ filmsState: page([...first, ...many(30, 100)], false), selectedFilmId: null })} />);
      expect(shelves()).toHaveLength(5);
      expect(shelves().slice(0, 4).map((shelf) => within(shelf).getAllByRole("button").map((button) => button.getAttribute("aria-label")))).toEqual(before);
    });

    it("dims a film that is AV1 already and names its codec", () => {
      render(<LibraryWorkspace {...shelfProps({ selectedFilmId: null })} />);
      expect(screen.getByRole("button", { name: "Dune, 4 GB, al AV1" })).toHaveClass("ds-spine--dimmed");
      expect(screen.getByRole("button", { name: "Arrival, 21,5 GB, HEVC" })).not.toHaveClass("ds-spine--dimmed");
    });

    it("fills the block under the shelves with the chosen title; Escape in the block empties it and focuses the spine", () => {
      const onSelectFilm = vi.fn();
      const { rerender } = render(<LibraryWorkspace {...shelfProps({ onSelectFilm, selectedFilmId: null })} />);
      // Open, the block moves into the flow under the chosen shelf (a new element there): always look it up anew.
      const block = () => screen.getByRole("region", { name: "Gekozen titel" });
      expect(block()).toHaveTextContent("Kies een rug om het bestand te bekijken.");
      // Empty, the block is part of the flow after the shelves.
      expect(block()).toHaveClass("bib-pick");
      expect(block()).not.toHaveClass("bib-pick--open");
      expect(within(block()).queryByLabelText("Mediadetails")).toBeNull();
      const spine = screen.getByRole("button", { name: /^Dune,/ });
      fireEvent.click(spine);
      expect(onSelectFilm).toHaveBeenCalledWith(2);
      rerender(<LibraryWorkspace {...shelfProps({ chosenItem: "films:2", onSelectFilm, selectedFilmId: 2 })} />);
      // The full detail opens in the same place on the page, never in a dialog or beside the page.
      expect(within(block()).getByRole("heading", { name: "Dune" })).toBeInTheDocument();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(block()).toHaveClass("bib-pick--open", "bib-pick--under");
      expect(spine).toHaveAttribute("aria-pressed", "true");
      const close = within(block()).getByRole("button", { name: "Sluiten" });
      close.focus();
      fireEvent.keyDown(close, { key: "Escape" });
      expect(within(block()).queryByLabelText("Mediadetails")).toBeNull();
      expect(block()).toHaveTextContent("Kies een rug om het bestand te bekijken.");
      expect(spine).toHaveAttribute("aria-pressed", "false");
      expect(block()).not.toHaveClass("bib-pick--open");
      expect(spine).toHaveFocus();
      // Choosing it again opens it again.
      fireEvent.click(spine);
      expect(within(block()).getByRole("heading", { name: "Dune" })).toBeInTheDocument();
      // Clicking the chosen spine again lets go too.
      fireEvent.click(spine);
      expect(within(block()).queryByLabelText("Mediadetails")).toBeNull();
    });

    it("scrolls the opened block into view without a jump, and without motion when reduced motion is asked", () => {
      const scroll = vi.fn();
      Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: scroll, writable: true });
      try {
        for (const [motion, behavior] of [["full", "smooth"], ["reduced", "auto"]] as const) {
          document.documentElement.dataset.motion = motion;
          scroll.mockClear();
          const { rerender, unmount } = render(<LibraryWorkspace {...shelfProps({ selectedFilmId: null })} />);
          expect(scroll).not.toHaveBeenCalled();
          fireEvent.click(screen.getByRole("button", { name: /^Dune,/ }));
          rerender(<LibraryWorkspace {...shelfProps({ chosenItem: "films:2", selectedFilmId: 2 })} />);
          expect(scroll).toHaveBeenCalledWith({ behavior, block: "nearest" });
          expect(scroll.mock.contexts.at(-1)).toBe(screen.getByRole("region", { name: "Gekozen titel" }));
          unmount();
        }
      } finally {
        delete document.documentElement.dataset.motion;
        delete (Element.prototype as Partial<Element>).scrollIntoView;
      }
    });

    it("lets Escape on a chosen spine empty the block", () => {
      const { rerender } = render(<LibraryWorkspace {...shelfProps({ selectedFilmId: null })} />);
      const spine = screen.getByRole("button", { name: /^Dune,/ });
      fireEvent.click(spine);
      rerender(<LibraryWorkspace {...shelfProps({ chosenItem: "films:2", selectedFilmId: 2 })} />);
      spine.focus();
      fireEvent.keyDown(spine, { key: "Escape" });
      expect(screen.queryByLabelText("Mediadetails")).toBeNull();
      expect(spine).toHaveFocus();
    });

    it("opens the chosen title in the flow right under its own shelf, above the next shelf, never over it", () => {
      wide(1360);
      const films = many(100);
      const state = mediaState({ data: filmsData(films, films[34]!) });
      render(<LibraryWorkspace {...shelfProps({ chosenItem: "films:35", filmsState: state, selectedFilmId: 35 })} />);
      const shelves = screen.getAllByRole("group", { name: /^Plank \d+/ });
      const block = screen.getByRole("region", { name: "Gekozen titel" });
      expect(within(block).getByRole("heading", { name: "Film 35" })).toBeInTheDocument();
      // Film 35 stands on the second shelf: the block follows that shelf and comes before the third one.
      expect(within(shelves[1]!).getByRole("button", { name: /^Film 35,/ })).toHaveAttribute("aria-pressed", "true");
      expect(block.previousElementSibling).toBe(shelves[1]!.closest(".bib-shelf"));
      expect(block.nextElementSibling).toBe(shelves[2]!.closest(".bib-shelf"));
      // In the flow: it does not stick over the shelves below and has no scrollbar of its own.
      expect(block).toHaveClass("bib-pick--open", "bib-pick--under");
      expect(block).not.toHaveClass("bib-pick--stick");
    });

    it("gives the covers the whole width until a title is chosen, and keeps the chosen cover where it was", () => {
      wide(1360);
      const state = mediaState({ data: filmsData(FILMS) });
      const { container, rerender } = render(<div className="dashboard"><LibraryWorkspace {...props({ filmsState: state, route: "films", selectedFilmId: null })} /></div>);
      expect(container.querySelector(".bib-main")!.children).toHaveLength(1);
      const scrollBy = vi.fn();
      container.querySelector<HTMLElement>(".dashboard")!.scrollBy = scrollBy as never;
      const cover = screen.getByRole("button", { name: /Dune/ });
      // Beside the opened title the covers stand in fewer columns: this one moves from 400 to 900 px.
      vi.spyOn(cover, "getBoundingClientRect").mockImplementation(() => ({ top: container.querySelector(".bib-pick--stick") ? 900 : 400 }) as DOMRect);
      fireEvent.click(cover);
      rerender(<div className="dashboard"><LibraryWorkspace {...props({ chosenItem: "films:2", filmsState: state, route: "films", selectedFilmId: 2 })} /></div>);
      expect(container.querySelector(".bib-pick--stick")).not.toBeNull();
      expect(scrollBy).toHaveBeenCalledExactlyOnceWith(0, 500);
      fireEvent.click(screen.getByRole("button", { name: "Sluiten" }));
      expect(scrollBy).toHaveBeenLastCalledWith(0, -500);
    });

    it("offers a series only Covers and Lijst and says why there are no shelves", () => {
      render(<LibraryWorkspace {...props({ route: "series", selectedFilmId: null, seriesState: seriesState({ data: seriesData(ANDOR) }), storedView: "size" })} />);
      const views = screen.getByRole("group", { name: "Bibliotheekweergave" });
      expect(within(views).getAllByRole("button").map((button) => button.textContent)).toEqual(["Covers", "Lijst"]);
      expect(within(views).getByRole("button", { name: "Covers" })).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByText("De grootte per serie is niet bekend. Open een serie voor de planken per seizoen.")).toBeInTheDocument();
      expect(screen.queryByRole("group", { name: /^Plank/ })).toBeNull();
    });

    it("keeps Bestandscontrole, the filters and the stale state next to the shelves", () => {
      render(<LibraryWorkspace {...shelfProps({ filmsState: mediaState({ data: filmsData(FILMS), error: "Cache niet bereikbaar" }), selectedFilmId: null })} />);
      expect(screen.getByRole("button", { name: "Bestandscontrole" })).toBeInTheDocument();
      expect(screen.getByRole("region", { name: "Mediafilters" })).toBeInTheDocument();
      expect(screen.getByText("Cache niet bereikbaar De laatste beschikbare resultaten blijven zichtbaar.")).toBeInTheDocument();
      expect(screen.getByRole("group", { name: /^Plank 1/ })).toBeInTheDocument();
    });
  });
});
