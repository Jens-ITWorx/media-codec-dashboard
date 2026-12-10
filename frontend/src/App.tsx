import { lazy, Suspense, useDeferredValue, useEffect, useRef, useState, type MouseEvent } from "react";
import { WorkspaceSkeleton } from "./components/WorkspaceSkeleton";

import { AppShell, type PlatformHealth } from "./components/AppShell";
import { OverviewWorkspace } from "./components/OverviewWorkspace";
import { RouteHeader } from "./components/RouteHeader";
import { LibraryWorkspace } from "./components/LibraryWorkspace";

// Route-only workspaces stay out of the initial bundle; the overview never
// renders them, so their code is fetched the first time a route needs it.
const QualityAuditWorkspace = lazy(() => import("./components/QualityAuditWorkspace").then((module) => ({ default: module.QualityAuditWorkspace })));
const LibrarySearchResults = lazy(() => import("./components/LibrarySearchResults").then((module) => ({ default: module.LibrarySearchResults })));
const StatisticsWorkspace = lazy(() => import("./components/StatisticsWorkspace").then((module) => ({ default: module.StatisticsWorkspace })));
const CodecLabWorkspace = lazy(() => import("./components/CodecLabWorkspace").then((module) => ({ default: module.CodecLabWorkspace })));
const LedgerWorkspace = lazy(() => import("./components/LedgerWorkspace").then((module) => ({ default: module.LedgerWorkspace })));
const ProcessingWorkspace = lazy(() => import("./components/ProcessingWorkspaceRoute"));
const SettingsWorkspace = lazy(() => import("./components/SettingsWorkspace").then((module) => ({ default: module.SettingsWorkspace })));

function RouteChunkFallback({ label }: { label: string }): JSX.Element {
  return <WorkspaceSkeleton label={label} />;
}
import { useMediaWorkspace } from "./hooks/useMediaWorkspace";
import { useSeriesWorkspace } from "./hooks/useSeriesWorkspace";
import { useSettingsShell } from "./hooks/useSettingsShell";
import { useQualityReport } from "./hooks/useQualityReport";
import { useQualityControl } from "./hooks/useQualityControl";
import { useQualityIntelligence } from "./hooks/useQualityIntelligence";
import { useLiveOperations } from "./hooks/useLiveOperations";
import { useSourceProblemCount } from "./hooks/useSourceProblems";
import { HistoryTabs } from "./components/HistoryTabs";
import { useLedger } from "./hooks/useLedger";
import { useStatistics } from "./hooks/useStatistics";
import { useCodecLabExperiments } from "./hooks/useCodecLabExperiments";
import { getAppRouteState } from "./lib/appRouteState";
import { createMediaExportUrl, createQualityExportUrl } from "./lib/api";
import { DEFAULT_FILTERS, DEFAULT_QUALITY_FILTERS, EMPTY_PAYLOAD, EMPTY_SHELL } from "./lib/dashboardDefaults";
import {
  formatNavCount,
  getPlatformHealth,
  getScopedFilters,
  hasActiveFilters,
} from "./lib/dashboardPresentation";
import { parseFiltersFromSearch, parseLedgerFiltersFromSearch, toLedgerRouteUrl, toRouteUrl } from "./lib/filterQuery";
import { currentRouteLocation, isDrawerHistoryState } from "./lib/drawerHistory";
import { getRouteFromPathname, isResultsRoute, ROUTE_PATHS } from "./lib/navigation";
import { getPageCopy } from "./lib/routeConfig";
import type {
  DashboardFilters,
  DashboardRoute,
  LedgerFilters,
  QualityReportFilters,
} from "./lib/types";

export default function App() {
  const [route, setRoute] = useState<DashboardRoute>(() => getRouteFromPathname(window.location.pathname));
  const [filters, setFilters] = useState<DashboardFilters>(() =>
    parseFiltersFromSearch(window.location.search, DEFAULT_FILTERS),
  );
  const [globalSearch, setGlobalSearch] = useState(() => parseFiltersFromSearch(window.location.search, DEFAULT_FILTERS).search);
  const [searchScope, setSearchScope] = useState<"all" | "films" | "series">("all");
  const [searchResultsQuery, setSearchResultsQuery] = useState<string | null>(null);
  // GlobalSearch owns the Ctrl/Cmd+K shortcut for this ref; no second listener here.
  const searchInputRef = useRef<HTMLInputElement>(null);
  const previousRouteRef = useRef(route);
  // The address the app last showed. A pop that lands on the same address is a drawer's own history entry going
  // (Back closing it, or the drawer taking it away on close): it changes nothing and must not reset filters or search.
  const routeLocationRef = useRef(currentRouteLocation());
  const [selectedFilmId, setSelectedFilmId] = useState<number | null>(null);
  const [selectedPriorityId, setSelectedPriorityId] = useState<number | null>(null);
  const [selectedSeriesId, setSelectedSeriesId] = useState<string | null>(null);
  // Per library route the id of the title the operator (or a search result) chose. The default first title is not a choice.
  const [chosenLibraryItems, setChosenLibraryItems] = useState<Record<"films" | "priorities" | "series", string | null>>({ films: null, priorities: null, series: null });
  const chooseLibraryItem = (libraryRoute: "films" | "priorities" | "series", id: number | string | null) =>
    setChosenLibraryItems((current) => ({ ...current, [libraryRoute]: id === null ? null : String(id) }));
  const [qualityFilters, setQualityFilters] = useState<QualityReportFilters>(DEFAULT_QUALITY_FILTERS);
  const [selectedQualityId, setSelectedQualityId] = useState<string | null>(null);
  const [pilotReportIds, setPilotReportIds] = useState<string[]>([]);
  const deferredFilters = useDeferredValue(filters);
  const isSeriesRoute = route === "series";
  const isFilmsRoute = route === "films";
  const isPrioritiesRoute = route === "priorities";
  const isSettingsRoute = route === "settings";
  const isLedgerRoute = route === "ledger";
  const isQualityRoute = route === "quality";
  const isProcessingRoute = route === "processing";
  const isStatisticsRoute = route === "statistics";
  const isCodecLabRoute = route === "codecLab";
  const isOverviewRoute = route === "overview";
  const settingsState = useSettingsShell({ enabled: isOverviewRoute || isSettingsRoute || isQualityRoute || isProcessingRoute || isResultsRoute(route) });
  const qualityControlState = useQualityControl(isOverviewRoute || isQualityRoute || isProcessingRoute || isStatisticsRoute);
  // Tdarr is read only on the routes that show it; Kwaliteit and Inzichten use the audit activity alone.
  const liveOperations = useLiveOperations(isOverviewRoute || isQualityRoute || isProcessingRoute || isStatisticsRoute, { tdarr: isOverviewRoute || isProcessingRoute });
  // Te doen on Overzicht counts the files that need a new source, from the same list Verwerking shows.
  const sourceProblemCount = useSourceProblemCount(isOverviewRoute);
  const statisticsState = useStatistics(isStatisticsRoute);
  const codecLabState = useCodecLabExperiments(isCodecLabRoute);
  const [ledgerFilters, setLedgerFilters] = useState<LedgerFilters>(() => parseLedgerFiltersFromSearch(window.location.search));
  const ledgerState = useLedger({ enabled: isLedgerRoute, filters: ledgerFilters });
  const qualityState = useQualityReport({
    enabled: isQualityRoute,
    filters: qualityFilters,
    selectedId: selectedQualityId,
  });
  const activeQualityItemId = selectedQualityId ?? qualityState.data?.selectedItem?.id ?? qualityState.data?.items[0]?.id ?? null;
  const qualityIntelligence = useQualityIntelligence({ enabled: isQualityRoute, itemKey: activeQualityItemId });
  const seriesState = useSeriesWorkspace({
    resolution: deferredFilters.resolution, hdr: deferredFilters.hdr, workflow: deferredFilters.workflow,
    imported: deferredFilters.imported, importedFrom: deferredFilters.importedFrom, importedTo: deferredFilters.importedTo,
    codec: deferredFilters.codec,
    enabled: isSeriesRoute,
    search: deferredFilters.search,
    selectedId: selectedSeriesId,
    status: deferredFilters.status,
    sort: deferredFilters.sort,
    direction: deferredFilters.direction,
  });
  const filmsState = useMediaWorkspace({
    enabled: isFilmsRoute,
    filters: getScopedFilters("films", deferredFilters),
    selectedId: selectedFilmId,
    workspace: "films",
  });
  const prioritiesState = useMediaWorkspace({
    enabled: isPrioritiesRoute,
    filters: getScopedFilters("priorities", deferredFilters),
    selectedId: selectedPriorityId,
    workspace: "priorities",
  });
  const shell =
    (isSeriesRoute ? (seriesState.data?.shell ?? seriesState.shell) : null) ??
    (isFilmsRoute ? (filmsState.data?.shell ?? filmsState.shell) : null) ??
    (isPrioritiesRoute ? (prioritiesState.data?.shell ?? prioritiesState.shell) : null) ??
    (isSettingsRoute ? settingsState.shell : null) ??
    (isQualityRoute ? settingsState.shell : null) ??
    (isProcessingRoute ? settingsState.shell : null) ??
    (isResultsRoute(route) ? settingsState.shell : null) ??
    (isOverviewRoute ? settingsState.shell : null) ??
    settingsState.shell ?? filmsState.shell ?? seriesState.shell ?? prioritiesState.shell ??
    EMPTY_SHELL;
  const { error, loading, refreshing, refresh, hasData: hasRouteData } = getAppRouteState(route, {
    codecLab: codecLabState,
    films: filmsState,
    ledger: ledgerState,
    priorities: prioritiesState,
    quality: qualityState,
    qualityControl: qualityControlState,
    series: seriesState,
    settings: settingsState,
    statistics: statisticsState,
  }, shell !== EMPTY_SHELL);
  const isHydrating = loading && !hasRouteData;
  const isRefreshing = refreshing || isHydrating;
  const displaySummary = shell === EMPTY_SHELL ? undefined : shell.summary;
  const displayFetchedAt = shell?.fetchedAt;
  const displaySyncState = shell?.syncState ?? EMPTY_PAYLOAD.syncState;
  const displayOperations = shell?.operations ?? EMPTY_PAYLOAD.operations;
  const displayWarnings = shell?.warnings ?? [];
  const liveStatusError = (isOverviewRoute || isQualityRoute || isProcessingRoute || isStatisticsRoute)
    ? (liveOperations.error ?? (liveOperations.stale ? "Live status is verouderd" : null))
    : null;
  const platformHealth = getPlatformHealth(isHydrating && !isCodecLabRoute, isCodecLabRoute ? null : error ?? liveStatusError, displaySyncState, displayWarnings);
  const activeFilters = hasActiveFilters(filters);
  const displayFilmCount = shell?.libraryCounts?.films ?? 0;
  const displayPriorityCount = shell?.libraryCounts?.priorities ?? 0;
  const overviewPhysicalTotal = qualityControlState.data?.summary?.total ?? displaySummary?.total ?? 0;
  const ledgerTotal = ledgerFilters.view === "attempts" ? undefined : ledgerState.data?.page?.total;
  // No Kwaliteit badge: every source with an advice counted (6.8k), so it never
  // reached zero and signalled nothing. Overzicht shows the actionable count.
  const navCounts: Partial<Record<DashboardRoute, string>> = {
    ...(shell !== EMPTY_SHELL ? { films: formatNavCount(displayFilmCount) } : {}),
    ...(ledgerTotal != null ? { ledger: formatNavCount(ledgerTotal) } : {}),
  };
  const seriesEntries = seriesState.data?.series ?? [];
  const isLibraryRoute = route === "series" || route === "films" || route === "priorities";
  const dashboardClassName =
    isLibraryRoute ? "dashboard dashboard--library" : isQualityRoute ? "dashboard dashboard--quality" : isProcessingRoute ? "dashboard dashboard--processing" : isStatisticsRoute ? "dashboard dashboard--statistics" : isLedgerRoute ? "dashboard dashboard--ledger" : isSettingsRoute ? "dashboard dashboard--settings" : isOverviewRoute ? "dashboard dashboard--overview" : "dashboard";
  const mediaExportUrl = isFilmsRoute
    ? createMediaExportUrl("films", getScopedFilters("films", filters))
    : isPrioritiesRoute
      ? createMediaExportUrl("priorities", getScopedFilters("priorities", filters))
      : isQualityRoute
        ? createQualityExportUrl(qualityFilters)
        : null;

  useEffect(() => {
    const handlePopState = () => {
      if (currentRouteLocation() === routeLocationRef.current) return;
      const previousPathname = routeLocationRef.current.split("?")[0];
      routeLocationRef.current = currentRouteLocation();
      const nextRoute = getRouteFromPathname(window.location.pathname);
      // Verwerking keeps its own tab in the query (`?tab=`); a history step that only changes that keeps the filters.
      if (nextRoute === "processing" && previousPathname === window.location.pathname) return;
      setRoute(nextRoute);
      setFilters(parseFiltersFromSearch(window.location.search, DEFAULT_FILTERS));
      if (nextRoute === "ledger") setLedgerFilters(parseLedgerFiltersFromSearch(window.location.search));
    };

    window.addEventListener("popstate", handlePopState);

    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, []);

  useEffect(() => {
    if (route === "settings" || route === "quality" || route === "processing" || route === "statistics" || route === "codecLab") {
      return;
    }

    const nextUrl = route === "ledger"
      ? toLedgerRouteUrl(ROUTE_PATHS.ledger, ledgerFilters)
      : toRouteUrl(ROUTE_PATHS[route], filters);
    const currentUrl = `${window.location.pathname}${window.location.search}`;

    if (currentUrl !== nextUrl) {
      window.history.replaceState({}, "", nextUrl);
    }
    routeLocationRef.current = currentRouteLocation();
  }, [filters, ledgerFilters, route]);

  useEffect(() => {
    setGlobalSearch(filters.search);
  }, [filters.search]);

  useEffect(() => {
    if (!isFilmsRoute) {
      return;
    }

    if (!filmsState.data || !filmsState.queryResolved || filters !== deferredFilters) {
      return;
    }

    const activeFilmId = filmsState.data.activeItemId ?? null;
    const selectedFilmIsVisible = selectedFilmId != null && filmsState.data.items.some((item) => item.id === selectedFilmId);

    if (!selectedFilmIsVisible && activeFilmId !== selectedFilmId) {
      setSelectedFilmId(activeFilmId);
    }
  }, [filmsState.data, filmsState.queryResolved, filters, deferredFilters, isFilmsRoute, selectedFilmId]);

  useEffect(() => {
    // Inzichten and Geschiedenis are the tabs of Resultaten; the browser tab names the open tab before the page.
    const pageCopy = getPageCopy(route);
    document.title = `${pageCopy.tab ? `${pageCopy.tab} · ` : ""}${pageCopy.heading} · Media Fidelity Control`;
    if (previousRouteRef.current !== route) {
      document.getElementById("main-content")?.focus();
      previousRouteRef.current = route;
    }
  }, [route]);

  useEffect(() => {
    if (!isPrioritiesRoute) {
      return;
    }

    if (!prioritiesState.data || !prioritiesState.queryResolved || filters !== deferredFilters) {
      return;
    }

    const activePriorityId = prioritiesState.data.activeItemId ?? null;
    const selectedPriorityIsVisible =
      selectedPriorityId != null && prioritiesState.data.items.some((item) => item.id === selectedPriorityId);

    if (!selectedPriorityIsVisible && activePriorityId !== selectedPriorityId) {
      setSelectedPriorityId(activePriorityId);
    }
  }, [isPrioritiesRoute, prioritiesState.data, prioritiesState.queryResolved, filters, deferredFilters, selectedPriorityId]);

  useEffect(() => {
    if (!isSeriesRoute || !seriesState.queryResolved || !seriesState.data || filters !== deferredFilters) {
      return;
    }

    const activeSeriesId = seriesState.data?.activeSeriesId ?? null;
    const selectedSeriesIsVisible = selectedSeriesId != null && seriesEntries.some((item) => item.id === selectedSeriesId);

    if (!selectedSeriesIsVisible && activeSeriesId !== selectedSeriesId) {
      setSelectedSeriesId(activeSeriesId);
    }
  }, [isSeriesRoute, selectedSeriesId, seriesEntries, seriesState.data, seriesState.queryResolved, filters, deferredFilters]);

  /** `suffix` opens a tab or section of a screen that keeps it in its own address (`?tab=` of Verwerking, `#…` of Instellingen). */
  function navigate(routeToOpen: DashboardRoute, nextFilters: DashboardFilters = filters, suffix = "") {
    const nextPath = ROUTE_PATHS[routeToOpen];
    const nextUrl = routeToOpen === "ledger"
      ? toLedgerRouteUrl(nextPath, ledgerFilters)
      : routeToOpen === "settings" || routeToOpen === "quality" || routeToOpen === "processing" || routeToOpen === "statistics" || routeToOpen === "codecLab"
        ? `${nextPath}${suffix}`
        : toRouteUrl(nextPath, nextFilters);
    const currentUrl = `${window.location.pathname}${window.location.search}`;

    setRoute(routeToOpen);
    // Verwerking chosen again while it is open: keep its `?tab=` so the open tab and the address stay in step.
    if (routeToOpen === "processing" && !suffix && window.location.pathname === nextPath) {
      routeLocationRef.current = currentRouteLocation();
      return;
    }

    if (currentUrl !== nextUrl) {
      // A choice inside an open drawer replaces the drawer's own entry instead of stacking on top of it, so Back
      // from the destination returns to the page under the drawer in one step.
      if (isDrawerHistoryState(window.history.state)) window.history.replaceState({}, "", nextUrl);
      else window.history.pushState({}, "", nextUrl);
    }
    routeLocationRef.current = currentRouteLocation();
  }

  function routeHref(routeToOpen: DashboardRoute): string {
    if (routeToOpen === "ledger") return toLedgerRouteUrl(ROUTE_PATHS.ledger, ledgerFilters);
    if (routeToOpen === "settings" || routeToOpen === "quality" || routeToOpen === "processing" || routeToOpen === "statistics" || routeToOpen === "codecLab") return ROUTE_PATHS[routeToOpen];
    return toRouteUrl(ROUTE_PATHS[routeToOpen], filters);
  }

  function followRoute(event: MouseEvent<HTMLAnchorElement>, destination: DashboardRoute) {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const menu = event.currentTarget.closest("details");
    if (menu) menu.open = false;
    navigate(destination);
  }


  return (
    <AppShell
      globalSearch={globalSearch}
      inputRef={searchInputRef}
      mainClassName={dashboardClassName}
      navCounts={navCounts}
      onFollowRoute={followRoute}
      onGlobalSearchChange={setGlobalSearch}
      onSearch={() => {
        if (searchScope === "all") { setSearchResultsQuery(globalSearch.trim()); return; }
        const nextFilters = { ...DEFAULT_FILTERS, search: globalSearch.trim() };
        setFilters(nextFilters);
        navigate(searchScope, nextFilters);
      }}
      onSearchScopeChange={setSearchScope}
      platformHealth={platformHealth}
      resetKey={route}
      route={route}
      routeHref={routeHref}
      searchScope={searchScope}
    >
      {searchResultsQuery !== null ? <Suspense fallback={<RouteChunkFallback label="Zoeken laden…" />}><LibrarySearchResults key={searchResultsQuery} query={searchResultsQuery} returnFocusRef={searchInputRef} onClose={() => setSearchResultsQuery(null)} onSelect={(scope, search, selectedId) => { if (scope === "films") setSelectedFilmId(selectedId ? Number(selectedId) : null); else setSelectedSeriesId(selectedId ?? null); chooseLibraryItem(scope, selectedId || null); setSearchResultsQuery(null); const nextFilters = { ...DEFAULT_FILTERS, search }; setFilters(nextFilters); navigate(scope, nextFilters); }} /></Suspense> : null}
      <RouteHeader
        displayFetchedAt={displayFetchedAt}
        displaySummary={displaySummary}
        displaySyncState={displaySyncState}
        displayWarnings={displayWarnings}
        error={error ?? null}
        isHydrating={isHydrating}
        isRefreshing={isRefreshing}
        mediaExportUrl={mediaExportUrl}
        onRefresh={() => void refresh()}
        overviewPhysicalTotal={overviewPhysicalTotal}
        platformHealth={platformHealth}
        route={route}
      />
        {route === "overview" ? (
          <>
            <OverviewWorkspace
              data={qualityControlState.data}
              error={qualityControlState.error}
              onRetry={() => { void qualityControlState.refresh(); }}
              retrying={qualityControlState.loading || qualityControlState.refreshing}
              live={liveOperations.data}
              onOpenHistory={() => navigate("ledger")}
              onOpenLibrary={() => navigate("films")}
              onOpenItem={(reportItemId) => {
                setQualityFilters({ ...DEFAULT_QUALITY_FILTERS, workflow: "all" });
                setSelectedQualityId(reportItemId);
                navigate("quality");
              }}
              onOpenPriority={() => navigate("priorities")}
              onOpenProcessing={(tab) => { setPilotReportIds([]); navigate("processing", filters, tab ? `?tab=${tab}` : ""); }}
              onOpenReview={() => navigate("quality")}
              onOpenSeries={(seriesId, title) => {
                // Like a search result: the title as search keeps the series in the list, so the choice holds.
                setSelectedSeriesId(seriesId);
                chooseLibraryItem("series", seriesId);
                const nextFilters = { ...DEFAULT_FILTERS, search: title };
                setFilters(nextFilters);
                navigate("series", nextFilters);
              }}
              onOpenSettings={(section) => navigate("settings", filters, section ? `#${section}` : "")}
              shell={shell}
              sourceProblemCount={sourceProblemCount}
            />
          </>
        ) : null}

        {isResultsRoute(route) ? <HistoryTabs onFollowRoute={followRoute} route={route} routeHref={routeHref} /> : null}

        {route === "ledger" ? (
          <Suspense fallback={<RouteChunkFallback label="Geschiedenis laden…" />}>
            <LedgerWorkspace
              data={ledgerState.data}
              error={ledgerState.error}
              loading={ledgerState.loading}
              pageIndex={ledgerState.pageIndex}
              refreshing={ledgerState.refreshing}
              stale={ledgerState.stale}
              filters={ledgerFilters}
              onFiltersChange={setLedgerFilters}
              onNextPage={ledgerState.nextPage}
              onPreviousPage={ledgerState.previousPage}
              onRetry={ledgerState.retry}
            />
          </Suspense>
        ) : null}

        {route === "statistics" ? (
          <Suspense fallback={<RouteChunkFallback label="Inzichten laden…" />}>
            <StatisticsWorkspace
              data={statisticsState.data}
              error={statisticsState.error}
              loading={statisticsState.loading}
              live={liveOperations.data}
              onOpenLedger={(href) => {
                setLedgerFilters(parseLedgerFiltersFromSearch(new URL(href, window.location.origin).search));
                navigate("ledger");
              }}
              onRetry={() => { void statisticsState.refresh(); }}
            />
          </Suspense>
        ) : null}

        {isCodecLabRoute ? (
          <Suspense fallback={<RouteChunkFallback label="Codec Lab laden…" />}>
            <CodecLabWorkspace
              data={codecLabState.data}
              error={codecLabState.error}
              loading={codecLabState.loading}
              refreshing={codecLabState.refreshing}
              onImported={codecLabState.refresh}
              onLoadMore={codecLabState.loadMore}
              onRetry={codecLabState.retry}
            />
          </Suspense>
        ) : null}

        {isLibraryRoute ? (
          <LibraryWorkspace
            activeFilters={activeFilters}
            chosenItem={chosenLibraryItems[route] === null ? null : `${route}:${chosenLibraryItems[route]}`}
            filmsState={filmsState}
            filters={filters}
            isHydrating={isHydrating}
            isRefreshing={isRefreshing}
            onFiltersChange={setFilters}
            onFollowRoute={followRoute}
            onOpenQuality={() => navigate("quality")}
            onResetFilters={() => setFilters(DEFAULT_FILTERS)}
            onRetry={() => void refresh()}
            onSelectFilm={(id) => { setSelectedFilmId(id); chooseLibraryItem("films", id); }}
            onSelectPriority={(id) => { setSelectedPriorityId(id); chooseLibraryItem("priorities", id); }}
            onSelectSeries={(id) => { setSelectedSeriesId(id); chooseLibraryItem("series", id); }}
            prioritiesState={prioritiesState}
            route={route}
            routeHref={routeHref}
            selectedFilmId={selectedFilmId}
            selectedPriorityId={selectedPriorityId}
            selectedSeriesId={selectedSeriesId}
            seriesState={seriesState}
            shell={shell}
            synced={displaySyncState.lastSuccessfulUpdateAt != null}
          />
        ) : null}

        {route === "quality" ? (
          <Suspense fallback={<RouteChunkFallback label="Kwaliteitsaudit wordt geladen" />}>
  <QualityAuditWorkspace
              data={qualityState.data}
              dataMatchesFilters={qualityState.matchesFilters}
              error={qualityState.error}
              filters={qualityFilters}
              loading={qualityState.loading}
              loadingMore={qualityState.loadingMore}
              collectionStep={qualityState.collectionStep}
              onFiltersChange={(nextFilters) => {
                setSelectedQualityId(null);
                setQualityFilters(nextFilters);
              }}
              onLoadMore={() => void qualityState.loadMore()}
              onLoadMoreCollections={() => void qualityState.loadMoreCollections()}
              onPageChange={(page) => void qualityState.goToPage(page)}
              onRetry={() => void qualityState.refresh()}
              onSelect={setSelectedQualityId}
              selectedId={selectedQualityId}
              intelligence={qualityIntelligence}
              activity={liveOperations.data?.audit}
              onOpenProcessing={(reportItemIds) => { setPilotReportIds(reportItemIds ?? []); navigate("processing"); }}
            />
          </Suspense>
        ) : null}

        {route === "processing" ? (
          <Suspense fallback={<RouteChunkFallback label="Verwerking wordt geladen" />}>
            <ProcessingWorkspace data={qualityControlState.data} error={qualityControlState.error} loading={qualityControlState.loading} live={liveOperations.data} liveError={liveOperations.error} onRetry={() => { void qualityControlState.refresh(); }} pilotReportIds={pilotReportIds} />
          </Suspense>
        ) : null}

        {route === "settings" ? (
          <Suspense fallback={<RouteChunkFallback label="Instellingen worden geladen" />}>
            <SettingsWorkspace
              fetchedAt={displayFetchedAt}
              onRefresh={refresh}
              operations={displayOperations}
              platformHealth={platformHealth}
              priorityCount={displayPriorityCount}
              refreshing={isRefreshing}
              syncState={displaySyncState}
            />
          </Suspense>
        ) : null}
    </AppShell>
  );
}
