import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, readApiError, readApiJson } from "../lib/auth";
import type { LedgerFilters } from "../lib/types";
import { useVisiblePolling } from "./useVisiblePolling";

export type AttemptItem = { id: string; mediaId: number | null; title: string; sourcePath: string; state: string; outcome: string;
  activityAt: string; startedAt: string | null; completedAt: string | null; sourceCodec: string | null; outputCodec: string | null;
  failureCode: string | null; failureStage: string | null; detail: string | null };
type AttemptPage = { items: AttemptItem[]; failureCodes: string[]; page: { offset: number; limit: number; total: number; hasMore: boolean } };

export function useLedgerAttempts(filters: LedgerFilters) {
  const filterKey = JSON.stringify([filters.completedFrom, filters.completedBefore, filters.attemptOutcome, filters.failureCode, filters.search, filters.direction]);
  const [page, setPage] = useState({ filterKey, offset: 0 });
  const offset = page.filterKey === filterKey ? page.offset : 0;
  const params = new URLSearchParams({ limit: "50", offset: String(offset) });
  if (filters.completedFrom) params.set("completedFrom", filters.completedFrom);
  if (filters.completedBefore) params.set("completedBefore", filters.completedBefore);
  if (filters.attemptOutcome) params.set("outcome", filters.attemptOutcome);
  if (filters.failureCode) params.set("failureCode", filters.failureCode);
  if (filters.search?.trim()) params.set("search", filters.search.trim());
  if (filters.direction) params.set("direction", filters.direction);
  const key = params.toString();
  const [snapshot, setSnapshot] = useState<{ key: string; data: AttemptPage } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    controller.current?.abort();
    const active = new AbortController(); controller.current = active; setBusy(true);
    try {
      const response = await apiFetch(`/api/platform/ledger/attempts?${key}`, { signal: active.signal });
      if (!response.ok) throw new Error(await readApiError(response, "Pogingen konden niet worden geladen"));
      const data = await readApiJson<AttemptPage>(response, "Pogingen konden niet worden geladen");
      if (!active.signal.aborted && controller.current === active) { setSnapshot({ key, data }); setFailure(null); }
    } catch (error) {
      if (!active.signal.aborted && controller.current === active) setFailure({ key, message: error instanceof Error ? error.message : "Pogingen konden niet worden geladen" });
    } finally { if (controller.current === active) { controller.current = null; setBusy(false); } }
  }, [key]);
  useEffect(() => { setPage(current => current.filterKey === filterKey ? current : { filterKey, offset: 0 }); }, [filterKey]);
  useEffect(() => { void load(); return () => { controller.current?.abort(); controller.current = null; }; }, [load]);
  useVisiblePolling(() => { if (!controller.current) void load(); }, { enabled: true, intervalMs: 30000 });
  return { data: snapshot?.key === key ? snapshot.data : null, error: failure?.key === key ? failure.message : null, busy, offset, refresh: load,
    previous: () => setPage({ filterKey, offset: Math.max(0, offset - 50) }), next: () => setPage({ filterKey, offset: offset + 50 }) };
}
