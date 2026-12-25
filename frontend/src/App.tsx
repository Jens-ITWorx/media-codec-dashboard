import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { WorkspaceSkeleton } from "./components/WorkspaceSkeleton";

import { AppShell, type PlatformHealth } from "./components/AppShell";
import { OverviewWorkspace } from "./components/OverviewWorkspace";
import { RouteHeader } from "./components/RouteHeader";
import { blockerSuffix } from "./components/ui/BlockerLine";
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
const LibraryWallRoute = lazy(() => import("./components/LibraryWallRoute"));

function RouteChunkFallback({ label, shape }: { label: string; shape?: "shelf" | "lying" }): JSX.Element {
  return <WorkspaceSkeleton label={label} shape={shape} />;
}
import { FILE_VIEWS, normalizeLibraryView, withViewSort } from "./lib/libraryRegiePresentation";
import { getGpuStatus } from "./lib/gpuStatus";
import { getCurrentDecisionCount } from "./lib/lifecycleProjection";
import { useLibraryView } from "./hooks/useLibraryView";
import { useMediaWorkspace } from "./hooks/useMediaWorkspace";
import { useSeriesWorkspace } from "./hooks/useSeriesWorkspace";
import { useSettingsShell } from "./hooks/useSettingsShell";
import { useQualityReport } from "./hooks/useQualityReport";
import { useQualityControl } from "./hooks/useQualityControl";
import { useQualityIntelligence } from "./hooks/useQualityIntelligence";
import { useLiveOperations } from "./hooks/useLiveOperations";
import { sourceProblemCount as countSourceProblems, useSourceProblems } from "./hooks/useSourceProblems";
import { HistoryTabs } from "./components/HistoryTabs";
import { LibraryTabs } from "./components/LibraryTabs";
import { useLedger } from "./hooks/useLedger";
import { useOverviewShelf } from "./hooks/useOverviewShelf";
import { useStatistics } from "./hooks/useStatistics";
import { useCodecLabExperiments } from "./hooks/useCodecLabExperiments";
import { getAppRouteState } from "./lib/appRouteState";
import { createMediaExportUrl, createQualityExportUrl, fetchRemuxAdvice, type RemuxAdvicePayload } from "./lib/api";
import { DEFAULT_FILTERS, DEFAULT_QUALITY_FILTERS, EMPTY_PAYLOAD, EMPTY_SHELL } from "./lib/dashboardDefaults";
import {
  getPlatformHealth,
  getScopedFilters,
  hasActiveFilters,
} from "./lib/dashboardPresentation";
import { parseFiltersFromSearch, parseLedgerFiltersFromSearch, toLedgerRouteUrl, toRouteUrl } from "./lib/filterQuery";
import { currentRouteLocation, isDrawerHistoryState } from "./lib/drawerHistory";
import { getRouteFromPathname, isResultsRoute, ROUTE_PATHS, type WallDossier } from "./lib/navigation";
import { getLiveFreshness, getSystemSignal } from "./lib/systemSignal";
import { getPageCopy } from "./lib/routeConfig";
import type {
  DashboardFilters,
  DashboardRoute,
  LedgerFilters,
  QualityReportFilters,
} from "./lib/types";

export default function App() {
  const [route, setRoute] = useState<DashboardRoute>(() => getRouteFromPathname(window.location.pathname));
  // The query of De wand (/bibliotheek) is the wall's own, not the filters of the lists.
  const [filters, setFilters] = useState<DashboardFilters>(() =>
    route === "library" ? DEFAULT_FILTERS : parseFiltersFromSearch(window.location.search, DEFAULT_FILTERS),
  );
  const [globalSearch, setGlobalSearch] = useState(() => (route === "library" ? "" : parseFiltersFromSearch(window.location.search, DEFAULT_FILTERS).search));
  const [searchScope, setSearchScope] = useState<"all" | "films" | "series">("all");
  const [searchResultsQuery, setSearchResultsQuery] = useState<string | null>(null);
  // The search dialog; the shell opens it (its control, / and Ctrl/Cmd+K) and owns the return of focus.
  const [searchOpen, setSearchOpen] = useState(false);
  const previousRouteRef = useRef(route);
  // The address the app last showed. A pop that lands on the same address is a drawer's own history entry going
  // (Back closing it, or the drawer taking it away on close): it changes nothing and must not reset filters or search.
  const routeLocationRef = useRef(currentRouteLocation());
  // The query of De wand (kind, shelf, title, filters) while `library` is open; the wall reads it, App writes history.
  const [wallSearch, setWallSearch] = useState(() => (route === "library" ? window.location.search : ""));
  const [selectedFilmId, setSelectedFilmId] = useState<number | null>(null);
  const [selectedPriorityId, setSelectedPriorityId] = useState<number | null>(null);
  const [selectedSeriesId, setSelectedSeriesId] = useState<string | null>(null);
  // Per library route the id of the title the operator (or a search result) chose. The default first title is not a choice.
  const [chosenLibraryItems, setChosenLibraryItems] = useState<Record<"films" | "priorities" | "series", string | null>>({ films: null, priorities: null, series: null });
  const chooseLibraryItem = (libraryRoute: "films" | "priorities" | "series", id: number | string | null) =>
    setChosenLibraryItems((current) => ({ ...current, [libraryRoute]: id === null ? null : String(id) }));
  // Op grootte, Op titel, Covers or Lijst. The shelves ask the server for their order; the view is not a filter.
  const [storedLibraryView, setLibraryView] = useLibraryView();
  const fileView = normalizeLibraryView(storedLibraryView, FILE_VIEWS);
  const [sectionRequest, setSectionRequest] = useState(0);
  const [focusDecisions, setFocusDecisions] = useState(() => new URLSearchParams(location.search).get("focus") === "decide");
  const [qualityFilters, setQualityFilters] = useState<QualityReportFilters>(DEFAULT_QUALITY_FILTERS);
  const [selectedQualityId, setSelectedQualityId] = useState<string | null>(null);
  // The download comparison is small and read-only: read it once per visit to Kwaliteit, so its drawer can say
  // how many downloads have advice before it is opened.
  const [remuxAdvice, setRemuxAdvice] = useState<RemuxAdvicePayload | null>(null);
  useEffect(() => {
    if (route !== "quality") return;
    const controller = new AbortController();
    fetchRemuxAdvice(controller.signal).then(setRemuxAdvice).catch(() => undefined);
    return () => controller.abort();
  }, [route]);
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
  // The system signal (status, stages, Te doen) is shown on every route, so its sources are read on every route,
  // at their own polling speed and only while the tab is visible (useVisiblePolling). AuthGate renders App only
  // once signed in.
  const liveRoute = isOverviewRoute || isProcessingRoute;
  const settingsState = useSettingsShell({ enabled: true, pollIntervalMs: liveRoute || route === "settings" ? 15_000 : 60_000 });
  const qualityControlState = useQualityControl(true);
  const liveOperations = useLiveOperations(true, { tdarr: true, tdarrIntervalMs: liveRoute ? 15_000 : 60_000 });
  // Te doen counts the files that need a new source, from the same list Verwerking shows.
  const sourceProblems = useSourceProblems(true);
  const sourceProblemCount = countSourceProblems(sourceProblems);
  const { refresh: refreshQualityControl } = qualityControlState;
  const { refresh: refreshLive } = liveOperations;
  const { reload: reloadSourceProblems } = sourceProblems;
  // After a confirmed action the blocker line, the sentence and Te doen change at once, not at the next poll.
  // Forced: a poll that left before the action would otherwise answer with the state from before it.
  const onMutated = useCallback(() => {
    void refreshLive({ force: true });
    void refreshQualityControl({ background: true, force: true });
    void reloadSourceProblems();
  }, [refreshLive, refreshQualityControl, reloadSourceProblems]);
  const refreshSignal = useCallback(
    () => Promise.all([refreshQualityControl(), refreshLive(), reloadSourceProblems()]),
    [refreshLive, refreshQualityControl, reloadSourceProblems],
  );
  // Overzicht reads the library coverage too, so both pages count AV1 per physical file.
  const statisticsState = useStatistics(isStatisticsRoute || isOverviewRoute);
  const codecLabState = useCodecLabExperiments(isCodecLabRoute);
  const [ledgerFilters, setLedgerFilters] = useState<LedgerFilters>(() => parseLedgerFiltersFromSearch(window.location.search));
  const ledgerState = useLedger({ enabled: isLedgerRoute, filters: ledgerFilters });
  // The Overzicht shelf: the finished conversions and the candidates after the queue, read only on Overzicht.
  const overviewShelf = useOverviewShelf(isOverviewRoute);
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
    filters: getScopedFilters("films", withViewSort(deferredFilters, fileView)),
    selectedId: selectedFilmId,
    workspace: "films",
  });
  const prioritiesState = useMediaWorkspace({
    enabled: isPrioritiesRoute,
    filters: getScopedFilters("priorities", withViewSort(deferredFilters, fileView)),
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
  // A read that failed after an earlier success is stale: its last answer is not shown as current (Nachtvenster).
  const staleness = useMemo(() => ({
    tdarr: liveOperations.tdarrStale,
    quality: qualityControlState.stale,
    sourceProblems: sourceProblems.failed && sourceProblems.items !== null,
  }), [liveOperations.tdarrStale, qualityControlState.stale, sourceProblems.failed, sourceProblems.items]);
  // Computed once for every route; Overzicht shows the same Te doen list.
  const signal = useMemo(
    () => getSystemSignal(qualityControlState.data, liveOperations.data, shell, sourceProblemCount, staleness),
    [qualityControlState.data, liveOperations.data, shell, sourceProblemCount, staleness],
  );
  // The live dot on every route: "verouderd" as soon as the activity, Tdarr or the quality read is stale.
  const liveFreshness = useMemo(() => getLiveFreshness(
    { lastSuccessfulAt: liveOperations.lastSuccessfulAt, stale: liveOperations.stale },
    [
      { lastSuccessfulAt: liveOperations.tdarrLastSuccessfulAt, stale: liveOperations.tdarrStale },
      { lastSuccessfulAt: qualityControlState.lastSuccessfulAt, stale: qualityControlState.stale },
    ],
  ), [liveOperations.lastSuccessfulAt, liveOperations.stale, liveOperations.tdarrLastSuccessfulAt, liveOperations.tdarrStale, qualityControlState.lastSuccessfulAt, qualityControlState.stale]);
  const { loading, refreshing, refresh, hasData: hasRouteData } = getAppRouteState(route, {
    codecLab: codecLabState,
    films: filmsState,
    ledger: ledgerState,
    priorities: prioritiesState,
    quality: qualityState,
    qualityControl: qualityControlState,
    series: seriesState,
    settings: settingsState,
    signal: { refresh: refreshSignal },
    statistics: statisticsState,
  }, shell !== EMPTY_SHELL);
  const isHydrating = loading && !hasRouteData;
  const isRefreshing = refreshing || isHydrating;
  const displaySummary = shell === EMPTY_SHELL ? undefined : shell.summary;
  const displayFetchedAt = shell?.fetchedAt;
  const displaySyncState = shell?.syncState ?? EMPTY_PAYLOAD.syncState;
  const displayOperations = shell?.operations ?? EMPTY_PAYLOAD.operations;
  const displayWarnings = shell?.warnings ?? [];
  // The source status only: read errors of the dashboard's own data are named once, in the workspace, and stale live
  // or quality reads are shown by the live dot and the blocker line, on every route.
  const platformHealth = getPlatformHealth(isHydrating && !isCodecLabRoute, settingsState.error, displaySyncState, displayWarnings);
  const activeFilters = hasActiveFilters(filters);
  const displayPriorityCount = shell?.libraryCounts?.priorities ?? 0;
  const overviewPhysicalTotal = qualityControlState.data?.summary?.total ?? displaySummary?.total ?? 0;
  const seriesEntries = seriesState.data?.series ?? [];
  const isLibraryRoute = route === "series" || route === "films" || route === "priorities";
  const dashboardClassName =
    isLibraryRoute ? "dashboard dashboard--library" : isQualityRoute ? "dashboard dashboard--quality" : isProcessingRoute ? "dashboard dashboard--processing" : isStatisticsRoute ? "dashboard dashboard--statistics" : isLedgerRoute ? "dashboard dashboard--ledger" : isSettingsRoute ? "dashboard dashboard--settings" : isOverviewRoute ? "dashboard dashboard--overview" : route === "library" ? "dashboard dashboard--wall" : isCodecLabRoute ? "dashboard dashboard--lab" : "dashboard";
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
      // The query of De wand is the wall's alone: its `codec` or `status` are not the filters of the lists.
      if (nextRoute === "library") {
        setWallSearch(window.location.search);
        setRoute("library");
        return;
      }
      // Verwerking keeps its own tab in the query (`?tab=`); a history step that only changes that keeps the filters.
      if (nextRoute === "processing" && previousPathname === window.location.pathname) return;
      setFocusDecisions(new URLSearchParams(location.search).get("focus") === "decide");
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
    if (route === "settings" || route === "quality" || route === "processing" || route === "statistics" || route === "codecLab" || route === "library") {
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
    document.title = `${pageCopy.tab ? `${pageCopy.tab} · ` : ""}${pageCopy.heading} · Media Codec`;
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
      : routeToOpen === "library"
        ? `${nextPath}${suffix}`
      : routeToOpen === "settings" || routeToOpen === "quality" || routeToOpen === "processing" || routeToOpen === "statistics" || routeToOpen === "codecLab"
        ? `${nextPath}${suffix}`
        : toRouteUrl(nextPath, nextFilters);
    const currentUrl = currentRouteLocation() + window.location.hash;

    if (suffix === "?focus=decide" || suffix === "#stats-trend-title") setSectionRequest(n => n + 1);
    setFocusDecisions(suffix === "?focus=decide");
    if (routeToOpen === "library") setWallSearch(suffix);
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
    if (routeToOpen === route && suffix) {
      if (route === "processing") window.dispatchEvent(new Event("mcd:processing-section"));
      if (route === "settings") window.dispatchEvent(new HashChangeEvent("hashchange"));
    }
  }

  function routeHref(routeToOpen: DashboardRoute): string {
    if (routeToOpen === "ledger") return toLedgerRouteUrl(ROUTE_PATHS.ledger, ledgerFilters);
    if (routeToOpen === "settings" || routeToOpen === "quality" || routeToOpen === "processing" || routeToOpen === "statistics" || routeToOpen === "codecLab" || routeToOpen === "library") return ROUTE_PATHS[routeToOpen];
    return toRouteUrl(ROUTE_PATHS[routeToOpen], filters);
  }

  function followRoute(event: MouseEvent<HTMLAnchorElement>, destination: DashboardRoute) {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const menu = event.currentTarget.closest("details");
    if (menu) menu.open = false;
    // A route opened from the navigation starts plain: no pilot selection left over from Kwaliteit.
    setPilotReportIds([]);
    navigate(destination, filters);
  }

  /** The blocker line opens its route on the tab or section that holds the blocker. */
  function followBlocker(destination: DashboardRoute) {
    const suffix = blockerSuffix(signal);
    if (destination === "processing" && suffix) setPilotReportIds([]);
    navigate(destination, filters, suffix);
  }

  /** A step inside De wand: kind, shelf and title push a history entry, a filter replaces the current one. */
  function moveWall(search: string, mode: "push" | "replace") {
    const nextUrl = `${ROUTE_PATHS.library}${search}`;
    if (mode === "push") window.history.pushState({}, "", nextUrl);
    else window.history.replaceState({}, "", nextUrl);
    routeLocationRef.current = currentRouteLocation();
    setWallSearch(search);
  }

  /** "Dossier openen" on a zoomed shelf: the film or series becomes the choice of its list, as a search result does. */
  function openWallDossier(dossier: WallDossier) {
    if (dossier.route === "films") setSelectedFilmId(dossier.id);
    else setSelectedSeriesId(dossier.id);
    chooseLibraryItem(dossier.route, dossier.id);
    // The title as search keeps the chosen title in the list, so the choice holds.
    const nextFilters = { ...DEFAULT_FILTERS, search: dossier.title };
    setFilters(nextFilters);
    navigate(dossier.route, nextFilters);
  }

  // Results follow the typing: a short pause after the last key is the search, from two characters on.
  useEffect(() => {
    if (!searchOpen) return;
    const query = globalSearch.trim();
    const timer = window.setTimeout(() => setSearchResultsQuery(query.length >= 2 ? query : null), 250);
    return () => window.clearTimeout(timer);
  }, [globalSearch, searchOpen]);

  // Closing the search, however it closes, forgets the results of a search over all media.
  function changeSearchOpen(open: boolean) {
    setSearchOpen(open);
    if (!open) setSearchResultsQuery(null);
  }

  return (
    <AppShell
      globalSearch={globalSearch}
      gpu={getGpuStatus(liveOperations.data?.tdarr, liveOperations.tdarrStale)}
      live={liveFreshness}
      mainClassName={dashboardClassName}
      onBlockerNavigate={followBlocker}
      onFollowRoute={followRoute}
      onGlobalSearchChange={setGlobalSearch}
      onSearch={() => {
        if (searchScope === "all") { setSearchResultsQuery(globalSearch.trim()); return; }
        const nextFilters = { ...DEFAULT_FILTERS, search: globalSearch.trim() };
        setFilters(nextFilters);
        navigate(searchScope, nextFilters);
        changeSearchOpen(false);
      }}
      onSearchOpenChange={changeSearchOpen}
      onSearchScopeChange={setSearchScope}
      platformHealth={platformHealth}
      resetKey={route}
      route={route}
      routeHref={routeHref}
      searchOpen={searchOpen}
      searchResults={searchResultsQuery !== null ? <Suspense fallback={<RouteChunkFallback label="Zoeken laden…" />}><LibrarySearchResults query={searchResultsQuery} scope={searchScope} onSelect={(scope, search, selectedId) => { if (scope === "films") setSelectedFilmId(selectedId ? Number(selectedId) : null); else setSelectedSeriesId(selectedId ?? null); chooseLibraryItem(scope, selectedId || null); changeSearchOpen(false); const nextFilters = { ...DEFAULT_FILTERS, search }; setFilters(nextFilters); navigate(scope, nextFilters); }} /></Suspense> : null}
      searchScope={searchScope}
      signal={signal}
    >
      {/* Overzicht has one h1, the blocker or what runs (De plank); its Vernieuwen sits in the lead there. */}
      {route === "overview" ? null : <RouteHeader
        displayFetchedAt={displayFetchedAt}
        displaySummary={displaySummary}
        displaySyncState={displaySyncState}
        displayWarnings={displayWarnings}
        isHydrating={isHydrating}
        isRefreshing={isRefreshing}
        mediaExportUrl={mediaExportUrl}
        onRefresh={() => void refresh()}
        overviewPhysicalTotal={overviewPhysicalTotal}
        platformHealth={platformHealth}
        route={route}
      />}
        {route === "overview" ? (
          <>
            <OverviewWorkspace
              data={qualityControlState.data}
              error={qualityControlState.error}
              onRetry={() => { void qualityControlState.refresh(); }}
              onRefresh={() => void refresh()}
              refreshing={isRefreshing}
              retrying={qualityControlState.loading || qualityControlState.refreshing}
              // Overzicht reads the live state the way the signal does: an old Tdarr snapshot is not "Nu bezig", but
              // it is the last known shelf.
              live={liveOperations.data}
              tdarrStale={liveOperations.tdarrStale}
              freshness={liveFreshness}
              event={signal.event}
              ledger={overviewShelf.ledger}
              ledgerFailed={overviewShelf.ledgerFailed}
              ledgerSummary={overviewShelf.ledgerSummary}
              libraryCoverage={statisticsState.data?.library ?? null}
              onRetryLedger={overviewShelf.retryLedger}
              candidates={overviewShelf.candidates}
              candidatesUnknown={overviewShelf.candidatesUnknown}
              onOpenDossier={(title) => {
                setLedgerFilters({ search: title });
                navigate("ledger");
              }}
              onOpenHistory={() => navigate("ledger")}
              onOpenItem={(reportItemId) => {
                setQualityFilters({ ...DEFAULT_QUALITY_FILTERS, workflow: "all" });
                setSelectedQualityId(reportItemId);
                navigate("quality");
              }}
              onOpenProcessing={(tab) => { setPilotReportIds([]); navigate("processing", filters, tab === "queue" ? "?tab=nu&view=queue" : tab ? `?tab=${tab}` : ""); }}
              onOpenReview={() => { setSelectedQualityId(null); setQualityFilters(DEFAULT_QUALITY_FILTERS); navigate("quality", filters, "?focus=decide"); }}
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
              qualityStale={qualityControlState.stale}
              statusKind={signal.status}
              todo={signal.todo}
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
              openDecisions={getCurrentDecisionCount(qualityControlState.data, qualityControlState.stale)}
              sectionRequest={sectionRequest}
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

        {route === "library" ? <div className="bib-lead"><LibraryTabs onFollowRoute={followRoute} route={route} routeHref={routeHref} /></div> : null}
        {route === "library" ? (
          <Suspense fallback={<RouteChunkFallback label="De wand wordt geladen" shape="shelf" />}>
            <LibraryWallRoute
              onLocation={moveWall}
              onOpenDossier={openWallDossier}
              onOpenList={(listRoute, listFilters) => {
                const nextFilters = { ...DEFAULT_FILTERS, ...listFilters };
                setFilters(nextFilters);
                navigate(listRoute, nextFilters);
              }}
              search={wallSearch}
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
            onDecisionSaved={() => { void refresh(); onMutated(); }}
            onResetFilters={() => setFilters(DEFAULT_FILTERS)}
            onRetry={() => void refresh()}
            onSelectFilm={(id) => { setSelectedFilmId(id); chooseLibraryItem("films", id); }}
            onSelectPriority={(id) => { setSelectedPriorityId(id); chooseLibraryItem("priorities", id); }}
            onSelectSeries={(id) => { setSelectedSeriesId(id); chooseLibraryItem("series", id); }}
            onViewChange={setLibraryView}
            prioritiesState={prioritiesState}
            route={route}
            routeHref={routeHref}
            selectedFilmId={selectedFilmId}
            selectedPriorityId={selectedPriorityId}
            selectedSeriesId={selectedSeriesId}
            seriesState={seriesState}
            shell={shell}
            storedView={storedLibraryView}
            synced={displaySyncState.lastSuccessfulUpdateAt != null}
          />
        ) : null}

        {route === "quality" ? (
          <Suspense fallback={<RouteChunkFallback label="Kwaliteitsaudit wordt geladen" shape="shelf" />}>
  <QualityAuditWorkspace
              data={qualityState.data}
              dataMatchesFilters={qualityState.matchesFilters}
              error={qualityState.error}
              decisionCount={signal.stages.find((stage) => stage.id === "decide")?.count ?? null}
              liveDecisions={qualityControlState.data?.summary.decisions}
              analysisCount={signal.stages.find((stage) => stage.id === "analyse")?.count ?? null}
              focusDecisions={focusDecisions}
              sectionRequest={sectionRequest}
              filters={qualityFilters}
              loading={qualityState.loading}
              loadingMore={qualityState.loadingMore}
              collectionStep={qualityState.collectionStep}
              onFiltersChange={(nextFilters) => {
                setSelectedQualityId(null);
                setQualityFilters(nextFilters);
              }}
              onLoadMoreCollections={() => void qualityState.loadMoreCollections()}
              onPageChange={(page) => void qualityState.goToPage(page)}
              onRetry={() => void qualityState.refresh()}
              onSelect={setSelectedQualityId}
              selectedId={selectedQualityId}
              remuxAdvice={remuxAdvice}
              intelligence={qualityIntelligence}
              activity={liveOperations.data?.audit}
              onMutated={onMutated}
              onOpenProcessing={(reportItemIds) => { setPilotReportIds(reportItemIds ?? []); navigate("processing"); }}
            />
          </Suspense>
        ) : null}

        {route === "processing" ? (
          <Suspense fallback={<RouteChunkFallback label="Verwerking wordt geladen" shape="lying" />}>
            <ProcessingWorkspace sharedProblems={sourceProblems} qualityStale={qualityControlState.stale} data={qualityControlState.data} error={qualityControlState.error} loading={qualityControlState.loading} live={liveOperations.data} liveError={liveOperations.error} onMutated={onMutated} onRetry={() => { void qualityControlState.refresh(); }} pilotReportIds={pilotReportIds} tdarrStale={liveOperations.tdarrStale}
              // Verwerking shows the blocker as its heading (once mounted it claims it from the shell's blocker line).
              event={signal.event} freshness={liveFreshness} statusKind={signal.status} onFollowBlocker={() => { if (signal.event) followBlocker(signal.event.route); }} />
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
