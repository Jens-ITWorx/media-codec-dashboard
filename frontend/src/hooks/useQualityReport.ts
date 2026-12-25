import { startTransition, useEffect, useMemo, useRef, useState } from "react";

import { fetchQualityReport } from "../lib/api";
import type { QualityReportFilters, QualityReportWorkspace } from "../lib/types";
import { useVisiblePolling } from "./useVisiblePolling";
import { useVisibleWarmup } from "./useVisibleWarmup";

const PAGE_SIZE = 25;
const QUALITY_WARMUP_RETRY_DELAYS = [2_500, 4_000] as const;
const POLL_INTERVAL_MS = 30_000;
/** Ceiling of the backoff while the report keeps failing. */
const POLL_MAX_INTERVAL_MS = 120_000;

function preferredCollectionStep(): number {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(max-width: 700px)").matches ? 12 : 24;
}

export function useQualityReport(options: {
  enabled: boolean;
  filters: QualityReportFilters;
  selectedId: string | null;
}) {
  const [data, setData] = useState<QualityReportWorkspace | null>(null);
  const [loadedFiltersKey, setLoadedFiltersKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(options.enabled);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [page, setPage] = useState(0);
  const collectionStep = preferredCollectionStep();
  const [collectionLimit, setCollectionLimit] = useState(collectionStep);
  const [debouncedSearch, setDebouncedSearch] = useState(options.filters.search);
  const loadedQueryRef = useRef<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);
  const dataRef = useRef<QualityReportWorkspace | null>(null);
  /** The id of the request still running, or null; a poll tick skips while an operator's request runs. */
  const inFlightRef = useRef<number | null>(null);
  /** True after the latest request failed; the poll rethrows it so the backoff engages. */
  const failedRef = useRef(false);

  useEffect(() => { dataRef.current = data; }, [data]);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(options.filters.search), 350);
    return () => window.clearTimeout(timer);
  }, [options.filters.search]);
  const effectiveFilters = useMemo(
    () => ({ ...options.filters, search: debouncedSearch }),
    [
      debouncedSearch,
      options.filters.codec,
      options.filters.collection,
      options.filters.deep,
      options.filters.direction,
      options.filters.hdr,
      options.filters.minPriority,
      options.filters.mediaKind,
      options.filters.sort,
      options.filters.workflow,
      options.filters.decision,
      options.filters.sourceReason,
      options.filters.playback,
      options.filters.av1Health,
      options.filters.evidence,
    ],
  );
  const warmupKey = useMemo(
    () => JSON.stringify({ filters: effectiveFilters, collectionLimit }),
    [collectionLimit, effectiveFilters],
  );

  async function load(loadOptions: { background?: boolean; incremental?: boolean; page?: number; collectionLimit?: number; poll?: boolean } = {}): Promise<void> {
    if (!options.enabled) return;
    // A background tick must not abort a page change, "Meer laden" or a refresh that is still running.
    if (loadOptions.poll === true && inFlightRef.current !== null) return;
    const requestedPage = Math.max(0, loadOptions.page ?? page);
    controllerRef.current?.abort();
    const controller = new AbortController();
    const requestId = requestIdRef.current + 1;
    controllerRef.current = controller;
    requestIdRef.current = requestId;
    inFlightRef.current = requestId;
    const current = dataRef.current;

    startTransition(() => {
      if (current) setRefreshing(loadOptions.background !== true && loadOptions.incremental !== true);
      else setLoading(true);
    });

    try {
      const payload = await fetchQualityReport({
        filters: effectiveFilters,
        collectionLimit: loadOptions.collectionLimit ?? collectionLimit,
        limit: PAGE_SIZE,
        offset: requestedPage * PAGE_SIZE,
        selectedId: options.selectedId,
        signal: controller.signal,
      });
      if (controller.signal.aborted || requestIdRef.current !== requestId) return;
      failedRef.current = false;
      startTransition(() => {
        dataRef.current = payload;
        setData(payload);
        setLoadedFiltersKey(JSON.stringify(effectiveFilters));
        setPage(requestedPage);
        setError(null);
        setLoading(false);
        setRefreshing(false);
        setLoadingMore(false);
      });
    } catch (caught) {
      if (controller.signal.aborted || requestIdRef.current !== requestId) return;
      failedRef.current = true;
      startTransition(() => {
        setError(caught instanceof Error ? caught.message : "Het kwaliteitsrapport kon niet worden geladen.");
        setLoading(false);
        setRefreshing(false);
        setLoadingMore(false);
      });
    } finally {
      if (inFlightRef.current === requestId) inFlightRef.current = null;
    }
  }

  useEffect(() => {
    if (!options.enabled) {
      loadedQueryRef.current = null;
      controllerRef.current?.abort();
      inFlightRef.current = null;
      setLoading(false);
      setRefreshing(false);
      return;
    }
    const filtersKey = JSON.stringify(effectiveFilters);
    if (loadedQueryRef.current === filtersKey) {
      // Only the selected file changed: fetch its dossier on the page the operator is on. If these filters never
      // loaded (their first load failed or was cut short), the page still belongs to the old filters: start at 1.
      void load({ background: true, ...(loadedFiltersKey === filtersKey ? {} : { page: 0 }) });
    } else {
      // New filters start on page 1 with the first step of titles, not the count grown under the old filters.
      loadedQueryRef.current = filtersKey;
      setCollectionLimit(collectionStep);
      void load({ page: 0, collectionLimit: collectionStep });
    }
    return () => controllerRef.current?.abort();
  }, [options.enabled, effectiveFilters, options.selectedId]);

  // Production reports are parsed off the request thread. Warm the first
  // bounded page while the user is elsewhere so Kwaliteit usually opens from
  // an already-normalized projection instead of waiting for the large report.
  // The shared warmup lifecycle preserves the three-attempt budget, does not
  // spend attempts in hidden tabs and serializes overlapping visibility events.
  useVisibleWarmup({
    enabled: !options.enabled,
    ready: data?.available === true,
    initialDelayMs: 1_800,
    resetKey: warmupKey,
    retryDelaysMs: QUALITY_WARMUP_RETRY_DELAYS,
    warm: async (signal) => {
      if (dataRef.current?.available) return true;
      const payload = await fetchQualityReport({
        filters: effectiveFilters,
        collectionLimit,
        limit: PAGE_SIZE,
        offset: 0,
        selectedId: null,
        signal,
      });
      if (signal.aborted || dataRef.current?.available) return true;
      if (!payload.available) return false;
      dataRef.current = payload;
      startTransition(() => { setData(payload); setLoadedFiltersKey(JSON.stringify(effectiveFilters)); });
      return true;
    },
  });

  // A failing report is polled less often: the tick rethrows after the error state is set.
  useVisiblePolling(
    async () => {
      await load({ background: true, poll: true });
      if (failedRef.current) throw new Error("Het kwaliteitsrapport kon niet worden geladen.");
    },
    { enabled: options.enabled, intervalMs: POLL_INTERVAL_MS, maxIntervalMs: POLL_MAX_INTERVAL_MS },
  );

  // When the large audit file is still warming, the backend deliberately
  // returns an unavailable shell instead of blocking the request thread. Join
  // that warmup at a bounded cadence so the page becomes useful in seconds,
  // rather than waiting for the normal 30-second poll. Depending on the whole
  // payload makes another unavailable response schedule the next bounded join.
  useEffect(() => {
    if (!options.enabled || data?.available !== false) return;
    const timer = window.setTimeout(() => void load({ background: true, page: 0 }), 1_800);
    return () => window.clearTimeout(timer);
  }, [data, options.enabled]);

  return {
    data,
    matchesFilters: loadedFiltersKey === JSON.stringify(effectiveFilters) && debouncedSearch === options.filters.search,
    error,
    loading,
    refreshing,
    loadingMore,
    collectionLimit,
    collectionStep,
    page,
    refresh: () => load(),
    goToPage: (nextPage: number) => load({ page: nextPage }),
    loadMoreCollections: async () => {
      const nextLimit = Math.min(240, collectionLimit + collectionStep);
      setCollectionLimit(nextLimit);
      setLoadingMore(true);
      await load({ background: true, incremental: true, page: 0, collectionLimit: nextLimit });
    },
  };
}
