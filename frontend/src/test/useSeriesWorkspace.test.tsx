import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useSeriesWorkspace } from "../hooks/useSeriesWorkspace";
import { fetchSeriesDetail, fetchSeriesWorkspace } from "../lib/api";
import type {
  DashboardItem,
  DashboardShellSnapshot,
  SeriesDetailPayload,
  SeriesLibraryItem,
  SeriesLibrarySummary,
  SeriesWorkspacePayload,
} from "../lib/types";

vi.mock("../lib/api", () => ({
  fetchSeriesDetail: vi.fn(),
  fetchSeriesWorkspace: vi.fn(),
}));

const fetchSeriesDetailMock = vi.mocked(fetchSeriesDetail);
const fetchSeriesWorkspaceMock = vi.mocked(fetchSeriesWorkspace);
const shell = {} as DashboardShellSnapshot;

function createSummary(id: string): SeriesLibrarySummary {
  return {
    av1Count: 0,
    backlogCount: 1,
    episodeCount: 1,
    id,
    latestImportedAt: null,
    status: "non-av1",
    title: id,
    unknownCount: 0,
  };
}

function createDetail(id: string): SeriesLibraryItem {
  const episode: DashboardItem = {
    codecNormalized: "h265",
    id: id === "series-a" ? 1 : 2,
    mediaType: "episode",
    source: "sonarr",
    status: "non-av1",
    title: id + " episode",
  };

  return {
    ...createSummary(id),
    items: [episode],
  };
}

function createListPayload(series: SeriesLibrarySummary[]): SeriesWorkspacePayload {
  return {
    activeSeriesId: series[0]?.id ?? null,
    page: {
      hasMore: false,
      limit: 100,
      offset: 0,
      returned: series.length,
      total: series.length,
    },
    selectedSeries: series[0] ?? null,
    series,
    shell,
    totalCount: series.length,
    visibleCount: series.length,
  };
}

function renderSeriesHook(selectedId: string | null) {
  return renderHook(
    ({ nextSelectedId }) =>
      useSeriesWorkspace({
        codec: "all",
        direction: "asc",
        enabled: true,
        search: "",
        selectedId: nextSelectedId,
        sort: "default",
        status: "all",
      }),
    { initialProps: { nextSelectedId: selectedId } },
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.sessionStorage.clear();
  vi.clearAllMocks();
});

describe("useSeriesWorkspace list and detail lifecycles", () => {
  it("hides an old series list while a new query resolves without losing its selected detail", async () => {
    let finish!: (value: SeriesWorkspacePayload) => void;
    const pending = new Promise<SeriesWorkspacePayload>((resolve) => { finish = resolve; });
    fetchSeriesWorkspaceMock.mockResolvedValueOnce(createListPayload([createSummary("series-a")])).mockReturnValueOnce(pending);
    fetchSeriesDetailMock.mockImplementation(async ({ selectedId }) => ({ activeSeriesId: selectedId, selectedSeries: createDetail(selectedId!) }));
    const { result, rerender } = renderHook(({ search, selectedId }) => useSeriesWorkspace({ enabled: true, codec: "all", status: "all", sort: "default", direction: "asc", search, selectedId }), { initialProps: { search: "", selectedId: "series-a" } });
    await waitFor(() => expect(result.current.data?.selectedSeries?.id).toBe("series-a"));
    rerender({ search: "New series", selectedId: "series-b" });
    await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 400)); });
    expect(result.current.queryResolved).toBe(false);
    // The list of the previous search stays available for display, without any detail.
    expect(result.current.previousData?.series[0]?.id).toBe("series-a");
    expect(result.current.previousData?.selectedSeries).toBeNull();
    expect(result.current.updating).toBe(true);
    expect(result.current.data).toBeNull();
    await act(async () => { finish(createListPayload([createSummary("series-b")])); });
    await waitFor(() => expect(result.current.data?.selectedSeries?.id).toBe("series-b"));
    expect(result.current.queryResolved).toBe(true);
    expect(result.current.updating).toBe(false);
  });
  it("changes details without resetting the list or exposing the previous detail", async () => {
    const summaries = [createSummary("series-a"), createSummary("series-b")];
    let resolveSecondDetail: ((payload: SeriesDetailPayload) => void) | undefined;
    const secondDetail = new Promise<SeriesDetailPayload>((resolve) => {
      resolveSecondDetail = resolve;
    });
    fetchSeriesWorkspaceMock.mockResolvedValue(createListPayload(summaries));
    fetchSeriesDetailMock
      .mockResolvedValueOnce({
        activeSeriesId: "series-a",
        selectedSeries: createDetail("series-a"),
      })
      .mockReturnValueOnce(secondDetail);

    const { rerender, result } = renderSeriesHook("series-a");

    await waitFor(() => expect(result.current.data?.selectedSeries?.id).toBe("series-a"));
    expect(fetchSeriesWorkspaceMock).toHaveBeenCalledTimes(1);

    rerender({ nextSelectedId: "series-b" });

    await waitFor(() => expect(result.current.detailLoading).toBe(true));
    expect(result.current.data?.series).toHaveLength(2);
    expect(result.current.data?.selectedSeries).toBeNull();
    expect(fetchSeriesWorkspaceMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveSecondDetail?.({
        activeSeriesId: "series-b",
        selectedSeries: createDetail("series-b"),
      });
      await secondDetail;
    });

    expect(result.current.detailLoading).toBe(false);
    expect(result.current.data?.selectedSeries?.id).toBe("series-b");
  });

  it("reports a detail failure without turning the loaded list into an error state", async () => {
    fetchSeriesWorkspaceMock.mockResolvedValue(
      createListPayload([createSummary("series-a")]),
    );
    fetchSeriesDetailMock.mockRejectedValue(new Error("Detail unavailable"));

    const { result } = renderSeriesHook("series-a");

    await waitFor(() => expect(result.current.detailError).toBe("Detail unavailable"));

    expect(result.current.error).toBeNull();
    expect(result.current.data?.series).toHaveLength(1);
    expect(result.current.data?.selectedSeries).toBeNull();
    expect(result.current.detailLoading).toBe(false);
  });

  it("keeps a valid detail snapshot when a background refresh fails", async () => {
    vi.useFakeTimers();
    fetchSeriesWorkspaceMock.mockResolvedValue(
      createListPayload([createSummary("series-a")]),
    );
    fetchSeriesDetailMock
      .mockResolvedValueOnce({
        activeSeriesId: "series-a",
        selectedSeries: createDetail("series-a"),
      })
      .mockRejectedValueOnce(new Error("Background detail unavailable"));

    const { result } = renderSeriesHook("series-a");

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.data?.selectedSeries?.id).toBe("series-a");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });

    expect(result.current.detailError).toBe("Background detail unavailable");
    expect(result.current.data?.selectedSeries?.id).toBe("series-a");
    expect(result.current.detailLoading).toBe(false);
  });
});

describe("useSeriesWorkspace background polling", () => {
  it("refreshes only the first page and keeps the series loaded with 'Meer laden'", async () => {
    vi.useFakeTimers();
    const all = Array.from({ length: 130 }, (_, index) => createSummary("series-" + (index + 1)));
    fetchSeriesWorkspaceMock.mockImplementation(async ({ limit = 100, offset = 0 }) => {
      const series = all.slice(offset, offset + limit);
      return { ...createListPayload(series), page: { hasMore: offset + series.length < all.length, limit, offset, returned: series.length, total: all.length }, totalCount: all.length, visibleCount: all.length };
    });
    fetchSeriesDetailMock.mockImplementation(async ({ selectedId }) => ({ activeSeriesId: selectedId, selectedSeries: createDetail(selectedId!) }));
    const { result } = renderHook(() => useSeriesWorkspace({ enabled: true, codec: "all", status: "all", sort: "default", direction: "asc", search: "", selectedId: "series-125" }));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { await result.current.loadMore(); });
    expect(result.current.data?.series).toHaveLength(130);
    fetchSeriesWorkspaceMock.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(fetchSeriesWorkspaceMock).toHaveBeenCalledTimes(1);
    expect(fetchSeriesWorkspaceMock).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 100, offset: 0 }));
    expect(result.current.data?.series).toHaveLength(130);
    expect(result.current.data?.activeSeriesId).toBe("series-125");
    expect(result.current.hasMore).toBe(false);
  });
});

describe("useSeriesWorkspace search", () => {
  it("waits 350 ms after the last keystroke before it asks the server", async () => {
    vi.useFakeTimers();
    fetchSeriesWorkspaceMock.mockResolvedValue(createListPayload([createSummary("series-a")]));
    fetchSeriesDetailMock.mockImplementation(async ({ selectedId }) => ({ activeSeriesId: selectedId, selectedSeries: createDetail(selectedId!) }));
    const { rerender } = renderHook(({ search }) => useSeriesWorkspace({ enabled: true, codec: "all", status: "all", sort: "default", direction: "asc", search, selectedId: null }), { initialProps: { search: "" } });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(fetchSeriesWorkspaceMock).toHaveBeenCalledTimes(1);
    for (const search of ["a", "an", "and"]) {
      rerender({ search });
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    }
    expect(fetchSeriesWorkspaceMock).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(fetchSeriesWorkspaceMock).toHaveBeenCalledTimes(2);
    expect(fetchSeriesWorkspaceMock).toHaveBeenLastCalledWith(expect.objectContaining({ search: "and" }));
  });
});
