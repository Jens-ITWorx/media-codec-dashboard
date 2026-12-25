import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProcessingCandidatePreview } from "../components/ProcessingCandidatePreview";
import { ProcessingRecovery } from "../components/ProcessingRecovery";
import { SourceProblemsPanel } from "../components/SourceProblemsPanel";
import { useQualityControl } from "../hooks/useQualityControl";
import { useQualityReport } from "../hooks/useQualityReport";
import { useStatistics } from "../hooks/useStatistics";
import { fetchQualityControl, fetchQualityReport, fetchStatistics } from "../lib/api";
import { apiFetch } from "../lib/auth";
import type { QualityReportFilters } from "../lib/types";

vi.mock("../lib/api", () => ({ fetchQualityControl: vi.fn(), fetchQualityReport: vi.fn(), fetchStatistics: vi.fn() }));
vi.mock("../lib/auth", async (importOriginal) => ({ ...await importOriginal<typeof import("../lib/auth")>(), apiFetch: vi.fn() }));

let hidden = false;
Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });

afterEach(() => {
  cleanup();
  hidden = false;
  vi.resetAllMocks();
  vi.useRealTimers();
});

const offline = () => new Error("Server niet bereikbaar. Controleer je verbinding.");
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => { resolve = yes; });
  return { promise, resolve };
}

const reportFilters: QualityReportFilters = {
  codec: "all", collection: null, decision: "all", deep: "all", direction: "desc", hdr: "all", minPriority: 0, mediaKind: "all",
  search: "", sort: "priority", workflow: "replace", av1Health: "all", evidence: "all",
};
const report = { available: true, items: [], collections: [], page: { hasMore: true, limit: 25, offset: 0, returned: 0, total: 60 } } as never;
const statistics = { generatedAt: "2026-11-17T00:00:00.000Z", cache: { stale: false, refreshing: false, refreshedAt: "2026-11-17T00:00:00.000Z" } } as never;

// A failing first tick makes the next one wait twice the interval instead of firing again after one interval.
async function expectBackoff(intervalMs: number, calls: () => number) {
  await flush();
  expect(calls()).toBe(1);
  await advance(intervalMs);
  expect(calls()).toBe(2);
  await advance(intervalMs);
  expect(calls()).toBe(2);
  await advance(intervalMs);
  expect(calls()).toBe(3);
}

describe("pollers that used to swallow their failures now back off", () => {
  it("the quality control (Overzicht, Verwerking)", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchQualityControl).mockRejectedValue(offline());
    const { result } = renderHook(() => useQualityControl(true));
    await expectBackoff(45_000, () => vi.mocked(fetchQualityControl).mock.calls.length);
    expect(result.current.error).toBe("Server niet bereikbaar. Controleer je verbinding.");
  });

  it("Inzichten", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchStatistics).mockRejectedValue(offline());
    const { result } = renderHook(() => useStatistics(true));
    await expectBackoff(30_000, () => vi.mocked(fetchStatistics).mock.calls.length);
    expect(result.current.error).toBe("Server niet bereikbaar. Controleer je verbinding.");
  });

  it("the quality report", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchQualityReport).mockRejectedValue(offline());
    const { result } = renderHook(() => useQualityReport({ enabled: true, filters: reportFilters, selectedId: null }));
    await advance(350);
    await expectBackoff(30_000, () => vi.mocked(fetchQualityReport).mock.calls.length);
    expect(result.current.error).toBe("Server niet bereikbaar. Controleer je verbinding.");
  });

  it("the recovery status in Verwerking", async () => {
    vi.useFakeTimers();
    vi.mocked(apiFetch).mockRejectedValue(offline());
    render(<ProcessingRecovery />);
    await expectBackoff(15_000, () => vi.mocked(apiFetch).mock.calls.filter(([url]) => url === "/api/operations/tdarr/quality-retries").length);
  });

  it("the source problems", async () => {
    vi.useFakeTimers();
    vi.mocked(apiFetch).mockRejectedValue(offline());
    render(<SourceProblemsPanel />);
    await expectBackoff(60_000, () => vi.mocked(apiFetch).mock.calls.length);
    expect(screen.getByText("Bronproblemen konden niet worden geladen.")).toBeInTheDocument();
  });

  it("the candidate preview", async () => {
    vi.useFakeTimers();
    vi.mocked(apiFetch).mockRejectedValue(offline());
    render(<ProcessingCandidatePreview />);
    await expectBackoff(60_000, () => vi.mocked(apiFetch).mock.calls.length);
    expect(screen.getByRole("alert")).toHaveTextContent("Actuele kandidaten konden niet worden geladen");
  });
});

describe("a background tick does not interrupt the operator", () => {
  it("leaves a running page change of the quality report alone", async () => {
    vi.useFakeTimers();
    const pageChange = deferred<never>();
    vi.mocked(fetchQualityReport).mockResolvedValueOnce(report).mockReturnValueOnce(pageChange.promise).mockResolvedValue(report);
    const { result } = renderHook(() => useQualityReport({ enabled: true, filters: reportFilters, selectedId: null }));
    await flush();
    expect(fetchQualityReport).toHaveBeenCalledTimes(1);
    let change!: Promise<void>;
    act(() => { change = result.current.goToPage(1); });
    await advance(30_000);
    expect(fetchQualityReport).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fetchQualityReport).mock.calls[1]![0].signal?.aborted).toBe(false);
    await act(async () => { pageChange.resolve(report); await change; });
    expect(result.current.page).toBe(1);
    // The next tick runs normally again, on the page now on screen.
    await advance(30_000);
    expect(fetchQualityReport).toHaveBeenCalledTimes(3);
    expect(vi.mocked(fetchQualityReport).mock.calls[2]![0].offset).toBe(25);
  });

  it("refreshes Inzichten silently and keeps 'Vernieuwen' enabled", async () => {
    vi.useFakeTimers();
    const tick = deferred<never>();
    vi.mocked(fetchStatistics).mockResolvedValueOnce(statistics).mockReturnValueOnce(tick.promise).mockResolvedValue(statistics);
    const { result } = renderHook(() => useStatistics(true));
    await flush();
    expect(result.current.data).not.toBeNull();
    await advance(30_000);
    expect(fetchStatistics).toHaveBeenCalledTimes(2);
    expect(result.current.refreshing).toBe(false);
    await act(async () => { tick.resolve(statistics); });
    const manual = deferred<never>();
    vi.mocked(fetchStatistics).mockReturnValueOnce(manual.promise);
    let refresh!: Promise<void>;
    act(() => { refresh = result.current.refresh(); });
    expect(result.current.refreshing).toBe(true);
    await act(async () => { manual.resolve(statistics); await refresh; });
    expect(result.current.refreshing).toBe(false);
  });

  it("keeps the last candidates on a failed background tick, marked as outdated, without toggling aria-busy", async () => {
    vi.useFakeTimers();
    const candidates = { checkedAt: "2026-11-17T10:00:00Z", totalEligible: 1, excludedUncertain: 0,
      items: [{ mediaId: 8, title: "Grote H264-bron", codec: "h264", sourceTier: "BluRay", sizeBytes: 1_000, rank: 1, reason: "Hoogste winst." }] };
    let reject!: (reason: Error) => void;
    vi.mocked(apiFetch).mockResolvedValueOnce(response(candidates))
      .mockReturnValueOnce(new Promise<Response>((_yes, no) => { reject = no; }));
    const { container } = render(<ProcessingCandidatePreview />);
    await flush();
    const section = container.querySelector("section")!;
    expect(screen.getByText("Grote H264-bron", { selector: "strong" })).toBeInTheDocument();
    await advance(60_000);
    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(section).toHaveAttribute("aria-busy", "false");
    expect(screen.getByRole("button", { name: "Opnieuw controleren" })).toBeEnabled();
    await act(async () => { reject(offline()); });
    expect(screen.getByText("Grote H264-bron", { selector: "strong" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/^Verouderd:/);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
