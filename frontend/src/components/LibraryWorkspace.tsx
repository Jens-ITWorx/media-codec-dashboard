import { lazy, Suspense, useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { ChevronDown } from "lucide-react";

import type { useMediaWorkspace } from "../hooks/useMediaWorkspace";
import type { useSeriesWorkspace } from "../hooks/useSeriesWorkspace";
import { buildLoadMoreLabel, buildPageMetaCopy, isSeriesLibraryItem } from "../lib/dashboardPresentation";
import { emptyKind, filmCards, priorityCards, seriesCards } from "../lib/libraryRegiePresentation";
import type { DashboardFilters, DashboardRoute, DashboardShellSnapshot } from "../lib/types";
import { DialogDrawer } from "./DialogDrawer";
import { FilterBar } from "./FilterBar";
import { LibraryListPanel } from "./LibraryListPanel";
import { MediaDetail } from "./MediaDetail";
import { SeriesDetail } from "./SeriesDetail";
import "./LibraryWorkspace.css";
import "./LibraryWorkspaceRegie.css";
import "./LibraryIntegrityPanel.css";

const LibraryIntegrityPanel = lazy(() => import("./LibraryIntegrityPanel"));

export type LibraryRoute = "series" | "films" | "priorities";

/** Two columns only from 1181 px; below that the detail opens in the drawer. */
const COMPACT_QUERY = "(max-width: 1180px)";

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window.matchMedia === "function" && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);
  return matches;
}

/**
 * The browsable library (Regiekamer spec 6.2). Films, Series and Grootste besparing (/priorities,
 * Afwerking slice 2) are three views and three routes with their own data; they share this one
 * layout: filter row with the view switch, then the poster grid or list, with the detail beside it or in the drawer.
 */
export function LibraryWorkspace({
  activeFilters,
  chosenItem,
  filmsState,
  filters,
  isHydrating,
  isRefreshing,
  onFiltersChange,
  onFollowRoute,
  onOpenQuality,
  onResetFilters,
  onRetry,
  onSelectFilm,
  onSelectPriority,
  onSelectSeries,
  prioritiesState,
  route,
  routeHref,
  selectedFilmId,
  selectedPriorityId,
  selectedSeriesId,
  seriesState,
  shell,
  synced,
}: {
  activeFilters: boolean;
  /** `route:id` of the title the operator (or a search result) chose; null when the detail is only the default first title. */
  chosenItem: string | null;
  filmsState: ReturnType<typeof useMediaWorkspace>;
  filters: DashboardFilters;
  isHydrating: boolean;
  isRefreshing: boolean;
  onFiltersChange: (filters: DashboardFilters) => void;
  onFollowRoute: (event: MouseEvent<HTMLAnchorElement>, destination: DashboardRoute) => void;
  onOpenQuality: () => void;
  onResetFilters: () => void;
  onRetry: () => void;
  onSelectFilm: (id: number) => void;
  onSelectPriority: (id: number) => void;
  onSelectSeries: (id: string) => void;
  prioritiesState: ReturnType<typeof useMediaWorkspace>;
  route: LibraryRoute;
  routeHref: (route: DashboardRoute) => string;
  selectedFilmId: number | null;
  selectedPriorityId: number | null;
  selectedSeriesId: string | null;
  seriesState: ReturnType<typeof useSeriesWorkspace>;
  shell: DashboardShellSnapshot | null;
  /** Whether the library has ever synchronised; decides what an empty list means. */
  synced: boolean;
}) {
  // On a narrow screen the detail only opens when the operator asked for a title.
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [integrityOpen, setIntegrityOpen] = useState(false);
  const triggerRef = useRef<HTMLElement | null>(null);
  const compact = useMediaQuery(COMPACT_QUERY);
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);
  // The drawer belongs to one route and to a narrow screen: it never survives a route change or a resize.
  useEffect(() => {
    setDrawerOpen(false);
  }, [compact, route]);

  const filmItems = filmsState.data?.items ?? [];
  // While a new query is pending the list keeps the previous results (dimmed); the detail only ever uses current data.
  const filmListItems = filmsState.data?.items ?? filmsState.previousData?.items ?? [];
  const priorityListItems = prioritiesState.data?.items ?? prioritiesState.previousData?.items ?? [];
  const seriesListEntries = seriesState.data?.series ?? seriesState.previousData?.series ?? [];
  const filmTotalCount = filmsState.data?.totalCount ?? (shell?.libraryCounts.films ?? 0);
  const filmVisibleCount = (filmsState.data ?? filmsState.previousData)?.visibleCount ?? 0;
  const priorityItems = prioritiesState.data?.items ?? [];
  const priorityTotalCount = prioritiesState.data?.totalCount ?? (shell?.libraryCounts.priorities ?? 0);
  const priorityVisibleCount = (prioritiesState.data ?? prioritiesState.previousData)?.visibleCount ?? 0;
  const selectedFilm = filmItems.find((item) => item.id === selectedFilmId) ?? filmsState.data?.selectedItem ?? null;
  const selectedPriority = priorityItems.find((item) => item.id === selectedPriorityId) ?? prioritiesState.data?.selectedItem ?? null;
  const selectedSeriesCandidate = seriesState.data?.selectedSeries ?? null;
  const selectedSeries = isSeriesLibraryItem(selectedSeriesCandidate) ? selectedSeriesCandidate : null;
  const seriesTotalCount = seriesState.data?.totalCount ?? (shell?.libraryCounts.series ?? 0);
  const seriesVisibleCount = (seriesState.data ?? seriesState.previousData)?.visibleCount ?? 0;

  // What the detail shows: the same ids as before this slice.
  const shownId = route === "series"
    ? selectedSeriesId ?? seriesState.data?.activeSeriesId ?? null
    : route === "films" ? selectedFilm?.id ?? null : selectedPriority?.id ?? null;
  // The detail holds a guarded queue decision: only a title the operator chose is marked as chosen.
  const chosen = shownId !== null && chosenItem === `${route}:${shownId}`;
  const empty = emptyKind({ hasFilters: activeFilters, synced });
  // A poll can drop the chosen title from the list; the selection then falls back to the first title.
  // The drawer never shows a title (and its queue decision) the operator did not choose: it closes and stays closed.
  useEffect(() => {
    if (!chosen) setDrawerOpen(false);
  }, [chosen]);

  function openDetail(trigger: HTMLElement | null) {
    triggerRef.current = trigger;
    setDrawerOpen(compact);
  }

  const listCommon = {
    compact: true,
    emptyKind: empty,
    loading: isHydrating,
    onActivate: openDetail,
    onResetFilters,
    onRetry,
    selectedId: chosen ? shownId : null,
  } as const;

  const list = route === "series" ? (
    <LibraryListPanel
      {...listCommon}
      columnLabels={{ codec: "AV1", resolution: "Niet-AV1", size: "Afleveringen" }}
      defaultView="posters"
      rememberView
      emptyMessage="Geen series gevonden met de actieve filters."
      error={seriesState.error}
      hasMore={seriesState.hasMore}
      items={seriesCards(seriesListEntries)}
      loadMoreLabel={buildLoadMoreLabel(seriesListEntries.length, seriesVisibleCount)}
      loadingMore={seriesState.loadingMore}
      meta={isHydrating ? "Series laden…" : buildPageMetaCopy("series", seriesListEntries.length, seriesVisibleCount, seriesTotalCount, (seriesState.data ?? seriesState.previousData)?.page.limit)}
      onLoadMore={() => void seriesState.loadMore()}
      onSelect={(id) => onSelectSeries(String(id))}
      title="Seriebibliotheek"
      updating={seriesState.updating}
    />
  ) : route === "films" ? (
    <LibraryListPanel
      {...listCommon}
      defaultView="posters"
      rememberView
      emptyMessage="Geen films gevonden met de actieve filters."
      error={filmsState.error}
      hasMore={filmsState.hasMore}
      items={filmCards(filmListItems)}
      loadMoreLabel={buildLoadMoreLabel(filmListItems.length, filmVisibleCount)}
      loadingMore={filmsState.loadingMore}
      meta={isHydrating ? "Films laden…" : buildPageMetaCopy("films", filmListItems.length, filmVisibleCount, filmTotalCount, (filmsState.data ?? filmsState.previousData)?.page?.limit)}
      onLoadMore={() => void filmsState.loadMore()}
      onSelect={(id) => onSelectFilm(Number(id))}
      title="Filmbibliotheek"
      updating={filmsState.updating}
    />
  ) : (
    <LibraryListPanel
      {...listCommon}
      emptyMessage="Geen niet-AV1-bestanden of bestanden met een onbekende codec gevonden met de actieve filters."
      error={prioritiesState.error}
      hasMore={prioritiesState.hasMore}
      items={priorityCards(priorityListItems)}
      loadMoreLabel={buildLoadMoreLabel(priorityListItems.length, priorityVisibleCount)}
      loadingMore={prioritiesState.loadingMore}
      meta={buildPageMetaCopy("priorities", priorityListItems.length, priorityVisibleCount, priorityTotalCount, (prioritiesState.data ?? prioritiesState.previousData)?.page?.limit)}
      onLoadMore={() => void prioritiesState.loadMore()}
      onSelect={(id) => onSelectPriority(Number(id))}
      title="Gerangschikte bestanden"
      updating={prioritiesState.updating}
    />
  );

  const hasDetail = route === "series" ? selectedSeries !== null : route === "films" ? selectedFilm !== null : selectedPriority !== null;
  // A failed load of the chosen series: SeriesDetail announces it; the retry sits right under it.
  const detailFailed = route === "series" && seriesState.detailError !== null && !seriesState.detailLoading;
  // The drawer is named after the title it shows; while loading or after an error it is just "Details".
  const shownTitle = (route === "series" ? selectedSeries?.title : route === "films" ? selectedFilm?.title : selectedPriority?.title) || null;
  const detail = (
    <div className="bib-detail">
      {hasDetail && !chosen ? (
        <p className="bib-note">{route === "priorities"
          ? "Geen bestand gekozen. Dit is het eerste bestand van deze rangschikking; kies een bestand in de lijst voor andere details."
          : "Geen titel gekozen. Dit is de eerste titel van deze selectie; kies een titel in het raster of de lijst voor andere details."}</p>
      ) : null}
      {route === "series"
        ? <SeriesDetail error={seriesState.detailError} item={selectedSeries ?? null} loading={seriesState.detailLoading} />
        : <MediaDetail item={route === "films" ? selectedFilm : selectedPriority} onOpenQuality={onOpenQuality} />}
      {detailFailed ? (
        <div className="bib-detail__retry">
          {selectedSeries ? null : <p>Er zijn nog geen afleveringen voor deze keuze geladen.</p>}
          <button className="ds-button" onClick={onRetry} type="button">Opnieuw</button>
        </div>
      ) : null}
    </div>
  );

  // The three views of Bibliotheek (Afwerking slice 2): each is its own route, so the switch is a set of real links.
  // "Besparing" keeps its full name as accessible name; it contains the visible word (WCAG 2.5.3).
  const switchLink = (destination: LibraryRoute, label: string, accessibleLabel?: string) => (
    <a aria-current={route === destination ? "page" : undefined} aria-label={accessibleLabel} href={routeHref(destination)} onClick={(event) => onFollowRoute(event, destination)}>{label}</a>
  );

  return (
    <div className="bib">
      <FilterBar
        entityLabel={route === "series" ? "gevolgde series" : route === "films" ? "gevolgde films" : "codeckandidaten"}
        filters={filters}
        hasActiveFilters={activeFilters}
        lead={(
          <nav className="bib-seg" aria-label="Bibliotheek">
            {switchLink("films", "Films")}
            {switchLink("series", "Series")}
            {switchLink("priorities", "Besparing", "Grootste besparing")}
          </nav>
        )}
        loading={isRefreshing}
        onChange={onFiltersChange}
        onReset={onResetFilters}
        presetScope={route}
        showMediaTypeFilter={route === "priorities"}
        showSourceFilter={route === "priorities"}
        totalCount={route === "series" ? seriesTotalCount : route === "films" ? filmTotalCount : priorityTotalCount}
        visibleCount={route === "series" ? seriesVisibleCount : route === "films" ? filmVisibleCount : priorityVisibleCount}
      />

      <section className="bib-integrity" aria-label="Bestandscontrole">
        <button className="bib-integrity__toggle" aria-controls="library-integrity-panel" aria-expanded={integrityOpen} type="button" onClick={() => setIntegrityOpen((open) => !open)}>
          Bestandscontrole <ChevronDown aria-hidden="true" size={16} />
        </button>
        <div id="library-integrity-panel" hidden={!integrityOpen}>
          {integrityOpen ? <Suspense fallback={<p role="status">Bestandscontrole laden…</p>}><LibraryIntegrityPanel /></Suspense> : null}
        </div>
      </section>

      <div className={compact ? "bib-cols bib-cols--single" : "bib-cols"}>
        <div className="bib-main">
          {list}
        </div>
        {compact ? null : <div className="bib-side">{detail}</div>}
      </div>

      <DialogDrawer id="bib-detail-drawer" labelledBy={shownTitle ? "bib-detail-drawer-name" : "bib-detail-drawer-title"} onClose={closeDrawer} open={compact && drawerOpen && chosen} returnFocusRef={triggerRef}>
        <header><div><h3 id="bib-detail-drawer-title">Details</h3>{shownTitle ? <span className="ds-visually-hidden" id="bib-detail-drawer-name">{shownTitle}</span> : null}</div><button data-dialog-initial-focus onClick={closeDrawer} type="button">Sluiten</button></header>
        <div className="bib-drawer">{detail}</div>
      </DialogDrawer>
    </div>
  );
}
