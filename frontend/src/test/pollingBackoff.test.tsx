import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EncoderPasses } from "../components/EncoderPasses";
import { QualityRetries } from "../components/QualityRetries";
import { useMediaWorkspace } from "../hooks/useMediaWorkspace";
import { useSeriesWorkspace } from "../hooks/useSeriesWorkspace";
import { useSettingsShell } from "../hooks/useSettingsShell";
import { fetchMediaWorkspace, fetchSeriesWorkspace, fetchSettingsShell } from "../lib/api";
import { apiFetch } from "../lib/auth";
import type { DashboardFilters } from "../lib/types";

vi.mock("../lib/api", () => ({ fetchMediaWorkspace: vi.fn(), fetchSeriesWorkspace: vi.fn(), fetchSeriesDetail: vi.fn(), fetchSettingsShell: vi.fn() }));
vi.mock("../lib/auth", async (importOriginal) => ({ ...await importOriginal<typeof import("../lib/auth")>(), apiFetch: vi.fn() }));

let hidden = false;
Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });

afterEach(() => {
  cleanup();
  hidden = false;
  vi.resetAllMocks();
  vi.useRealTimers();
  window.sessionStorage.clear();
});

const filters: DashboardFilters = { codec: "all", direction: "asc", mediaType: "movie", minSizeBytes: null, search: "", sort: "default", source: "radarr", status: "all" };
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("failing loaders back off", () => {
  // First poll after 15 s fails; the next one waits twice as long (30 s) instead of another 15 s.
  async function expectBackoff(calls: () => number) {
    await flush();
    expect(calls()).toBe(1);
    await advance(15_000);
    expect(calls()).toBe(2);
    await advance(15_000);
    expect(calls()).toBe(2);
    await advance(15_000);
    expect(calls()).toBe(3);
  }

  it("the films and Grootste besparing loader", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchMediaWorkspace).mockRejectedValue(new Error("Server niet bereikbaar. Controleer je verbinding."));
    const { result } = renderHook(() => useMediaWorkspace({ enabled: true, filters, selectedId: null, workspace: "films" }));
    await expectBackoff(() => vi.mocked(fetchMediaWorkspace).mock.calls.length);
    expect(result.current.error).toBe("Server niet bereikbaar. Controleer je verbinding.");
  });

  it("the series loader", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchSeriesWorkspace).mockRejectedValue(new Error("Server niet bereikbaar. Controleer je verbinding."));
    const { result } = renderHook(() => useSeriesWorkspace({ enabled: true, codec: "all", status: "all", sort: "default", direction: "asc", search: "", selectedId: null }));
    await expectBackoff(() => vi.mocked(fetchSeriesWorkspace).mock.calls.length);
    expect(result.current.error).toBe("Server niet bereikbaar. Controleer je verbinding.");
  });

  it("the settings loader", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchSettingsShell).mockRejectedValue(new Error("Server niet bereikbaar. Controleer je verbinding."));
    const { result } = renderHook(() => useSettingsShell({ enabled: true }));
    await expectBackoff(() => vi.mocked(fetchSettingsShell).mock.calls.length);
    expect(result.current.error).toBe("Server niet bereikbaar. Controleer je verbinding.");
  });
});

describe("panels in Inzichten poll only while the tab is visible", () => {
  const passes = { settings: { enabled: false, maxGpuPercent: 130, nightStartHour: 1, nightEndHour: 7 }, flowReady: true, inNightWindow: false, counts: [], recent: [] };
  const retries = { settings: { enabled: false, maxAttempts: 3 }, paused: false, attempts: [] };

  it("Tweede poging met de CPU", async () => {
    vi.useFakeTimers();
    vi.mocked(apiFetch).mockImplementation(async () => new Response(JSON.stringify(passes)));
    render(<EncoderPasses />);
    await flush();
    expect(apiFetch).toHaveBeenCalledTimes(1);
    hidden = true;
    await advance(120_000);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    hidden = false;
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await flush();
    expect(apiFetch).toHaveBeenCalledTimes(2);
    await advance(30_000);
    expect(apiFetch).toHaveBeenCalledTimes(3);
  });

  it("Automatisch kwaliteit verbeteren", async () => {
    vi.useFakeTimers();
    vi.mocked(apiFetch).mockImplementation(async () => new Response(JSON.stringify(retries)));
    render(<QualityRetries />);
    await flush();
    expect(apiFetch).toHaveBeenCalledTimes(1);
    hidden = true;
    await advance(60_000);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    hidden = false;
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await flush();
    expect(apiFetch).toHaveBeenCalledTimes(2);
    await advance(15_000);
    expect(apiFetch).toHaveBeenCalledTimes(3);
  });

  it("does not start a second request while the first one still runs", async () => {
    vi.useFakeTimers();
    let release!: () => void;
    vi.mocked(apiFetch).mockImplementationOnce(() => new Promise<Response>((resolve) => { release = () => resolve(new Response(JSON.stringify(passes))); }))
      .mockImplementation(async () => new Response(JSON.stringify(passes)));
    render(<EncoderPasses />);
    await flush();
    await advance(90_000);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    await act(async () => { release(); });
  });
});

describe("the backoff follows the current query only", () => {
  it("does not back off the films loader for the failure of an earlier search", async () => {
    vi.useFakeTimers();
    let release!: () => void;
    vi.mocked(fetchMediaWorkspace)
      .mockRejectedValueOnce(new Error("Server niet bereikbaar. Controleer je verbinding."))
      .mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ activeItemId: null, items: [], page: { hasMore: false, limit: 100, offset: 0, returned: 0, total: 0 }, selectedItem: null, shell: {} as never, totalCount: 0, visibleCount: 0 }); }))
      .mockResolvedValue({ activeItemId: null, items: [], page: { hasMore: false, limit: 100, offset: 0, returned: 0, total: 0 }, selectedItem: null, shell: {} as never, totalCount: 0, visibleCount: 0 });
    const { rerender } = renderHook(({ search }) => useMediaWorkspace({ enabled: true, filters: { ...filters, search }, selectedId: null, workspace: "films" }), { initialProps: { search: "" } });
    await flush();
    rerender({ search: "dune" });
    await advance(350);
    expect(fetchMediaWorkspace).toHaveBeenCalledTimes(2);
    // The poll at 15 s finds the new search still running and skips; the old failure is not this query's.
    await advance(14_650);
    await act(async () => { release(); });
    await advance(15_000);
    expect(fetchMediaWorkspace).toHaveBeenCalledTimes(3);
  });

  it("does not back off the films loader for a failed 'Meer laden'", async () => {
    vi.useFakeTimers();
    const page = { activeItemId: 1, items: [{ id: 1, title: "A", mediaType: "movie", source: "radarr", status: "non-av1", codecNormalized: "h265" }], page: { hasMore: false, limit: 100, offset: 0, returned: 1, total: 2 }, selectedItem: null, shell: {} as never, totalCount: 2, visibleCount: 2 };
    let releaseMore!: () => void;
    vi.mocked(fetchMediaWorkspace)
      .mockResolvedValueOnce(page as never)
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { releaseMore = () => reject(new Error("Meer laden mislukt")); }))
      .mockResolvedValue(page as never);
    const { result } = renderHook(() => useMediaWorkspace({ enabled: true, filters, selectedId: null, workspace: "films" }));
    await flush();
    let more!: Promise<void>;
    act(() => { more = result.current.loadMore(); });
    // The poll at 15 s finds "Meer laden" still running and skips; its failure afterwards is not the list's.
    await advance(15_000);
    await act(async () => { releaseMore(); await more; });
    await advance(15_000);
    expect(fetchMediaWorkspace).toHaveBeenCalledTimes(3);
  });
});

describe("the settings shell", () => {
  it("does not re-render or rewrite sessionStorage when a poll returns the same shell", async () => {
    vi.useFakeTimers();
    const shell = { fetchedAt: "2026-11-17T10:00:00.000Z", warnings: [] } as never;
    vi.mocked(fetchSettingsShell).mockImplementation(async () => JSON.parse(JSON.stringify(shell)));
    const { result } = renderHook(() => useSettingsShell({ enabled: true }));
    await flush();
    const first = result.current.shell;
    expect(first).not.toBeNull();
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    await advance(15_000);
    expect(fetchSettingsShell).toHaveBeenCalledTimes(2);
    expect(result.current.shell).toBe(first);
    expect(setItem).not.toHaveBeenCalled();
    setItem.mockRestore();
  });
});
