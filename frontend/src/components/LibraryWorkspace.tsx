import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { ChevronDown } from "lucide-react";

import { useEscapeClose } from "../hooks/useEscapeClose";
import { useMotionAllowed } from "../hooks/useMotionAllowed";
import type { useMediaWorkspace } from "../hooks/useMediaWorkspace";
import type { useSeriesWorkspace } from "../hooks/useSeriesWorkspace";
import { buildLoadMoreLabel, buildPageMetaCopy, isSeriesLibraryItem } from "../lib/dashboardPresentation";
import {
  emptyKind, FILE_VIEWS, filmCards, getAv1Share, isShelfView, normalizeLibraryView, priorityCards, SERIES_VIEWS, seriesCards,
  type LibraryView,
} from "../lib/libraryRegiePresentation";
import type { DashboardFilters, DashboardRoute, DashboardShellSnapshot } from "../lib/types";
import { FilterBar } from "./FilterBar";
import { LibraryTabs } from "./LibraryTabs";
import { LibraryListPanel } from "./LibraryListPanel";
import { MediaDetail } from "./MediaDetail";
import { SeriesDetail } from "./SeriesDetail";
import "./LibraryWorkspace.css";
import "./LibraryWorkspaceRegie.css";
import "./LibraryIntegrityPanel.css";

const LibraryIntegrityPanel = lazy(() => import("./LibraryIntegrityPanel"));

export type LibraryRoute = "series" | "films" | "priorities";

const SERIES_NOTE = "De grootte per serie is niet bekend. Open een serie voor de planken per seizoen.";

/**
 * Library search and explicit choices open a dossier. The first result is never an implicit choice. In every view
 * (shelves, covers and the list) a chosen title fills the block under the list with the whole detail, in place.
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
  onDecisionSaved,
  onResetFilters,
  onRetry,
  onSelectFilm,
  onSelectPriority,
  onSelectSeries,
  onViewChange,
  prioritiesState,
  route,
  routeHref,
  selectedFilmId,
  selectedPriorityId,
  selectedSeriesId,
  seriesState,
  shell,
  storedView,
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
  onDecisionSaved?: () => void;
  onResetFilters: () => void;
  onRetry: () => void;
  onSelectFilm: (id: number) => void;
  onSelectPriority: (id: number) => void;
  onSelectSeries: (id: string) => void;
  /** The operator chose a view; it is stored for every library route. */
  onViewChange: (view: LibraryView) => void;
  prioritiesState: ReturnType<typeof useMediaWorkspace>;
  route: LibraryRoute;
  routeHref: (route: DashboardRoute) => string;
  selectedFilmId: number | null;
  selectedPriorityId: number | null;
  selectedSeriesId: string | null;
  seriesState: ReturnType<typeof useSeriesWorkspace>;
  shell: DashboardShellSnapshot | null;
  /** The view as stored (`useLibraryView`), old values included; each route reads it for the views it offers. */
  storedView: string | null;
  /** Whether the library has ever synchronised; decides what an empty list means. */
  synced: boolean;
}) {
  const [drawerOpen, setDrawerOpen] = useState(() => chosenItem?.startsWith(route + ":") ?? false);
  const [viewSlot, setViewSlot] = useState<HTMLDivElement | null>(null);
  const [integrityOpen, setIntegrityOpen] = useState(false);
  const triggerRef = useRef<HTMLElement | null>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const pickRef = useRef<HTMLElement>(null);
  // Beside an opened title the covers stand in fewer columns: the chosen one is held at the height it had.
  const heldRef = useRef<{ element: HTMLElement; top: number } | null>(null);
  const hold = useCallback((element: HTMLElement | null) => {
    heldRef.current = element ? { element, top: element.getBoundingClientRect().top } : null;
  }, []);
  // Letting go of a title: the block empties and focus goes back to the spine, cover or row that was chosen. Focus
  // that does not land there goes to the page, never to the body.
  const closePick = useCallback(() => {
    const opener = mainRef.current?.querySelector<HTMLElement>('.ds-spine[aria-pressed="true"], [data-library-item][aria-pressed="true"]') ?? triggerRef.current;
    hold(opener);
    setDrawerOpen(false);
    if (opener?.isConnected) opener.focus();
    if (!opener || document.activeElement !== opener) document.getElementById("main-content")?.focus();
  }, [hold]);
  const views = route === "series" ? SERIES_VIEWS : FILE_VIEWS;
  const view = normalizeLibraryView(storedView, views);
  const onShelf = isShelfView(view);
  const previousRoute = useRef(route);
  const previousChoice = useRef(chosenItem);

  const filmItems = filmsState.data?.items ?? [];
  // While a new query is pending the list keeps the previous results (dimmed); the detail only ever uses current data.
  const filmListItems = filmsState.data?.items ?? filmsState.previousData?.items ?? [];
  const priorityListItems = prioritiesState.data?.items ?? prioritiesState.previousData?.items ?? [];
  const seriesPage = seriesState.data ?? seriesState.previousData;
  const rawSeries = seriesPage?.series ?? [];
  const seriesListEntries = filters.status === "non-av1"
    ? rawSeries.filter((item) => getAv1Share(item) !== 1)
    : rawSeries;
  const removedSeries = rawSeries.length - seriesListEntries.length;
  const allAv1 = removedSeries > 0 && seriesListEntries.length === 0 && !seriesState.hasMore;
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
  const seriesVisibleCount = Math.max(0, (seriesPage?.visibleCount ?? 0) - removedSeries);

  // What the detail shows: the same ids as before this slice.
  const shownId = route === "series"
    ? selectedSeriesId ?? seriesState.data?.activeSeriesId ?? null
    : route === "films" ? selectedFilm?.id ?? null : selectedPriority?.id ?? null;
  // The detail holds a guarded queue decision: only a title the operator chose is marked as chosen.
  const chosen = shownId !== null && chosenItem === `${route}:${shownId}` &&
    !(route === "series" && filters.status === "non-av1" && selectedSeries && getAv1Share(selectedSeries) === 1);
  const empty = emptyKind({ hasFilters: activeFilters, synced });
  // A poll can drop the chosen title from the list; the selection then falls back to the first title.
  // The drawer never shows a title (and its queue decision) the operator did not choose: it closes and stays closed.
  useEffect(() => {
    const externalChoice = chosenItem !== previousChoice.current && !document.activeElement?.matches("[data-library-item], .ds-spine");
    if (previousRoute.current !== route || externalChoice) {
      if (previousRoute.current !== route) triggerRef.current = null;
      setDrawerOpen(chosenItem?.startsWith(route + ":") ?? false);
    } else if (!chosen && !isHydrating && shownId !== null) {
      // Without a shown title (a new query still on its way, e.g. just after De wand opened a dossier) there is no
      // other title to hide yet; the choice is judged once the list answers.
      setDrawerOpen(false);
    }
    previousChoice.current = chosenItem;
    previousRoute.current = route;
  }, [chosen, chosenItem, route, isHydrating, shownId]);

  function openDetail(trigger: HTMLElement | null) {
    triggerRef.current = trigger;
    hold(trigger);
    setDrawerOpen(true);
  }

  // The view decides the order of the shelves; a sort the operator chose earlier is let go for them.
  function changeView(next: LibraryView) {
    if (isShelfView(next) && filters.sort !== "default") onFiltersChange({ ...filters, direction: "asc", sort: "default" });
    onViewChange(next);
  }

  const pickShown = drawerOpen && chosen;
  useLayoutEffect(() => {
    const held = heldRef.current;
    heldRef.current = null;
    if (onShelf || !held?.element.isConnected) return;
    const moved = held.element.getBoundingClientRect().top - held.top;
    if (moved !== 0) held.element.closest(".dashboard")?.scrollBy(0, moved);
  }, [onShelf, pickShown]);
  // A field on the page keeps its own Escape (a search field clears itself); inside the block Escape lets go.
  useEscapeClose(pickShown, closePick, pickRef);

  // A failed load of the chosen series: SeriesDetail announces it; the retry sits right under it.
  const detailFailed = route === "series" && seriesState.detailError !== null && !seriesState.detailLoading;
  const detail = (
    <div className="bib-detail">
      {route === "series"
        ? <SeriesDetail error={seriesState.detailError} item={selectedSeries ?? null} loading={seriesState.detailLoading} />
        : <MediaDetail item={route === "films" ? selectedFilm : selectedPriority} onDecisionSaved={onDecisionSaved} onOpenQuality={onOpenQuality} />}
      {detailFailed ? (
        <div className="bib-detail__retry">
          {selectedSeries ? null : <p>Er zijn nog geen afleveringen voor deze keuze geladen.</p>}
          <button className="ds-button" onClick={onRetry} type="button">Opnieuw</button>
        </div>
      ) : null}
    </div>
  );

  // On the shelves the open block stands in the flow right under the chosen shelf; in the covers and the list it stays
  // in view at the bottom. Empty it only stands under the shelves, where it says what a spine does.
  const pickBlock = pickShown ? (
    <section aria-label="Gekozen titel" className={`bib-pick bib-pick--open ${onShelf ? "bib-pick--under" : "bib-pick--stick"}`} id="bib-pick" ref={pickRef}>
      <div className="bib-pick__top">
        <button aria-keyshortcuts="Escape" className="ds-button" onClick={closePick} title="Sluiten (Esc)" type="button">Sluiten</button>
      </div>
      <div className="bib-drawer">{detail}</div>
    </section>
  ) : onShelf ? (
    <section aria-label="Gekozen titel" className="bib-pick" id="bib-pick" ref={pickRef}>
      <p className="bib-pick__empty">Kies een rug om het bestand te bekijken.</p>
    </section>
  ) : null;
  const underShelf = onShelf && pickShown;
  // A choice on a low shelf opens below the fold: bring the block into view, without motion when that is asked for.
  const moving = useMotionAllowed();
  useEffect(() => {
    if (underShelf) pickRef.current?.scrollIntoView?.({ behavior: moving ? "smooth" : "auto", block: "nearest" });
    // Only a newly opened (or newly chosen) block scrolls; a change of motion preference alone does not.
  }, [underShelf, shownId]);

  const listCommon = {
    compact: true,
    viewSlot,
    emptyKind: empty,
    loading: isHydrating,
    onActivate: openDetail,
    onDeselect: closePick,
    onResetFilters,
    onRetry,
    onViewChange: changeView,
    // On a shelf a spine stands chosen only while the block shows it.
    selectedId: (onShelf ? pickShown : chosen) ? shownId : null,
    shelfPick: underShelf ? pickBlock : null,
    view,
    views,
  } as const;

  const list = route === "series" ? (
    <LibraryListPanel
      {...listCommon}
      columnLabels={{ codec: "AV1", resolution: "Niet-AV1", size: "Afleveringen" }}
      emptyMessage={allAv1 ? "Alles in deze weergave is al AV1." : "Geen series gevonden met de actieve filters."}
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
      viewNote={SERIES_NOTE}
    />
  ) : route === "films" ? (
    <LibraryListPanel
      {...listCommon}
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
      shelfUnit="bestand"
      title="Gerangschikte bestanden"
      updating={prioritiesState.updating}
    />
  );

  return (
    <div className="bib ds-section">
      <FilterBar
        entityLabel={route === "series" ? "gevolgde series" : route === "films" ? "gevolgde films" : "codeckandidaten"}
        filters={filters}
        hasActiveFilters={activeFilters}
        lead={(
          // The name of the screen above its four views, as on every other page.
          <div className="bib-lead">
            <LibraryTabs onFollowRoute={onFollowRoute} route={route} routeHref={routeHref} />
          </div>
        )}
        viewSlot={<div className="bib-view-slot" ref={setViewSlot} />}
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

      <div className="bib-main" ref={mainRef}>
        {list}
        {underShelf ? null : pickBlock}
      </div>
    </div>
  );
}
