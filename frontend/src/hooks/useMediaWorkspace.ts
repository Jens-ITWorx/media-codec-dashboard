import { startTransition, useEffect, useMemo, useRef, useState } from "react";

import { useDebouncedValue } from "./useDebouncedValue";
import { useVisiblePolling } from "./useVisiblePolling";
import { fetchMediaWorkspace } from "../lib/api";
import { persistShell, readCachedShell } from "../lib/shellCache";
import type { DashboardFilters, DashboardShellSnapshot, MediaWorkspacePayload } from "../lib/types";

const POLL_INTERVAL_MS = 15_000;
/** Ceiling of the backoff while the backend keeps failing (same order as the Tdarr poll). */
const POLL_MAX_INTERVAL_MS = 60_000;
const PAGE_SIZE = 100;
const MAX_API_PAGE_SIZE = 250;
/** Same quiet period as the search of Geschiedenis and Kwaliteit: one request per pause, not per keystroke. */
export const SEARCH_DEBOUNCE_MS = 350;

type UseMediaWorkspaceOptions = {
  enabled?: boolean;
  filters: DashboardFilters;
  selectedId: number | null;
  workspace: "films" | "priorities";
};

type UseMediaWorkspaceResult = {
  data: MediaWorkspacePayload | null;
  /** The last resolved result of an earlier query, kept while a new query is pending. Display only. */
  previousData: MediaWorkspacePayload | null;
  /** True while a new query is pending and `previousData` is still on screen. */
  updating: boolean;
  shell: DashboardShellSnapshot | null;
  error: string | null;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  refreshing: boolean;
  queryResolved: boolean;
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
 * (already loaded with "Meer laden") stay, minus rows that moved into the fresh first page.
 */
export function mergeFirstPage(
  current: MediaWorkspacePayload,
  firstPage: MediaWorkspacePayload,
  selectedId: number | null,
): MediaWorkspacePayload {
  const freshIds = new Set(firstPage.items.map((item) => item.id));
  const items = [
    ...firstPage.items,
    ...current.items.slice(PAGE_SIZE).filter((item) => !freshIds.has(item.id)),
  ];
  const selectedItem = selectedId == null
    ? firstPage.selectedItem
    : (firstPage.selectedItem?.id === selectedId ? firstPage.selectedItem : null)
      ?? items.find((item) => item.id === selectedId)
      ?? firstPage.selectedItem;

  return {
    ...firstPage,
    activeItemId: selectedItem?.id ?? firstPage.activeItemId,
    items,
    page: firstPage.page
      ? {
          ...firstPage.page,
          hasMore: items.length < firstPage.visibleCount,
          limit: items.length,
          offset: 0,
          returned: items.length,
        }
      : undefined,
    selectedItem,
  };
}

export function useMediaWorkspace({
  enabled = false,
  filters: inputFilters,
  selectedId,
  workspace,
}: UseMediaWorkspaceOptions): UseMediaWorkspaceResult {
  const debouncedSearch = useDebouncedValue(inputFilters.search, SEARCH_DEBOUNCE_MS, enabled);
  const filters = useMemo(
    () => (debouncedSearch === inputFilters.search ? inputFilters : { ...inputFilters, search: debouncedSearch }),
    [debouncedSearch, inputFilters],
  );
  const [shell, setShell] = useState<DashboardShellSnapshot | null>(() => readCachedShell());
  const [data, setData] = useState<MediaWorkspacePayload | null>(null);
  const [resolvedKey, setResolvedKey] = useState<string | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const dataRef = useRef<MediaWorkspacePayload | null>(data);
  const activeRequestRef = useRef<ActiveRequest | null>(null);
  const requestSequenceRef = useRef(0);
  /** The last failed list load of a query (not "Meer laden"), or null after a success; the poll rethrows it to back off. */
  const loadFailureRef = useRef<{ key: string; message: string } | null>(null);
  const requestKey = useMemo(
    () => JSON.stringify({ filters, workspace }),
    [filters, workspace],
  );
  const currentRequestKeyRef = useRef(requestKey);
  const selectedIdRef = useRef(selectedId);

  useEffect(() => {
    dataRef.current = data;
  }, [data]);

  useEffect(() => {
    currentRequestKeyRef.current = requestKey;
  }, [requestKey]);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  function cancelActiveRequest(): void {
    const activeRequest = activeRequestRef.current;
    activeRequestRef.current = null;
    activeRequest?.controller.abort();
  }

  async function fetchLoadedRange(count: number, signal: AbortSignal): Promise<MediaWorkspacePayload> {
    const requestedCount = Math.max(PAGE_SIZE, count);
    const items: MediaWorkspacePayload["items"] = [];
    const seenIds = new Set<number>();
    let firstPayload: MediaWorkspacePayload | null = null;
    let latestPayload: MediaWorkspacePayload | null = null;
    let offset = 0;

    while (offset < requestedCount) {
      const limit = Math.min(MAX_API_PAGE_SIZE, requestedCount - offset);
      const payload = await fetchMediaWorkspace({
        filters,
        limit,
        offset,
        selectedId: selectedIdRef.current,
        signal,
        workspace,
      });

      firstPayload ??= payload;
      latestPayload = payload;

      for (const item of payload.items) {
        if (!seenIds.has(item.id)) {
          seenIds.add(item.id);
          items.push(item);
        }
      }

      if (!payload.page?.hasMore || payload.items.length === 0) {
        break;
      }

      offset += payload.items.length;
    }

    if (!firstPayload || !latestPayload) {
      throw new Error("De bibliotheek gaf geen pagina terug. Probeer opnieuw.");
    }

    const activeSelection = selectedIdRef.current == null
      ? null
      : items.find((item) => item.id === selectedIdRef.current) ?? null;

    return {
      ...latestPayload,
      activeItemId: activeSelection?.id ?? firstPayload.activeItemId,
      items,
      page: latestPayload.page
        ? {
            ...latestPayload.page,
            hasMore: items.length < latestPayload.visibleCount,
            limit: requestedCount,
            offset: 0,
            returned: items.length,
          }
        : undefined,
      selectedItem: activeSelection ?? firstPayload.selectedItem,
    };
  }

  async function loadMediaWorkspace(
    nextRequestKey = requestKey,
    options: { append?: boolean; background?: boolean; offset?: number; reset?: boolean } = {},
  ): Promise<void> {
    if (!enabled || nextRequestKey !== currentRequestKeyRef.current) {
      return;
    }

    if (options.background === true && activeRequestRef.current) {
      return;
    }

    cancelActiveRequest();

    const controller = new AbortController();
    const requestId = ++requestSequenceRef.current;
    activeRequestRef.current = { controller, id: requestId };

    const hasSnapshot = dataRef.current !== null;
    const isAppend = options.append === true;
    // A background tick refreshes only the first page and keeps the pages loaded with "Meer laden";
    // re-downloading every loaded page each 15 s grows with the list. A manual refresh still reloads all.
    const loadedCount = dataRef.current?.items.length ?? 0;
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
        ? await fetchMediaWorkspace({
            filters,
            limit: PAGE_SIZE,
            offset: options.offset ?? 0,
            selectedId: selectedIdRef.current,
            signal: controller.signal,
            workspace,
          })
        : await fetchLoadedRange(
            options.reset === true || isWindow ? PAGE_SIZE : (dataRef.current?.items.length ?? PAGE_SIZE),
            controller.signal,
          );

      const isLatestRequest =
        activeRequestRef.current?.id === requestId && nextRequestKey === currentRequestKeyRef.current;

      if (!isLatestRequest) {
        return;
      }

      try {
        persistShell(payload.shell);
      } catch {
        // Storage quota should never block a successful workspace refresh.
      }

      startTransition(() => {
        setData((currentData) => {
          if (isWindow && currentData) {
            const nextData = mergeFirstPage(currentData, payload, selectedIdRef.current);
            dataRef.current = nextData;
            return nextData;
          }

          if (!isAppend || !currentData) {
            dataRef.current = payload;
            return payload;
          }

          const seenIds = new Set(currentData.items.map((item) => item.id));
          const nextItems = [
            ...currentData.items,
            ...payload.items.filter((item) => !seenIds.has(item.id)),
          ];
          const nextData: MediaWorkspacePayload = {
            ...payload,
            activeItemId: currentData.activeItemId,
            items: nextItems,
            page: payload.page
              ? {
                  ...payload.page,
                  offset: 0,
                  returned: nextItems.length,
                }
              : undefined,
            selectedItem: currentData.selectedItem,
          };

          dataRef.current = nextData;
          return nextData;
        });
        setShell(payload.shell);
        if (!isAppend) loadFailureRef.current = null;
        setResolvedKey(nextRequestKey);
        setError(null);
        setErrorKey(null);
      });
    } catch (caughtError) {
      const isLatestRequest =
        activeRequestRef.current?.id === requestId && nextRequestKey === currentRequestKeyRef.current;

      if (!isLatestRequest || isAbortError(caughtError)) {
        return;
      }

      const message = caughtError instanceof Error ? caughtError.message : "De bibliotheek kon niet worden geladen.";
      if (!isAppend) loadFailureRef.current = { key: nextRequestKey, message };
      startTransition(() => { setError(message); setErrorKey(nextRequestKey); });
    } finally {
      if (activeRequestRef.current?.id === requestId) {
        activeRequestRef.current = null;
        startTransition(() => {
          setLoading(false);
          setLoadingMore(false);
          setRefreshing(false);
        });
      }
    }
  }

  useEffect(() => {
    if (!enabled) {
      cancelActiveRequest();
      startTransition(() => {
        setLoading(false);
        setLoadingMore(false);
        setRefreshing(false);
      });
      return;
    }

    void loadMediaWorkspace(requestKey, { reset: true });

    return () => {
      cancelActiveRequest();
    };
  }, [enabled, requestKey]);

  // A failing backend is polled less often: the tick rethrows after the error state is set.
  useVisiblePolling(
    async () => {
      await loadMediaWorkspace(requestKey, { background: true });
      // Only a failure of the query on screen counts; an earlier search or a failed "Meer laden" does not.
      const failure = loadFailureRef.current;
      if (failure && failure.key === requestKey) throw new Error(failure.message);
    },
    { enabled, intervalMs: POLL_INTERVAL_MS, maxIntervalMs: POLL_MAX_INTERVAL_MS },
  );

  // While the search is still settling the resolved list belongs to an older query: it is shown as previous data only.
  const queryResolved = resolvedKey === requestKey && debouncedSearch === inputFilters.search;
  const currentError = errorKey === requestKey ? error : null;
  const previousData = !queryResolved && currentError === null ? data : null;
  return {
    data: queryResolved ? data : null,
    previousData,
    updating: enabled && previousData !== null,
    shell,
    error: currentError,
    queryResolved,
    hasMore: queryResolved && (data?.page?.hasMore ?? false),
    loading: loading || (enabled && !queryResolved && currentError === null),
    loadingMore,
    loadMore: () => queryResolved ?
      loadMediaWorkspace(requestKey, {
        append: true,
        offset: dataRef.current?.items.length ?? 0,
      }) : Promise.resolve(),
    refreshing,
    refresh: () => loadMediaWorkspace(requestKey),
  };
}
