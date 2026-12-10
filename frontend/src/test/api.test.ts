import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createQualityExportUrl,
  fetchQualityReport,
  fetchMediaWorkspace,
  fetchOverview,
  fetchSeriesDetail,
  fetchSeriesWorkspace,
  fetchSettingsShell,
  fetchStatistics,
} from "../lib/api";
import type { DashboardFilters } from "../lib/types";

const filters: DashboardFilters = {
  codec: "all",
  direction: "asc",
  mediaType: "all",
  minSizeBytes: null,
  search: "",
  sort: "default",
  source: "all",
  status: "all",
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("first-party API requests", () => {
  it("dispatches auth expiry for a 401 from every GET endpoint", async () => {
    const authExpired = vi.fn();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 401 }));
    window.addEventListener("media-codec-auth-expired", authExpired);

    const requests = [
      fetchStatistics(),
      fetchOverview({ filters }),
      fetchSettingsShell(),
      fetchSeriesWorkspace({
        codec: "all",
        direction: "asc",
        search: "",
        selectedId: null,
        sort: "default",
        status: "all",
      }),
      fetchSeriesDetail({
        codec: "all",
        direction: "asc",
        search: "",
        selectedId: "series-a",
        sort: "default",
        status: "all",
      }),
      fetchMediaWorkspace({
        filters,
        selectedId: null,
        workspace: "films",
      }),
    ];

    const results = await Promise.allSettled(requests);

    expect(results.every((result) => result.status === "rejected")).toBe(true);
    expect(authExpired).toHaveBeenCalledTimes(requests.length);
    expect(fetchMock).toHaveBeenCalledTimes(requests.length);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init).toEqual(expect.objectContaining({ credentials: "same-origin" }));
    }

    window.removeEventListener("media-codec-auth-expired", authExpired);
  });

  it("forwards an AbortSignal through apiFetch", async () => {
    const controller = new AbortController();
    let forwardedSignal: AbortSignal | null = null;
    let requestStarted!: () => void;
    const started = new Promise<void>((resolve) => { requestStarted = resolve; });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((_input, init) => {
        forwardedSignal = init?.signal as AbortSignal;
        requestStarted();
        return new Promise<Response>((_resolve, reject) => {
          forwardedSignal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
        });
      });

    const request = fetchStatistics(controller.signal);
    await started;
    controller.abort();
    await expect(request).rejects.toThrow("Aborted");

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/platform/statistics");
    expect(fetchMock.mock.calls[0]?.[1]).toEqual(expect.objectContaining({ credentials: "same-origin" }));
    expect(forwardedSignal).not.toBeNull();
    expect(forwardedSignal!.aborted).toBe(true);
  });

  it("names Inzichten, as the operator knows the screen, when its data cannot be loaded", async () => {
    // The route, the endpoint and the function keep the name statistics; only the message changed.
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 503 }));
    await expect(fetchStatistics()).rejects.toThrow("Inzichten konden niet worden geladen (503)");
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/platform/statistics");
  });
});

it("preserves the playback filter in both the paged request and complete CSV export", async () => {
  const { DEFAULT_QUALITY_FILTERS } = await import("../lib/dashboardDefaults");
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ available: true }), { headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  const selection = { ...DEFAULT_QUALITY_FILTERS, workflow: "all" as const, playback: "dolby-vision-only" as const };
  await fetchQualityReport({ filters: selection, offset: 25, limit: 25 });
  const url = new URL(fetchMock.mock.calls[0]![0] as string, "http://localhost");
  expect(url.searchParams.get("playback")).toBe("dolby-vision-only");
  expect(url.searchParams.get("offset")).toBe("25");
  const csv = new URL(createQualityExportUrl(selection), "http://localhost");
  expect(csv.searchParams.get("playback")).toBe("dolby-vision-only");
  expect(csv.searchParams.has("offset")).toBe(false);
  expect(csv.searchParams.has("limit")).toBe(false);
});

describe("network failures", () => {
  it("says in Dutch that the server is unreachable instead of the browser's English TypeError", async () => {
    for (const browserMessage of ["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource."]) {
      vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError(browserMessage));
      await expect(fetchStatistics()).rejects.toThrow("Server niet bereikbaar. Controleer je verbinding.");
    }
  });

  it("keeps an aborted request an abort, so callers still ignore it", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new DOMException("Aborted", "AbortError"));
    await expect(fetchStatistics()).rejects.toMatchObject({ name: "AbortError" });
  });

  it("does not hide a TypeError that happened after an abort", async () => {
    const controller = new AbortController();
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => { controller.abort(); throw new TypeError("Failed to fetch"); });
    await expect(fetchStatistics(controller.signal)).rejects.toThrow("Failed to fetch");
  });
});

