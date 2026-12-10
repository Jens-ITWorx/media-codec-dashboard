import type { LibraryRefinements } from "../lib/libraryRefinements";
import { startTransition, useEffect, useMemo, useRef, useState } from "react";

import { useDebouncedValue } from "./useDebouncedValue";
import { SEARCH_DEBOUNCE_MS } from "./useMediaWorkspace";
import { useVisiblePolling } from "./useVisiblePolling";
import { fetchSeriesDetail, fetchSeriesWorkspace } from "../lib/api";
import { persistShell, readCachedShell } from "../lib/shellCache";
import type {
  Codec,
  DashboardFilters,
  DashboardShellSnapshot,
  DashboardStatus,
  SeriesDetailPayload,
  SeriesWorkspacePayload,
} from "../lib/types";

const POLL_INTERVAL_MS = 15_000;
/** Ceiling of the backoff while the backend keeps failing (same order as the Tdarr poll). */
const POLL_MAX_INTERVAL_MS = 60_000;
const PAGE_SIZE = 100;
const MAX_API_PAGE_SIZE = 250;

type UseSeriesWorkspaceOptions = LibraryRefinements & {
  codec: Codec | "all";
  enabled?: boolean;
  search: string;
  selectedId: string | null;
  status: DashboardStatus | "all";
  sort: DashboardFilters["sort"];
  direction: DashboardFilters["direction"];
};

type UseSeriesWorkspaceResult = {
  data: SeriesWorkspacePayload | null;
  /** The last resolved list of an earlier query, kept while a new query is pending. Display only, without detail. */
  previousData: SeriesWorkspacePayload | null;
  /** True while a new query is pending and `previousData` is still on screen. */
  updating: boolean;
  shell: DashboardShellSnapshot | null;
  error: string | null;
  detailError: string | null;
  detailLoading: boolean;
  loading: boolean;
  loadingMore: boolean;
  refreshing: boolean;
  queryResolved: boolean;
  hasMore: boolean;
  loadMore: () => Promise<void>;
  refresh: () => Promise<void>;
};

type ActiveRequest = {
  controller: AbortController;
  id: number;
};

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (typeof error === "object" && error !== null && "name" in error && error.name === "AbortError")
  );
}

/**
 * Lays a freshly fetched first page over a longer loaded list: the first page is replaced, the further pages
 * (already loaded with "Meer laden") stay, minus series that moved into the fresh first page.
 */
export function mergeFirstSeriesPage(
  current: SeriesWorkspacePayload,
  firstPage: SeriesWorkspacePayload,
  selectedId: string | null,
): SeriesWorkspacePayload {
  const freshIds = new Set(firstPage.series.map((item) => item.id));
  const series = [
    ...firstPage.series,
    ...current.series.slice(PAGE_SIZE).filter((item) => !freshIds.has(item.id)),
  ];
  const preferredActiveId = selectedId ?? current.activeSeriesId ?? firstPage.activeSeriesId;
  const activeSeriesId =
    preferredActiveId && series.some((item) => item.id === preferredActiveId)
      ? preferredActiveId
      : firstPage.activeSeriesId;

  return {
    ...firstPage,
    activeSeriesId,
    page: {
      ...firstPage.page,
      hasMore: series.length < firstPage.visibleCount,
      limit: series.length,
      offset: 0,
      returned: series.length,
    },
    selectedSeries: null,
    series,
  };
}

export function useSeriesWorkspace({
  codec,
  resolution, hdr, workflow, imported, importedFrom, importedTo,
  enabled = false,
  search: inputSearch,
  selectedId,
  status,
  sort,
  direction,
}: UseSeriesWorkspaceOptions): UseSeriesWorkspaceResult {
  const search = useDebouncedValue(inputSearch, SEARCH_DEBOUNCE_MS, enabled);
  const [shell, setShell] = useState<DashboardShellSnapshot | null>(() => readCachedShell());
  const [listData, setListData] = useState<SeriesWorkspacePayload | null>(null);
  const [resolvedListKey, setResolvedListKey] = useState<string | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [detailResult, setDetailResult] = useState<SeriesDetailPayload | null>(null);
  const [resolvedDetailKey, setResolvedDetailKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [detailPending, setDetailPending] = useState(false);

  const listDataRef = useRef<SeriesWorkspacePayload | null>(listData);
  const detailResultRef = useRef<SeriesDetailPayload | null>(detailResult);
  const resolvedDetailKeyRef = useRef<string | null>(resolvedDetailKey);
  const selectedIdRef = useRef(selectedId);
  const activeListRequestRef = useRef<ActiveRequest | null>(null);
  const activeDetailRequestRef = useRef<ActiveRequest | null>(null);
  const listRequestSequenceRef = useRef(0);
  /** The last failed list load of a query (not "Meer laden"), or null after a success; the poll rethrows it to back off. */
  const listFailureRef = useRef<{ key: string; message: string } | null>(null);
  const detailRequestSequenceRef = useRef(0);

  const listRequestKey = useMemo(
    () => JSON.stringify({ codec, search, status, sort, direction, resolution, hdr, workflow, imported, importedFrom, importedTo }),
    [codec, search, status, sort, direction, resolution, hdr, workflow, imported, importedFrom, importedTo],
  );
  const currentListRequestKeyRef = useRef(listRequestKey);
  // While the search is still settling the resolved list belongs to an older query: it is shown as previous data only.
  const queryResolved = resolvedListKey === listRequestKey && search === inputSearch;
  const detailTargetId = selectedId ?? (queryResolved ? listData?.activeSeriesId : null) ?? null;
  const detailRequestKey = useMemo(
    () => JSON.stringify({ listRequestKey, selectedId: detailTargetId }),
    [detailTargetId, listRequestKey],
  );
  const currentDetailRequestKeyRef = useRef(detailRequestKey);

  useEffect(() => {
    listDataRef.current = listData;
  }, [listData]);

  useEffect(() => {
    currentListRequestKeyRef.current = listRequestKey;
  }, [listRequestKey]);

  useEffect(() => {
    currentDetailRequestKeyRef.current = detailRequestKey;
  }, [detailRequestKey]);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  const detailIsCurrent = resolvedDetailKey === detailRequestKey;
  const data = useMemo<SeriesWorkspacePayload | null>(() => {
    if (!listData || !queryResolved) {
      return null;
    }

    return {
      ...listData,
      activeSeriesId: detailIsCurrent
        ? (detailResult?.activeSeriesId ?? detailTargetId ?? listData.activeSeriesId)
        : (detailTargetId ?? listData.activeSeriesId),
      selectedSeries: detailIsCurrent ? (detailResult?.selectedSeries ?? null) : null,
    };
  }, [detailIsCurrent, detailResult, detailTargetId, listData, queryResolved]);

  function cancelListRequest(): void {
    const activeRequest = activeListRequestRef.current;
    activeListRequestRef.current = null;
    activeRequest?.controller.abort();
  }

  function cancelDetailRequest(): void {
    const activeRequest = activeDetailRequestRef.current;
    activeDetailRequestRef.current = null;
    activeRequest?.controller.abort();
  }

  async function fetchLoadedListRange(count: number, signal: AbortSignal): Promise<SeriesWorkspacePayload> {
    const requestedCount = Math.max(PAGE_SIZE, count);
    const series: SeriesWorkspacePayload["series"] = [];
    const seenIds = new Set<string>();
    let firstPayload: SeriesWorkspacePayload | null = null;
    let latestPayload: SeriesWorkspacePayload | null = null;
    let offset = 0;

    while (offset < requestedCount) {
      const limit = Math.min(MAX_API_PAGE_SIZE, requestedCount - offset);
      const payload = await fetchSeriesWorkspace({
        resolution, hdr, workflow, imported, importedFrom, importedTo,
        codec,
        direction,
        includeItems: false,
        limit,
        offset,
        search,
        selectedId: selectedIdRef.current,
        signal,
        sort,
        status,
      });

      firstPayload ??= payload;
      latestPayload = payload;

      for (const item of payload.series) {
        if (!seenIds.has(item.id)) {
          seenIds.add(item.id);
          series.push(item);
        }
      }

      if (!payload.page.hasMore || payload.series.length === 0) {
        break;
      }

      offset += payload.series.length;
    }

    if (!firstPayload || !latestPayload) {
      throw new Error("De seriebibliotheek gaf geen pagina terug. Probeer opnieuw.");
    }

    const preferredActiveId =
      selectedIdRef.current ??
      listDataRef.current?.activeSeriesId ??
      firstPayload.activeSeriesId;
    const activeSeriesId =
      preferredActiveId && series.some((item) => item.id === preferredActiveId)
        ? preferredActiveId
        : firstPayload.activeSeriesId;

    return {
      ...latestPayload,
      activeSeriesId,
      page: {
        ...latestPayload.page,
        hasMore: series.length < latestPayload.visibleCount,
        limit: requestedCount,
        offset: 0,
        returned: series.length,
      },
      selectedSeries: null,
      series,
    };
  }

  async function loadSeriesList(
    nextRequestKey = listRequestKey,
    options: { append?: boolean; background?: boolean; offset?: number; reset?: boolean } = {},
  ): Promise<void> {
    if (!enabled || nextRequestKey !== currentListRequestKeyRef.current) {
      return;
    }

    if (options.background === true && activeListRequestRef.current) {
      return;
    }

    cancelListRequest();

    const controller = new AbortController();
    const requestId = ++listRequestSequenceRef.current;
    activeListRequestRef.current = { controller, id: requestId };

    const hasSnapshot = listDataRef.current !== null;
    const isAppend = options.append === true;
    // A background tick refreshes only the first page and keeps the pages loaded with "Meer laden";
    // re-downloading every loaded page each 15 s grows with the list. A manual refresh still reloads all.
    const loadedCount = listDataRef.current?.series.length ?? 0;
    const isWindow = !isAppend && options.background === true && loadedCount > PAGE_SIZE;

    startTransition(() => {
      if (isAppend) {
        setLoadingMore(true);
      } else {
        setLoadingMore(false);

        if (options.background === true && hasSnapshot) {
          setLoading(false);
          setRefreshing(false);
        } else if (hasSnapshot) {
          setLoading(false);
          setRefreshing(true);
        } else {
          setLoading(true);
          setRefreshing(false);
        }
      }
    });

    try {
      const payload = isAppend
        ? await fetchSeriesWorkspace({
        resolution, hdr, workflow, imported, importedFrom, importedTo,
            codec,
            direction,
            includeItems: false,
            limit: PAGE_SIZE,
            offset: options.offset ?? 0,
            search,
            selectedId: selectedIdRef.current,
            signal: controller.signal,
            sort,
            status,
          })
        : await fetchLoadedListRange(
            options.reset === true || isWindow ? PAGE_SIZE : (listDataRef.current?.series.length ?? PAGE_SIZE),
            controller.signal,
          );

      const isLatestRequest =
        activeListRequestRef.current?.id === requestId &&
        nextRequestKey === currentListRequestKeyRef.current;

      if (!isLatestRequest) {
        return;
      }

      try {
        persistShell(payload.shell);
      } catch {
        // Storage quota should never block a successful series refresh.
      }

      startTransition(() => {
        setListData((currentData) => {
          if (isWindow && currentData) {
            const nextData = mergeFirstSeriesPage(currentData, payload, selectedIdRef.current);
            listDataRef.current = nextData;
            return nextData;
          }

          if (!isAppend || !currentData) {
            const nextData = { ...payload, selectedSeries: null };
            listDataRef.current = nextData;
            return nextData;
          }

          const seenIds = new Set(currentData.series.map((item) => item.id));
          const nextSeries = [
            ...currentData.series,
            ...payload.series.filter((item) => !seenIds.has(item.id)),
          ];
          const nextData: SeriesWorkspacePayload = {
            ...payload,
            activeSeriesId: currentData.activeSeriesId,
            page: {
              ...payload.page,
              offset: 0,
              returned: nextSeries.length,
            },
            selectedSeries: null,
            series: nextSeries,
          };

          listDataRef.current = nextData;
          return nextData;
        });
        setShell(payload.shell);
        if (!isAppend) listFailureRef.current = null;
        setResolvedListKey(nextRequestKey);
        setError(null);
        setErrorKey(null);
      });
    } catch (caughtError) {
      const isLatestRequest =
        activeListRequestRef.current?.id === requestId &&
        nextRequestKey === currentListRequestKeyRef.current;

      if (!isLatestRequest || isAbortError(caughtError)) {
        return;
      }

      const message = caughtError instanceof Error ? caughtError.message : "De seriebibliotheek kon niet worden geladen.";
      if (!isAppend) listFailureRef.current = { key: nextRequestKey, message };
      startTransition(() => { setError(message); setErrorKey(nextRequestKey); });
    } finally {
      if (activeListRequestRef.current?.id === requestId) {
        activeListRequestRef.current = null;
        startTransition(() => {
          setLoading(false);
          setLoadingMore(false);
          setRefreshing(false);
        });
      }
    }
  }

  async function loadSeriesDetail(
    nextRequestKey: string,
    nextSelectedId: string | null,
    options: { background?: boolean } = {},
  ): Promise<void> {
    if (
      !enabled ||
      !nextSelectedId ||
      nextRequestKey !== currentDetailRequestKeyRef.current
    ) {
      return;
    }

    if (options.background === true && activeDetailRequestRef.current) {
      return;
    }

    cancelDetailRequest();

    const controller = new AbortController();
    const requestId = ++detailRequestSequenceRef.current;
    activeDetailRequestRef.current = { controller, id: requestId };
    const hasCurrentDetailSnapshot =
      resolvedDetailKeyRef.current === nextRequestKey &&
      detailResultRef.current?.selectedSeries?.id === nextSelectedId;

    if (options.background !== true || !hasCurrentDetailSnapshot) {
      startTransition(() => setDetailPending(true));
    }

    try {
      const payload = await fetchSeriesDetail({
        resolution, hdr, workflow, imported, importedFrom, importedTo,
        codec,
        direction,
        search,
        selectedId: nextSelectedId,
        signal: controller.signal,
        sort,
        status,
      });
      const isLatestRequest =
        activeDetailRequestRef.current?.id === requestId &&
        nextRequestKey === currentDetailRequestKeyRef.current;

      if (!isLatestRequest) {
        return;
      }

      detailResultRef.current = payload;
      resolvedDetailKeyRef.current = nextRequestKey;
      startTransition(() => {
        setDetailResult(payload);
        setResolvedDetailKey(nextRequestKey);
        setDetailError(null);
      });
    } catch (caughtError) {
      const isLatestRequest =
        activeDetailRequestRef.current?.id === requestId &&
        nextRequestKey === currentDetailRequestKeyRef.current;

      if (!isLatestRequest || isAbortError(caughtError)) {
        return;
      }

      const message = caughtError instanceof Error ? caughtError.message : "De afleveringen van deze serie konden niet worden geladen.";
      const preserveCurrentDetail = options.background === true && hasCurrentDetailSnapshot;

      if (!preserveCurrentDetail) {
        detailResultRef.current = null;
        resolvedDetailKeyRef.current = nextRequestKey;
      }

      startTransition(() => {
        if (!preserveCurrentDetail) {
          setDetailResult(null);
          setResolvedDetailKey(nextRequestKey);
        }
        setDetailError(message);
      });
    } finally {
      if (activeDetailRequestRef.current?.id === requestId) {
        activeDetailRequestRef.current = null;
        startTransition(() => setDetailPending(false));
      }
    }
  }

  useEffect(() => {
    if (!enabled) {
      cancelListRequest();
      startTransition(() => {
        setLoading(false);
        setLoadingMore(false);
        setRefreshing(false);
      });
      return;
    }

    void loadSeriesList(listRequestKey, { reset: true });

    return () => {
      cancelListRequest();
    };
  }, [enabled, listRequestKey]);

  // A failing backend is polled less often: the tick rethrows after the error state is set.
  useVisiblePolling(
    async () => {
      await loadSeriesList(listRequestKey, { background: true });
      // Only a failure of the query on screen counts; an earlier search or a failed "Meer laden" does not.
      const failure = listFailureRef.current;
      if (failure && failure.key === listRequestKey) throw new Error(failure.message);
    },
    { enabled, intervalMs: POLL_INTERVAL_MS, maxIntervalMs: POLL_MAX_INTERVAL_MS },
  );

  useEffect(() => {
    if (!enabled || !detailTargetId) {
      cancelDetailRequest();
      detailResultRef.current = null;
      resolvedDetailKeyRef.current = detailRequestKey;
      startTransition(() => {
        setDetailError(null);
        setDetailPending(false);
        setDetailResult(null);
        setResolvedDetailKey(detailRequestKey);
      });
      return;
    }

    void loadSeriesDetail(detailRequestKey, detailTargetId);

    return () => {
      cancelDetailRequest();
    };
  }, [detailRequestKey, detailTargetId, enabled]);

  useVisiblePolling(
    () => detailTargetId == null ? undefined : loadSeriesDetail(detailRequestKey, detailTargetId, { background: true }),
    { enabled: enabled && detailTargetId != null, intervalMs: POLL_INTERVAL_MS },
  );

  const currentError = errorKey === listRequestKey ? error : null;
  const previousData = useMemo(
    () => (!queryResolved && currentError === null && listData ? { ...listData, selectedSeries: null } : null),
    [currentError, listData, queryResolved],
  );
  return {
    data,
    previousData,
    updating: enabled && previousData !== null,
    shell,
    error: currentError,
    queryResolved,
    detailError: detailIsCurrent ? detailError : null,
    detailLoading: detailTargetId !== null && (!detailIsCurrent || detailPending),
    hasMore: data?.page.hasMore ?? false,
    loading: loading || (enabled && !queryResolved && currentError === null),
    loadingMore,
    loadMore: () => queryResolved ?
      loadSeriesList(listRequestKey, {
        append: true,
        offset: listDataRef.current?.series.length ?? 0,
      }) : Promise.resolve(),
    refreshing,
    refresh: async () => {
      await Promise.all([
        loadSeriesList(listRequestKey),
        loadSeriesDetail(detailRequestKey, detailTargetId),
      ]);
    },
  };
}
