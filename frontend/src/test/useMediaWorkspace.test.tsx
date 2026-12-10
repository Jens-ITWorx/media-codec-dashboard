import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useMediaWorkspace } from "../hooks/useMediaWorkspace";
import { fetchMediaWorkspace } from "../lib/api";
import type {
  DashboardFilters,
  DashboardItem,
  DashboardShellSnapshot,
  MediaWorkspacePayload,
} from "../lib/types";

vi.mock("../lib/api", () => ({
  fetchMediaWorkspace: vi.fn(),
}));

const fetchMediaWorkspaceMock = vi.mocked(fetchMediaWorkspace);
const filters: DashboardFilters = {
  codec: "all",
  direction: "asc",
  mediaType: "movie",
  minSizeBytes: null,
  search: "",
  sort: "default",
  source: "radarr",
  status: "all",
};
const shell = {} as DashboardShellSnapshot;

function createItem(id: number, title = "Film " + id): DashboardItem {
  return {
    codecNormalized: "h265",
    id,
    mediaType: "movie",
    source: "radarr",
    status: "non-av1",
    title,
  };
}

function createPayload(
  items: DashboardItem[],
  options: { hasMore?: boolean; limit?: number; offset?: number; visibleCount?: number } = {},
): MediaWorkspacePayload {
  const visibleCount = options.visibleCount ?? items.length;

  return {
    activeItemId: items[0]?.id ?? null,
    items,
    page: {
      hasMore: options.hasMore ?? false,
      limit: options.limit ?? 100,
      offset: options.offset ?? 0,
      returned: items.length,
      total: visibleCount,
    },
    selectedItem: items[0] ?? null,
    shell,
    totalCount: visibleCount,
    visibleCount,
  };
}

async function settleHook(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("useMediaWorkspace request lifecycle", () => {
  it("hides a resolved old query immediately while the selected new query is pending", async () => {
    let finish!: (value: MediaWorkspacePayload) => void;
    const pending = new Promise<MediaWorkspacePayload>((resolve) => { finish = resolve; });
    fetchMediaWorkspaceMock.mockResolvedValueOnce(createPayload([createItem(1, "Old")])).mockReturnValueOnce(pending);
    const { result, rerender } = renderHook(({ search, selectedId }) => useMediaWorkspace({ enabled: true, filters: { ...filters, search }, selectedId, workspace: "films" }), { initialProps: { search: "", selectedId: 1 } });
    await waitFor(() => expect(result.current.queryResolved).toBe(true));
    rerender({ search: "New", selectedId: 2 });
    await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 400)); });
    expect(result.current.data).toBeNull();
    expect(result.current.queryResolved).toBe(false);
    expect(result.current.loading).toBe(true);
    expect(fetchMediaWorkspaceMock).toHaveBeenLastCalledWith(expect.objectContaining({ selectedId: 2, filters: expect.objectContaining({ search: "New" }) }));
    await act(async () => { finish(createPayload([createItem(2, "New")])); });
    expect(result.current.queryResolved).toBe(true);
    expect(result.current.data?.selectedItem?.id).toBe(2);
  });
  it("does not refetch the list when only the selected row changes", async () => {
    fetchMediaWorkspaceMock.mockResolvedValue(
      createPayload([createItem(1), createItem(2)], { visibleCount: 2 }),
    );

    const { rerender, result } = renderHook(
      ({ selectedId }) =>
        useMediaWorkspace({
          enabled: true,
          filters,
          selectedId,
          workspace: "films",
        }),
      { initialProps: { selectedId: 1 as number | null } },
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(fetchMediaWorkspaceMock).toHaveBeenCalledTimes(1);

    rerender({ selectedId: 2 });
    await settleHook();

    expect(fetchMediaWorkspaceMock).toHaveBeenCalledTimes(1);
    expect(result.current.data?.items).toHaveLength(2);
  });

  it("keeps the loaded page range during background polling", async () => {
    vi.useFakeTimers();
    const allItems = Array.from({ length: 125 }, (_, index) => createItem(index + 1));

    fetchMediaWorkspaceMock.mockImplementation(async ({ limit = 100, offset = 0 }) => {
      const items = allItems.slice(offset, offset + limit);
      return createPayload(items, {
        hasMore: offset + items.length < allItems.length,
        limit,
        offset,
        visibleCount: allItems.length,
      });
    });

    const { result } = renderHook(() =>
      useMediaWorkspace({
        enabled: true,
        filters,
        selectedId: 1,
        workspace: "films",
      }),
    );

    await settleHook();
    expect(result.current.data?.items).toHaveLength(100);

    await act(async () => {
      await result.current.loadMore();
    });
    expect(result.current.data?.items).toHaveLength(125);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });

    expect(result.current.data?.items).toHaveLength(125);
    // The background tick asks only the first page; the page loaded with "Meer laden" stays.
    expect(fetchMediaWorkspaceMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ limit: 100, offset: 0 }),
    );
    expect(result.current.data?.items.map((item) => item.id)).toEqual(allItems.map((item) => item.id));
    expect(result.current.hasMore).toBe(false);
  });

  it("merges a background first page by id and keeps the further loaded pages", async () => {
    vi.useFakeTimers();
    let allItems = Array.from({ length: 125 }, (_, index) => createItem(index + 1));
    fetchMediaWorkspaceMock.mockImplementation(async ({ limit = 100, offset = 0 }) => {
      const items = allItems.slice(offset, offset + limit);
      return createPayload(items, { hasMore: offset + items.length < allItems.length, limit, offset, visibleCount: allItems.length });
    });
    const { result } = renderHook(() => useMediaWorkspace({ enabled: true, filters, selectedId: 120, workspace: "films" }));
    await settleHook();
    await act(async () => { await result.current.loadMore(); });
    // Film 110 moved to the top and film 1 got a new title; the server list changes between ticks.
    allItems = [createItem(110, "Film 110 bovenaan"), createItem(1, "Film 1 nieuw"), ...allItems.slice(1).filter((item) => item.id !== 110)];
    fetchMediaWorkspaceMock.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(fetchMediaWorkspaceMock).toHaveBeenCalledTimes(1);
    const ids = result.current.data?.items.map((item) => item.id) ?? [];
    // The fresh first page is authoritative for its window: film 100, pushed to position 101 by the move, is
    // only picked up again by a manual refresh. Further pages stay without duplicates.
    expect(ids).toHaveLength(124);
    expect(new Set(ids).size).toBe(124);
    expect(ids.slice(0, 2)).toEqual([110, 1]);
    expect(ids.slice(100)).toEqual(Array.from({ length: 25 }, (_, index) => index + 101).filter((id) => id !== 110));
    expect(result.current.data?.items[1]?.title).toBe("Film 1 nieuw");
    expect(result.current.data?.activeItemId).toBe(120);
  });

  it("reloads every loaded page on a manual refresh", async () => {
    const allItems = Array.from({ length: 125 }, (_, index) => createItem(index + 1));
    fetchMediaWorkspaceMock.mockImplementation(async ({ limit = 100, offset = 0 }) => {
      const items = allItems.slice(offset, offset + limit);
      return createPayload(items, { hasMore: offset + items.length < allItems.length, limit, offset, visibleCount: allItems.length });
    });
    const { result } = renderHook(() => useMediaWorkspace({ enabled: true, filters, selectedId: null, workspace: "films" }));
    await waitFor(() => expect(result.current.queryResolved).toBe(true));
    await act(async () => { await result.current.loadMore(); });
    await act(async () => { await result.current.refresh(); });
    expect(fetchMediaWorkspaceMock).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 125, offset: 0 }));
    expect(result.current.data?.items).toHaveLength(125);
  });

  it("ignores an older response after a filter change and aborts its signal", async () => {
    let resolveFirst: ((payload: MediaWorkspacePayload) => void) | undefined;
    const firstRequest = new Promise<MediaWorkspacePayload>((resolve) => {
      resolveFirst = resolve;
    });
    fetchMediaWorkspaceMock
      .mockReturnValueOnce(firstRequest)
      .mockResolvedValueOnce(createPayload([createItem(2, "Newest result")]));

    const { rerender, result } = renderHook(
      ({ search }) =>
        useMediaWorkspace({
          enabled: true,
          filters: { ...filters, search },
          selectedId: null,
          workspace: "films",
        }),
      { initialProps: { search: "old" } },
    );

    await settleHook();
    const firstSignal = fetchMediaWorkspaceMock.mock.calls[0]?.[0].signal;
    rerender({ search: "new" });

    await waitFor(() => expect(result.current.data?.items[0]?.title).toBe("Newest result"));
    expect(firstSignal?.aborted).toBe(true);

    await act(async () => {
      resolveFirst?.(createPayload([createItem(1, "Stale result")]));
      await firstRequest;
    });

    expect(result.current.data?.items[0]?.title).toBe("Newest result");
  });
});

describe("useMediaWorkspace search", () => {
  it("waits 350 ms after the last keystroke before it asks the server", async () => {
    vi.useFakeTimers();
    fetchMediaWorkspaceMock.mockResolvedValue(createPayload([createItem(1)]));
    const { rerender } = renderHook(({ search }) => useMediaWorkspace({ enabled: true, filters: { ...filters, search }, selectedId: null, workspace: "films" }), { initialProps: { search: "" } });
    await settleHook();
    expect(fetchMediaWorkspaceMock).toHaveBeenCalledTimes(1);
    for (const search of ["d", "du", "dun"]) {
      rerender({ search });
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    }
    expect(fetchMediaWorkspaceMock).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(fetchMediaWorkspaceMock).toHaveBeenCalledTimes(2);
    expect(fetchMediaWorkspaceMock).toHaveBeenLastCalledWith(expect.objectContaining({ filters: expect.objectContaining({ search: "dun" }) }));
  });

  it("keeps the previous results available, marked as updating, until the new search resolves", async () => {
    let finish!: (value: MediaWorkspacePayload) => void;
    const pending = new Promise<MediaWorkspacePayload>((resolve) => { finish = resolve; });
    fetchMediaWorkspaceMock.mockResolvedValueOnce(createPayload([createItem(1, "Old")])).mockReturnValueOnce(pending);
    const { result, rerender } = renderHook(({ search }) => useMediaWorkspace({ enabled: true, filters: { ...filters, search }, selectedId: null, workspace: "films" }), { initialProps: { search: "" } });
    await waitFor(() => expect(result.current.queryResolved).toBe(true));
    expect(result.current.updating).toBe(false);
    rerender({ search: "New" });
    // Marked as updating from the first keystroke, during the quiet period and while the request runs.
    expect(result.current.updating).toBe(true);
    await waitFor(() => expect(fetchMediaWorkspaceMock).toHaveBeenCalledTimes(2));
    expect(result.current.queryResolved).toBe(false);
    expect(result.current.data).toBeNull();
    expect(result.current.previousData?.items[0]?.title).toBe("Old");
    expect(result.current.updating).toBe(true);
    await act(async () => { finish(createPayload([createItem(2, "New")])); });
    expect(result.current.updating).toBe(false);
    expect(result.current.data?.items[0]?.title).toBe("New");
  });

  it("asks for a new search at once when the route opens with it", async () => {
    fetchMediaWorkspaceMock.mockResolvedValue(createPayload([createItem(1)]));
    const { rerender } = renderHook(({ enabled, search }) => useMediaWorkspace({ enabled, filters: { ...filters, search }, selectedId: null, workspace: "films" }), { initialProps: { enabled: false, search: "" } });
    rerender({ enabled: true, search: "Dune" });
    await settleHook();
    expect(fetchMediaWorkspaceMock).toHaveBeenCalledTimes(1);
    expect(fetchMediaWorkspaceMock).toHaveBeenLastCalledWith(expect.objectContaining({ filters: expect.objectContaining({ search: "Dune" }) }));
  });
});
