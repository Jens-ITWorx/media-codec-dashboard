import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useLedger } from "../hooks/useLedger";
import { fetchLedger } from "../lib/api";
import type { LedgerFilters, LedgerItem, LedgerPayload } from "../lib/types";

const polling = vi.hoisted(() => ({ tick: (() => undefined) as () => unknown }));
vi.mock("../lib/api", () => ({ fetchLedger: vi.fn() }));
vi.mock("../hooks/useVisiblePolling", () => ({ useVisiblePolling: (tick: () => unknown) => { polling.tick = tick; } }));
const fetchMock = vi.mocked(fetchLedger);

function item(id: number): LedgerItem {
  return { mediaId: id, title: `Film ${id}`, secondaryTitle: null, path: `/movies/${id}.mkv`, currentCodec: "h264", sizeBytes: 1000, origin: "not-converted", outcome: "retained", sourceCodec: "h264", outputCodec: null, sourceSizeBytes: 1000, outputSizeBytes: null, savingPercent: null, completedAt: null, reason: "Bewust behouden" };
}
function page(items: LedgerItem[], total = items.length, offset = 0, limit = 50): LedgerPayload {
  return { items, page: { total, offset, limit, returned: items.length, hasMore: offset + items.length < total } };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function setHidden(hidden: boolean): void {
  Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
}
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers(); setHidden(false); });

describe("Herkomst reading lifecycle", () => {
  it("keeps page failures distinct and lets the operator return to page one", async () => {
    const first = page(Array.from({ length: 50 }, (_, i) => item(i + 1)), 100);
    fetchMock.mockResolvedValueOnce(first).mockRejectedValueOnce(new Error("Page unavailable")).mockResolvedValueOnce(first);
    const { result } = renderHook(() => useLedger({ enabled: true, filters: {} }));
    await waitFor(() => expect(result.current.data?.items).toHaveLength(50));
    act(() => result.current.nextPage());
    await waitFor(() => expect(result.current.error).toBe("Page unavailable"));
    expect(result.current.data).toBeNull();
    expect(result.current.pageIndex).toBe(1);
    act(() => result.current.previousPage());
    await waitFor(() => expect(result.current.data?.items[0].mediaId).toBe(1));
    expect(result.current.pageIndex).toBe(0);
    expect(result.current.error).toBeNull();
  });

  it("resets the page for dates and when returning to a previous filter", async () => {
    const library = Array.from({ length: 100 }, (_, i) => item(i + 1));
    fetchMock.mockImplementation(async ({ offset, limit }) => page(library.slice(offset, offset + limit), library.length, offset, limit));
    const { result, rerender } = renderHook(({ filters }) => useLedger({ enabled: true, filters }), { initialProps: { filters: {} as LedgerFilters } });
    await waitFor(() => expect(result.current.data?.items).toHaveLength(50));
    act(() => result.current.nextPage());
    await waitFor(() => expect(result.current.pageIndex).toBe(1));
    rerender({ filters: { completedFrom: "2026-10-01T00:00:00Z" } });
    await waitFor(() => expect(result.current.data?.page.offset).toBe(0));
    expect(result.current.pageIndex).toBe(0);
    rerender({ filters: {} });
    await waitFor(() => expect(result.current.data?.page.offset).toBe(0));
    expect(result.current.pageIndex).toBe(0);
  });
  it("discards the opened range and fetches page one when the sort changes", async () => {
    setHidden(false);
    fetchMock.mockResolvedValueOnce(page(Array.from({ length: 50 }, (_, i) => item(i + 1)), 100))
      .mockResolvedValueOnce(page(Array.from({ length: 50 }, (_, i) => item(i + 51)), 100, 50))
      .mockResolvedValueOnce(page([item(2)]));
    const { result, rerender } = renderHook(({ filters }) => useLedger({ enabled: true, filters }), { initialProps: { filters: {} as LedgerFilters } });
    await waitFor(() => expect(result.current.data?.items[0].mediaId).toBe(1));
    await act(async () => { await result.current.nextPage(); });
    expect(result.current.data?.items).toHaveLength(50);
    rerender({ filters: { sort: "title", direction: "asc" } });
    await waitFor(() => expect(result.current.data?.items[0].mediaId).toBe(2));
    expect(fetchMock).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "title", direction: "asc", limit: 50, offset: 0 }), expect.any(AbortSignal));
  });
  it("prewarms one bounded page while closed and refreshes it when History opens", async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(page([item(1)], 1))
      .mockResolvedValueOnce(page([{ ...item(1), reason: "Verse routecontrole" }], 1));
    const { result, rerender } = renderHook(
      ({ enabled }) => useLedger({ enabled, filters: {} }),
      { initialProps: { enabled: false } },
    );

    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_200); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.data?.items[0].mediaId).toBe(1);

    rerender({ enabled: true });
    expect(result.current.data?.items[0].mediaId).toBe(1);
    await act(async () => { await Promise.resolve(); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.data?.items[0].reason).toBe("Verse routecontrole");
  });

  it("resumes a missed history prewarm when a hidden tab becomes visible", async () => {
    vi.useFakeTimers();
    setHidden(true);
    fetchMock.mockResolvedValue(page([item(1)], 1));
    const { result } = renderHook(() => useLedger({ enabled: false, filters: {} }));

    await act(async () => { await vi.advanceTimersByTimeAsync(2_200); });
    expect(fetchMock).not.toHaveBeenCalled();

    setHidden(false);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.data?.items[0].mediaId).toBe(1);
  });

  it("shows bounded pages and polls only the visible page", async () => {
    const library = Array.from({ length: 275 }, (_, i) => item(i + 1));
    fetchMock.mockImplementation(async ({ offset, limit }) => page(library.slice(offset, offset + limit), library.length, offset, limit));
    const { result } = renderHook(() => useLedger({ enabled: true, filters: {} }));
    await waitFor(() => expect(result.current.data?.items).toHaveLength(50));
    for (let i = 0; i < 4; i++) await act(async () => { await result.current.nextPage(); });
    await waitFor(() => expect(result.current.data?.items[0].mediaId).toBe(201));
    expect(result.current.data?.items).toHaveLength(50);
    library[200] = { ...library[200], reason: "Nieuw bewijs" };
    fetchMock.mockClear();
    await act(async () => { await polling.tick(); });
    expect(result.current.data?.items).toHaveLength(50);
    expect(result.current.data?.items[0].reason).toBe("Nieuw bewijs");
    expect(fetchMock.mock.calls.map(([query]) => [query.offset, query.limit])).toEqual([[200, 50]]);
    await act(async () => { await result.current.nextPage(); });
    await waitFor(() => expect(result.current.data?.items).toHaveLength(25));
    expect(result.current.data?.page.hasMore).toBe(false);
    await act(async () => { result.current.previousPage(); });
    await waitFor(() => expect(result.current.data?.items[0].mediaId).toBe(201));
  });

  it("does not display or append old-filter results while the new filter fails", async () => {
    const nextFilter = deferred<LedgerPayload>();
    const oldAppend = deferred<LedgerPayload>();
    fetchMock.mockResolvedValueOnce(page(Array.from({ length: 50 }, (_, i) => item(i + 1)), 100)).mockReturnValueOnce(oldAppend.promise).mockReturnValueOnce(nextFilter.promise);
    const { result, rerender } = renderHook(({ filters }) => useLedger({ enabled: true, filters }), { initialProps: { filters: {} as LedgerFilters } });
    await waitFor(() => expect(result.current.data?.items).toHaveLength(50));
    act(() => { void result.current.nextPage(); });
    rerender({ filters: { outcome: "failed" } });
    expect(result.current.data).toBeNull();
    expect(result.current.pageIndex).toBe(0);
    await act(async () => { oldAppend.resolve(page([item(2)], 10, 1)); nextFilter.reject(new Error("Niet bereikbaar")); });
    expect(result.current.data).toBeNull();
    expect(result.current.error).toBe("Niet bereikbaar");
    expect(result.current.stale).toBe(false);
    expect(result.current.loading).toBe(false);
  });

  it("preserves same-filter results on a failed refresh and recovers on retry", async () => {
    fetchMock.mockResolvedValueOnce(page([item(1)])).mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce(page([{ ...item(1), reason: "Bijgewerkt" }]));
    const { result } = renderHook(() => useLedger({ enabled: true, filters: {} }));
    await waitFor(() => expect(result.current.data?.items).toHaveLength(1));
    await act(async () => { await result.current.refresh(); });
    expect(result.current.stale).toBe(true);
    expect(result.current.data?.items[0].mediaId).toBe(1);
    await act(async () => { await result.current.retry(); });
    expect(result.current.error).toBeNull();
    expect(result.current.stale).toBe(false);
    expect(result.current.data?.items[0].reason).toBe("Bijgewerkt");
  });

  it("does not let polling or load-more interrupt a pending refresh", async () => {
    const refresh = deferred<LedgerPayload>();
    fetchMock.mockResolvedValueOnce(page(Array.from({ length: 50 }, (_, i) => item(i + 1)), 100)).mockReturnValue(refresh.promise);
    const { result } = renderHook(() => useLedger({ enabled: true, filters: {} }));
    await waitFor(() => expect(result.current.data?.items).toHaveLength(50));
    act(() => { void result.current.refresh(); });
    await act(async () => { await polling.tick(); await result.current.nextPage(); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1]?.aborted).toBe(false);
    await act(async () => { refresh.resolve(page([item(2)])); });
    expect(result.current.refreshing).toBe(false);
    expect(result.current.data?.items[0].mediaId).toBe(2);
  });

  it("does not flag a background poll as refreshing, so 'Vernieuwen' does not flicker", async () => {
    const tick = deferred<LedgerPayload>();
    fetchMock.mockResolvedValueOnce(page([item(1)])).mockReturnValueOnce(tick.promise);
    const { result } = renderHook(() => useLedger({ enabled: true, filters: {} }));
    await waitFor(() => expect(result.current.data?.items).toHaveLength(1));
    act(() => { void polling.tick(); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.refreshing).toBe(false);
    await act(async () => { tick.resolve(page([item(2)])); });
    expect(result.current.data?.items[0].mediaId).toBe(2);
  });

  it("debounces searches and hides unrelated results while typing", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(page([item(1)]));
    const { result, rerender } = renderHook(({ filters }) => useLedger({ enabled: true, filters }), { initialProps: { filters: {} as LedgerFilters } });
    await act(async () => { await Promise.resolve(); });
    rerender({ filters: { search: "nieuwe titel" } });
    expect(result.current.data).toBeNull();
    expect(result.current.loading).toBe(true);
    await act(async () => { await polling.tick(); await result.current.nextPage(); await vi.advanceTimersByTimeAsync(349); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fetchMock).toHaveBeenLastCalledWith(expect.objectContaining({ search: "nieuwe titel", offset: 0 }), expect.any(AbortSignal));
    expect(result.current.loading).toBe(false);
  });
});
