import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProcessingQueuePanel } from "../components/ProcessingQueuePanel";
import type { ProcessingActiveWorker, ProcessingQueueGroups } from "../lib/processingProjection";
import type { QualityControlItem, QualityControlWorkspace, TdarrQueueItem, TdarrWorkspace } from "../lib/types";

function queueItem(id: number, status: TdarrQueueItem["status"], title: string): TdarrQueueItem {
  return {
    id,
    batchId: `batch-${id}`,
    mediaId: id,
    externalRunId: `run-${id}`,
    title,
    sourcePath: `/media/${title}.mkv`,
    tdarrPath: `/mnt/media/${title}.mkv`,
    tdarrLibraryId: "movies",
    tdarrLibraryName: "Films",
    sourceSizeBytes: 4_000_000_000,
    sourceCodec: "h264",
    status,
    tdarrStatus: status,
    submittedAt: "2026-09-16T17:00:00.000Z",
    lastCheckedAt: "2026-09-16T18:00:00.000Z",
    error: null,
  };
}

function activeWorker(file: string | null): ProcessingActiveWorker {
  return {
    id: "worker-1",
    type: "gpu",
    file,
    progress: 45,
    fps: 90,
    eta: null,
    stage: "Transcode",
    startedAt: "2026-09-16T18:00:00.000Z",
    sourceSizeBytes: 4_000_000_000,
    outputSizeBytes: 1_000_000_000,
    nodeName: "RTX 4080 Super",
  };
}

function qualityItem(mediaId: number, runId: string): QualityControlItem {
  return {
    mediaId, reportItemId: `report-${runId}`, title: "Actieve film", path: "/media/Actieve film.mkv", codec: "hevc",
    resolution: "1080p", hdrType: "HDR10", sourceTier: "WEB-DL", sourceConfidence: "high", actionPriority: 50,
    recommendation: null, reasons: null, workflowState: "processing",
    latestRun: { externalRunId: runId, state: "processing", encoder: null, cq: null, preset: null, sourceSizeBytes: 4_000_000_000,
      outputSizeBytes: null, savingPercent: null, startedAt: null, completedAt: null, updatedAt: null, error: null,
      comparisonCount: 0, comparisonFailures: 0, comparisonMetric: null, comparisonScore: null, evidenceScope: null,
      sampleCount: null, sampleDurationSeconds: null, streamValidationPassed: null, policyVersion: null },
  };
}

function qualityWorkspace(processing: QualityControlItem[]): QualityControlWorkspace {
  return { generatedAt: "2026-09-16T18:00:00.000Z", summary: { total: processing.length, states: { "ready-to-encode": 0, processing: processing.length, "qc-pending": 0, verified: 0, preserved: 0, "qc-failed": 0, "source-review": 0, exception: 0, "av1-existing": 0, "assessment-pending": 0 }, needsAttention: 0, unlinkedEvidence: 0, assessedPercent: 100, verifiedPercent: 0 }, review: [], ready: [], processing };
}

const groups: ProcessingQueueGroups = {
  handoff: [queueItem(1, "submitted", "Overdracht film")],
  waiting: [queueItem(2, "queued", "Wachtfilm A"), queueItem(3, "queued", "Wachtfilm B")],
  processing: [queueItem(4, "processing", "Actieve film")],
  terminal: [],
  unknown: [],
};

const tdarr: TdarrWorkspace = {
  configured: true,
  reachable: true,
  checkedAt: "2026-09-16T18:00:00.000Z",
  queue: [...groups.handoff, ...groups.waiting, ...groups.processing],
  automation: {
    enabled: true,
    status: "running",
    intervalMs: 30_000,
    batchSize: 1,
    maxActive: 5,
    active: 2,
    pendingReady: 4,
    blockedItems: 0,
    lastRunAt: "2026-09-16T18:00:00.000Z",
    lastSubmitted: 1,
    lastBatchId: "batch-4",
    lastError: null,
    forecast: {
      averageEncodeSeconds: 3_600,
      completed24h: 7,
      retained: 1,
      completed: 6,
      verifiedConversions: 5,
      sourceBytes: 3_000_000_000,
      outputBytes: 1_500_000_000,
      savedBytes: 1_500_000_000,
      savingPercent: 50,
      estimatedDrainSeconds: 5_400,
    },
  },
  error: null,
};

afterEach(cleanup);

describe("ProcessingQueuePanel activity rail", () => {
  it("shows one current file and its worker together, proxies artwork, and refreshes artwork in the open dossier", () => {
    const current = groups.processing[0]!;
    const posterUrl = "https://image.tmdb.org/t/p/w342/current.jpg";
    const active = { ...current, artwork: { mediaId: current.mediaId, path: current.sourcePath, posterUrl } };
    const currentGroups = { handoff: [], waiting: [], processing: [active], terminal: [], unknown: [] };
    const workers = [activeWorker(active.tdarrPath)];
    const view = render(<ProcessingQueuePanel data={null} groups={currentGroups} statusUnknown={false} tdarr={tdarr} workers={workers} />);
    const row = screen.getByRole("button", { name: /Bezig: Actieve film/ });
    expect(screen.getAllByRole("button", { name: /Bezig: Actieve film/ })).toHaveLength(1);
    expect(within(row).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "45");
    expect(within(row).getByText(/RTX 4080 Super/)).toBeInTheDocument();
    const image = row.querySelector("img")!;
    expect(image).toHaveAttribute("src", `/api/artwork?variant=thumb&url=${encodeURIComponent(posterUrl)}`);
    expect(image).toHaveAttribute("alt", "");
    expect(image).toHaveAttribute("loading", "lazy");
    row.focus(); fireEvent.click(row);
    expect(screen.getByRole("dialog").querySelector("img")).toHaveAttribute("src", `/api/artwork?variant=detail&url=${encodeURIComponent(posterUrl)}`);
    const technical = within(screen.getByRole("dialog")).getByText("Technische details");
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Sluiten" })).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(technical).toHaveFocus();
    view.rerender(<ProcessingQueuePanel data={null} groups={{ ...currentGroups, processing: [{ ...active, artwork: null }] }} statusUnknown={false} tdarr={tdarr} workers={workers} />);
    expect(technical).toHaveFocus(); // Polling must not reset focus to the close button.
    expect(screen.getByRole("dialog").querySelector("img")).toBeNull();
    expect(screen.getByRole("dialog").querySelector(".processing-queue-detail__artwork")).toHaveTextContent("▣");
    fireEvent.keyDown(document, { key: "Tab" });
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Sluiten" })).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(row).toHaveFocus();
  });

  it("preserves the named task and drawer controls when proxy artwork fails or identity is unknown", () => {
    const active = { ...groups.processing[0]!, artwork: { mediaId: 4, path: groups.processing[0]!.sourcePath, posterUrl: "https://image.tmdb.org/t/p/w342/missing.jpg" } };
    const view = render(<ProcessingQueuePanel data={null} groups={{ ...groups, processing: [active] }} statusUnknown={false} tdarr={tdarr} workers={[]} />);
    const row = screen.getByRole("button", { name: /Bezig: Actieve film/ });
    fireEvent.error(row.querySelector("img")!);
    expect(row.querySelector("img")).toBeNull();
    // The row thumbnail is decoration beside the title: without artwork the row keeps its name and stays operable.
    expect(row).toHaveTextContent("Actieve film");
    expect(row).toHaveAccessibleName(/Bezig: Actieve film/);
    fireEvent.click(row);
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Sluiten" })).toBeVisible();
    view.rerender(<ProcessingQueuePanel data={null} groups={groups} statusUnknown tdarr={tdarr} workers={[]} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("Platformtaken onbekend")).toBeVisible();
  });
  it("opens exact media identity and generation-bound evidence from the processing drawer", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ mediaId: 4, currentRunId: "run-4", attempts: [{ id: "run-4", current: true, state: "completed", terminalOutcome: "retained", createdAt: "2026-10-11T01:00:00Z", completedAt: "2026-10-11T02:00:00Z", sourceImportedAt: "2026-10-10T01:00:00Z", sourceSizeBytes: 4000000000, comparisons: [], validation: null }], page: { offset: 0, total: 1, hasMore: false } }), { status: 200, headers: { "Content-Type": "application/json" } }));
    fetch.mockClear();
    render(<ProcessingQueuePanel data={qualityWorkspace([qualityItem(4, "run-4")])} groups={groups} statusUnknown={false} tdarr={tdarr} workers={[]} />);
    fireEvent.click(screen.getByRole("button", { name: /Bezig: Actieve film/ }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("region", { name: "Gedeeld media- en kwaliteitsdossier" })).toHaveTextContent(/Media-ID\s*4/);
    fireEvent.click(within(dialog).getByText("Kwaliteitsbewijs en bestandsgeneratie"));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/platform/ledger/4/evidence?offset=0", expect.anything()));
    expect(await within(dialog).findByText("Actuele generatie · Bewust behouden")).toBeInTheDocument();
    expect(within(dialog).getAllByRole("region", { name: "Gedeeld media- en kwaliteitsdossier" }).at(-1)).toHaveTextContent(/Actuele generatie/);
  });
  it("does not fetch the current media ledger for a queue row whose run identifies a replaced generation", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ mediaId: 4, currentRunId: "new-run", attempts: [], page: { offset: 0, total: 0, hasMore: false } }), { status: 200, headers: { "Content-Type": "application/json" } }));
    fetch.mockClear();
    render(<ProcessingQueuePanel data={qualityWorkspace([qualityItem(4, "new-run")])} groups={groups} statusUnknown={false} tdarr={tdarr} workers={[]} />);
    fireEvent.click(screen.getByRole("button", { name: /Bezig: Actieve film/ }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("region", { name: "Gedeeld media- en kwaliteitsdossier" })).toHaveTextContent(/Media-ID\s*Onbekend/);
    fireEvent.click(within(dialog).getByText("Kwaliteitsbewijs en bestandsgeneratie"));
    expect(await within(dialog).findByText(/Geen generatiegebonden meetbewijs gekoppeld/)).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining("/api/platform/ledger/"), expect.anything());
  });
  it("makes every task reachable through search, status filtering and bounded pages", () => {
    const waiting = Array.from({ length: 30 }, (_, i) => queueItem(i + 10, "queued", `Film ${String(i).padStart(2, "0")}`));
    render(<ProcessingQueuePanel data={null} groups={{ ...groups, waiting }} statusUnknown={false} tdarr={tdarr} workers={[]} />);
    expect(screen.getByText("1–20 van 32 taken")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Volgende taken" }));
    expect(screen.getByRole("button", { name: /In wachtrij: Film 29/ })).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "Zoek verwerkingstaak" }), { target: { value: "Film 29" } });
    expect(screen.getByText("1–1 van 1 taken")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "Taakstatus" }), { target: { value: "processing" } });
    expect(screen.getByText("Geen taken voor deze filters")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Filters wissen" }));
    expect(screen.getByText("1–20 van 32 taken")).toBeInTheDocument();
  });
  it("projects truthful grouped activity and real automation forecast data", () => {
    render(<ProcessingQueuePanel data={null} groups={groups} statusUnknown={false} tdarr={tdarr} workers={[]} />);

    const rail = screen.getByRole("region", { name: "Actueel verwerkingsbeeld" });
    expect(within(rail).getByText("Overdracht")).toBeInTheDocument();
    expect(within(rail).getByText("Wachtrij")).toBeInTheDocument();
    expect(within(rail).getByText("Bezig")).toBeInTheDocument();
    expect(within(rail).getByText("Live groepsbeeld · geen Tdarr-wachtrijpositie")).toBeInTheDocument();
    expect(within(rail).getByText("1 van 5 vrij")).toBeInTheDocument();
    expect(within(rail).getByText("7 afgerond")).toBeInTheDocument();
    expect(within(rail).getByText("1 u 30 min")).toBeInTheDocument();
    expect(within(rail).getByText("Geverifieerde totale besparing")).toBeInTheDocument();
    expect(within(rail).getByText("1,5 GB · 5 bestanden")).toBeInTheDocument();
  });

  it("counts exact correlated workers only once and exposes unmatched activity separately", () => {
    const correlated = activeWorker(groups.processing[0]!.tdarrPath);
    const unmatched = { ...activeWorker("/mnt/media/manual-job.mkv"), id: "worker-2" };
    render(<ProcessingQueuePanel data={null} groups={groups} statusUnknown={false} tdarr={tdarr} workers={[correlated, unmatched]} />);

    const rail = screen.getByRole("region", { name: "Actueel verwerkingsbeeld" });
    expect(within(rail).getByText("0 van 5 vrij")).toBeInTheDocument();
    expect(within(rail).getByText("1 niet aan platformtaak gekoppeld")).toBeInTheDocument();
  });

  it("does not imply live queue activity when Tdarr state is unknown", () => {
    render(<ProcessingQueuePanel data={null} groups={groups} statusUnknown tdarr={{ ...tdarr, reachable: false }} workers={[]} />);

    expect(screen.getByText("Platformtaken onbekend")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Actueel verwerkingsbeeld" })).not.toBeInTheDocument();
  });
});
