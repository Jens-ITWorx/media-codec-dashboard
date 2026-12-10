import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { fetchLedger } from "../lib/api";
import type { LedgerFilters, LedgerPayload } from "../lib/types";
import { useVisiblePolling } from "./useVisiblePolling";
import { useVisibleWarmup } from "./useVisibleWarmup";

const PAGE_SIZE = 50;
const POLL_INTERVAL_MS = 30_000;
const SEARCH_DEBOUNCE_MS = 350;
type LoadMode = "initial" | "refresh" | "poll";
type Snapshot = { key: string; payload: LedgerPayload };

export function useLedger({ enabled: routeEnabled, filters }: { enabled: boolean; filters: LedgerFilters }) {
  const enabled = routeEnabled && filters.view !== "attempts";
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [refreshing, setRefreshing] = useState(false);
  const [pagination, setPagination] = useState({ filters: "", index: 0 });
  const search = filters.search?.trim() || undefined;
  const [debouncedSearch, setDebouncedSearch] = useState(search);
  const snapshotRef = useRef<Snapshot | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const inputFilters = useMemo<LedgerFilters>(() => ({
    origin: filters.origin, outcome: filters.outcome, sourceCodec: filters.sourceCodec, currentCodec: filters.currentCodec, search,
    sort: filters.sort, direction: filters.direction, completedFrom: filters.completedFrom, completedBefore: filters.completedBefore,
  }), [filters.origin, filters.outcome, filters.sourceCodec, filters.currentCodec, search, filters.sort, filters.direction, filters.completedFrom, filters.completedBefore]);
  const filterKey = JSON.stringify(inputFilters);
  const pageIndex = pagination.filters === filterKey ? pagination.index : 0;
  const offset = pageIndex * PAGE_SIZE;
  const inputKey = JSON.stringify({ filters: inputFilters, offset });
  const effectiveFilters = useMemo(() => ({ ...inputFilters, search: debouncedSearch }), [inputFilters, debouncedSearch]);
  const requestKey = JSON.stringify({ filters: effectiveFilters, offset });

  useEffect(() => {
    setPagination((current) => current.filters === filterKey ? current : { filters: filterKey, index: 0 });
  }, [filterKey]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [search]);

  const load = useCallback(async (mode: LoadMode = "refresh"): Promise<void> => {
    if (!enabled || inputKey !== requestKey) return;
    // A background tick or repeated click must not cancel an operator's request.
    if (mode === "poll" && controllerRef.current) return;
    const current = snapshotRef.current?.key === requestKey ? snapshotRef.current.payload : null;

    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(current === null);
    // Only an operator's "Vernieuwen" shows `refreshing`; a background tick refreshes silently, so the button and the
    // page buttons do not flicker disabled every 30 s (the page buttons stay guarded by the running request).
    setRefreshing(current !== null && mode === "refresh");

    try {
      // Page navigation and polling both read exactly one bounded page.
      const payload = await fetchLedger({ ...effectiveFilters, limit: PAGE_SIZE, offset }, controller.signal);
      if (controller.signal.aborted || controllerRef.current !== controller) return;
      const nextSnapshot = { key: requestKey, payload };
      snapshotRef.current = nextSnapshot;
      setSnapshot(nextSnapshot);
      setFailure(null);
    } catch (caught) {
      if (!controller.signal.aborted && controllerRef.current === controller) {
        setFailure({ key: requestKey, message: caught instanceof Error ? caught.message : "Het herkomstregister is niet beschikbaar." });
      }
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [effectiveFilters, enabled, inputKey, requestKey, offset]);

  useEffect(() => {
    setRefreshing(false);
    if (!enabled || inputKey !== requestKey) {
      setLoading(enabled);
    } else {
      void load("initial");
    }
    return () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
    };
  }, [enabled, inputKey, requestKey, load]);

  // History is read-only and paged. Warm only the first bounded page while the
  // operator is elsewhere, then still refresh it normally when the route opens.
  // The shared lifecycle resumes after a hidden tab without making a stale
  // prefetch authoritative or duplicating visibility listeners in this hook.
  useVisibleWarmup({
    enabled: !enabled && filters.view !== "attempts" && pageIndex === 0 && inputKey === requestKey,
    ready: snapshot?.key === requestKey,
    initialDelayMs: 2_200,
    resetKey: requestKey,
    warm: async (signal) => {
      if (snapshotRef.current?.key === requestKey) return true;
      const payload = await fetchLedger({ ...effectiveFilters, limit: PAGE_SIZE, offset: 0 }, signal);
      if (signal.aborted || snapshotRef.current?.key === requestKey) return true;
      const nextSnapshot = { key: requestKey, payload };
      snapshotRef.current = nextSnapshot;
      setSnapshot(nextSnapshot);
      return true;
    },
  });

  useVisiblePolling(() => load("poll"), { enabled, intervalMs: POLL_INTERVAL_MS });
  // Never label a previous query's results or error with the new filters,
  // including the interval before a debounced search is requested.
  const data = snapshot?.key === inputKey ? snapshot.payload : null;
  const error = failure?.key === inputKey ? failure.message : null;
  return {
    data, error, loading: enabled && (loading || (data === null && error === null)),
    pageIndex, refreshing, stale: data !== null && error !== null,
    previousPage: () => { if (pageIndex > 0 && !controllerRef.current) setPagination({ filters: filterKey, index: pageIndex - 1 }); },
    nextPage: () => { if (data?.page.hasMore && !controllerRef.current) setPagination({ filters: filterKey, index: pageIndex + 1 }); },
    refresh: () => load("refresh"), retry: () => load("refresh"),
  };
}
