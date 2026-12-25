import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProcessingWorkspace } from "../components/ProcessingWorkspace";
import type { LiveOperations, QualityControlItem, QualityControlWorkspace, TdarrQueueItem, TdarrWorkspace } from "../lib/types";

// The chosen tab of Verwerking lives in the address; every test starts without one.
afterEach(() => { cleanup(); window.history.replaceState({}, "", "/"); });

const run = { externalRunId: "tdarr-43", state: "completed" as const, encoder: "av1_nvenc", cq: 23, preset: "p7", sourceSizeBytes: 40_000_000_000, outputSizeBytes: 12_000_000_000, savingPercent: 70, startedAt: null, completedAt: "2026-08-25T13:00:00.000Z", updatedAt: "2026-08-25T13:00:00.000Z", error: null, comparisonCount: 1, comparisonFailures: 0, comparisonMetric: "xpsnr" as const, comparisonScore: 44.2, evidenceScope: "sampled-aggregate" as const, sampleCount: 5, sampleDurationSeconds: 8, streamValidationPassed: true, policyVersion: null };

function qualityItem(overrides: Partial<QualityControlItem> = {}): QualityControlItem {
  return {
    mediaId: 43, reportItemId: null, title: "Verified output", path: "/movies/verified.mkv", codec: "av1", resolution: "3840x2160", hdrType: "HDR10",
    sourceTier: "REMUX", sourceConfidence: "high", actionPriority: 2, recommendation: null, reasons: null, workflowState: "verified", latestRun: run,
    ...overrides,
  };
}

function workspaceData(processing: QualityControlItem[] = [qualityItem()]): QualityControlWorkspace {
  return {
    generatedAt: "2026-08-25T13:00:00.000Z",
    summary: { total: 10, needsAttention: 0, unlinkedEvidence: 0, assessedPercent: 100, verifiedPercent: 70,
      states: { "assessment-pending": 0, "source-review": 0, "ready-to-encode": 1, processing: 0, "av1-existing": 0, "qc-pending": 0, verified: 7, preserved: 0, "qc-failed": 0, exception: 0 } },
    review: [], ready: [], processing,
  };
}

function queueItem(id: number, status: TdarrQueueItem["status"], title: string, tdarrPath: string): TdarrQueueItem {
  return { id, batchId: `batch-${id}`, mediaId: id, externalRunId: `run-${id}`, title, sourcePath: `/media/${title}.mkv`, tdarrPath,
    tdarrLibraryId: "movies", tdarrLibraryName: "Films", status, tdarrStatus: status, submittedAt: "2026-09-16T17:00:00.000Z", lastCheckedAt: "2026-09-16T18:00:00.000Z", error: null };
}

const node = { id: "node-1", name: "RTX 4080 Super", paused: false, workers: 2, activeWorkers: 0, gpuWorkers: 2, cpuWorkers: 0, healthCheckWorkers: 0, active: [] };
const worker = (id: string, file: string, type = "transcodegpu") => ({ id, type, file, progress: 58.4, fps: 47, eta: "12m", stage: "AV1 encode", startedAt: null, sourceSizeBytes: null, outputSizeBytes: null });

function tdarr(overrides: Partial<TdarrWorkspace> = {}): TdarrWorkspace {
  return {
    configured: true, reachable: true, checkedAt: "2026-09-21T12:00:00.000Z", version: "2.89.01", error: null, queue: [],
    globalPause: { paused: false, reason: null, checkedAt: new Date().toISOString(), stale: false, error: null },
    nodes: [node],
    qualityReporting: { ready: true, configuredFlows: 2, requiredFlows: 2, missingLibraries: [], error: null },
    automation: {
      enabled: true, status: "idle", intervalMs: 60_000, batchSize: 1, maxActive: 2, active: 1, pendingReady: 5, blockedItems: 0,
      lastRunAt: "2026-09-21T12:00:00.000Z", lastSubmitted: 0, lastBatchId: null, lastError: null, maintenanceActive: true,
      settings: { enabled: true, batchSize: 1, maxActive: 2, perCollectionLimit: 2, maintenanceStart: "01:00", maintenanceEnd: "07:00", updatedAt: null },
      storage: { availableBytes: 600_000_000_000, totalBytes: 4_000_000_000_000, minimumFreeBytes: 536_870_912_000, reservedForBatchBytes: 20_000_000_000, safe: true },
    },
    ...overrides,
  };
}

const live = (workspace: TdarrWorkspace | null): LiveOperations => ({
  generatedAt: "2026-09-21T12:00:00.000Z",
  audit: { available: false, status: "idle", phase: null, phaseLabel: null, completed: 0, total: 0, percent: 0, currentFile: null, startedAt: null, updatedAt: null, elapsedSeconds: null, etaSeconds: null, throughputPerHour: null, freshnessSeconds: null },
  tdarr: workspace,
} as unknown as LiveOperations);

/** Opens one of the four tabs of Verwerking; problems open first when nothing runs (Afwerking slice 1). */
const openMainTab = (name: string) => fireEvent.click(within(screen.getByRole("tablist", { name: "Verwerking" })).getByRole("tab", { name: new RegExp(`^${name}`) }));
const follows = (first: Element, second: Element) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

describe("Verwerking (Regiekamer spec 6.4)", () => {
  it("anchors the one compact conditions line to the spine and its steps when every gate is ready, under the tabs", () => {
    render(<ProcessingWorkspace data={workspaceData()} error={null} live={live(tdarr())} loading={false} />);
    const conditions = screen.getByRole("region", { name: "Voorwaarden voor automatische verwerking" });
    expect(within(conditions).getByText("Nieuwe taken kunnen starten · 6 van 6 voorwaarden in orde")).toBeVisible();
    expect(conditions.querySelector("details")).toBeNull();
    // Hybride v3: under the (empty) band and the idle lead, beside what comes next; never on its own beside the task.
    expect(conditions.closest(".pw-under")?.previousElementSibling).toBe(screen.getByRole("region", { name: "Lopende taak" }).closest(".pw-head"));
    expect(conditions.closest(".pw-head")).toBeNull();
    expect(follows(screen.getByRole("region", { name: "Omzetting" }), screen.getByRole("region", { name: "Lopende taak" }))).toBe(true);
    expect(follows(screen.getByRole("region", { name: "Lopende taak" }), conditions)).toBe(true);
    // Hybride v3: the tabs stand right under the title; the conditions stay above every tab panel.
    expect(follows(screen.getByRole("tablist", { name: "Verwerking" }), conditions)).toBe(true);
    expect(conditions.closest("[role=tabpanel]")).toBeNull();
  });

  it("expands the conditions without interaction as soon as one gate is blocked", () => {
    render(<ProcessingWorkspace data={workspaceData()} error={null} live={live(tdarr({ nodes: [{ ...node, paused: true }] }))} loading={false} />);
    const line = screen.getByRole("list", { name: "Voorwaarden" });
    expect(line.closest("details")).toBeNull();
    expect(within(line).getAllByRole("listitem")[0]).toHaveTextContent("Worker: Tdarr-node is gepauzeerd");
    expect(screen.queryByText(/van \d+ voorwaarden in orde/)).not.toBeInTheDocument();
    expect(follows(screen.getByRole("tablist", { name: "Verwerking" }), line)).toBe(true);
    expect(line.closest("[role=tabpanel]")).toBeNull();
  });

  it("expands the conditions without interaction while the live state is unknown and never claims that nothing runs", () => {
    render(<ProcessingWorkspace data={workspaceData()} error={null} live={live(null)} liveError="De Tdarr-status is niet beschikbaar" loading={false} />);
    const line = screen.getByRole("list", { name: "Voorwaarden" });
    expect(line.closest("details")).toBeNull();
    expect(within(line).getByText("Automatisering: Status nog niet bevestigd")).toBeVisible();
    // The unknown state opens Problemen; the running task under Nu still says it is not confirmed.
    expect(within(screen.getByRole("tablist", { name: "Verwerking" })).getByRole("tab", { name: /^Problemen/ })).toHaveAttribute("aria-selected", "true");
    openMainTab("Nu");
    const now = screen.getByRole("region", { name: "Lopende taak" });
    expect(within(now).getByRole("heading", { name: "Lopende taak nog niet bevestigd" })).toBeVisible();
    expect(screen.queryByText("Er loopt nu niets")).not.toBeInTheDocument();
    // An unknown time window is not shown as if it were open or closed.
    expect(within(now).queryByText(/Tijdvenster/)).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Actief/ })).toHaveTextContent("Actief —");
    expect(screen.getByRole("tab", { name: /Wachtrij/ })).toHaveTextContent("Wachtrij —");
  });

  it("shows the running conversion with identity from the one matching task", () => {
    const item = queueItem(43, "processing", "Queue title", "/mnt/media/movies/verified.mkv");
    render(<ProcessingWorkspace data={workspaceData([qualityItem({ workflowState: "processing" })])} error={null} loading={false}
      live={live(tdarr({ queue: [item], nodes: [{ ...node, activeWorkers: 2, active: [worker("w1", "/mnt/media/movies/verified.mkv"), worker("w2", "/mnt/media/Series/Other.S01E02.mkv")] }] }))} />);
    const now = screen.getByRole("region", { name: "Lopende taak" });
    expect(within(now).getByRole("heading", { name: "Queue title" })).toBeVisible();
    expect(within(now).getByText("Nu bezig · RTX 4080 Super")).toBeVisible();
    expect(within(now).getByText(/58\s%/)).toBeInTheDocument();
    // Places and storage are in the conditions; nothing in this region waits for a pointer to be seen.
    expect(within(screen.getByRole("region", { name: "Voorwaarden voor automatische verwerking" })).getByText(/600 GB vrij/)).toBeInTheDocument();
    expect(now.querySelector(".ds-reveal-row")).toBeNull();
    // Remaining time is not shown as a stable figure.
    expect(within(now).queryByText(/12m/)).not.toBeInTheDocument();
    // The other worker stays visible in the active list.
    const workers = screen.getByRole("region", { name: "Actieve Tdarr-workers" });
    expect(within(workers).getByText("Other.S01E02.mkv", { selector: "h4" })).toBeInTheDocument();
    expect(within(workers).getAllByRole("article")).toHaveLength(2);
  });

  it("does not borrow a title for a worker whose path matches no task", () => {
    render(<ProcessingWorkspace data={workspaceData()} error={null} loading={false}
      live={live(tdarr({ nodes: [{ ...node, activeWorkers: 1, active: [worker("w1", "/mnt/media/Films/Unlinked.mkv")] }] }))} />);
    const now = screen.getByRole("region", { name: "Lopende taak" });
    // A short name from the file, never a borrowed title; the file itself stays small beside it.
    expect(within(now).getByRole("heading", { name: "Unlinked" })).toBeVisible();
    expect(within(now).getByText("Unlinked.mkv")).toHaveAttribute("title", "/mnt/media/Films/Unlinked.mkv");
    expect(within(now).getByText(/Taakkoppeling nog niet bevestigd/)).toBeVisible();
    expect(now.querySelector("img")).toBeNull();
  });

  it("does not claim that nothing runs when Tdarr counts an active worker without task details", () => {
    render(<ProcessingWorkspace data={workspaceData()} error={null} loading={false} live={live(tdarr({ nodes: [{ ...node, activeWorkers: 1, active: [] }] }))} />);
    const now = screen.getByRole("region", { name: "Lopende taak" });
    expect(within(now).queryByText("Er loopt nu niets")).not.toBeInTheDocument();
  });

  it("does not claim that nothing runs while a task is reported as processing without worker telemetry", () => {
    render(<ProcessingWorkspace data={workspaceData()} error={null} loading={false}
      live={live(tdarr({ queue: [queueItem(7, "processing", "Film in verwerking", "/mnt/media/Films/Verwerking.mkv")], nodes: [{ ...node, activeWorkers: 0, active: [] }] }))} />);
    const now = screen.getByRole("region", { name: "Lopende taak" });
    expect(within(now).queryByText("Er loopt nu niets")).not.toBeInTheDocument();
    expect(within(now).getByRole("heading", { name: "Verwerking gemeld zonder workertelemetrie" })).toBeVisible();
  });

  it("gives the admission reason when nothing runs and the state is confirmed", () => {
    render(<ProcessingWorkspace data={workspaceData()} error={null} loading={false} live={live(tdarr({ automation: { ...tdarr().automation!, maintenanceActive: false } }))} />);
    const now = screen.getByRole("region", { name: "Lopende taak" });
    expect(within(now).getByRole("heading", { name: "Er loopt nu niets" })).toBeVisible();
    expect(within(now).getByText("Wacht op het verwerkingstijdvenster")).toBeVisible();
    expect(within(now).getByText("Tijdvenster 01:00–07:00 · gesloten")).toBeVisible();
    expect(now.querySelector(".ds-reveal-row")).toBeNull();
  });

  it("keeps the four main tabs and, under Nu, the sub-views in the order active, queue, verification, recent", () => {
    render(<ProcessingWorkspace data={workspaceData()} error={null} live={live(tdarr())} loading={false} />);
    // "Actie nodig" became the Problemen tab (Afwerking slice 1).
    expect(within(screen.getByRole("tablist", { name: "Verwerking" })).getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Nu", "Problemen 0", "Volgende", "Beheer"]);
    expect(within(screen.getByRole("tablist", { name: "Verwerkingsoverzicht" })).getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Actief 0", "Wachtrij 0", "Verifiëren 0", "Recent 1"]);
  });

  it("never overrides the tab the user chose when live data arrives later", () => {
    const view = render(<ProcessingWorkspace data={workspaceData()} error={null} live={live(null)} loading={false} />);
    fireEvent.click(screen.getByRole("tab", { name: /Recent/ }));
    view.rerender(<ProcessingWorkspace data={workspaceData()} error={null} loading={false} live={live(tdarr({ queue: [queueItem(7, "queued", "Later", "/mnt/media/later.mkv")] }))} />);
    expect(screen.getByRole("tab", { name: /Recent/ })).toHaveAttribute("aria-selected", "true");
  });

  it("puts status and queue before the manual controls, which live under Beheer", () => {
    render(<ProcessingWorkspace data={workspaceData()} error={null} live={live(tdarr())} loading={false} />);
    const tabs = screen.getByRole("tablist", { name: "Verwerkingsoverzicht" });
    expect(screen.queryByRole("region", { name: "Omzettingen bedienen" })).not.toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("tablist", { name: "Verwerking" })).getByRole("tab", { name: /^Beheer/ }));
    const admin = screen.getByRole("tabpanel", { name: /^Beheer/ });
    expect(within(admin).getByRole("region", { name: "Omzettingen bedienen" })).toBeVisible();
    expect(within(admin).getByRole("region", { name: "Tdarr-nodes bedienen" })).toBeVisible();
    expect(follows(tabs, screen.getByRole("region", { name: "Omzettingen bedienen" }))).toBe(true);
    expect(follows(tabs, screen.getByRole("region", { name: "Tdarr-nodes bedienen" }))).toBe(true);
  });

  it("starts the other tabs with their own content: what runs and conditions that are in order stand under Nu", () => {
    render(<ProcessingWorkspace data={workspaceData()} error={null} live={live(tdarr({ queue: [queueItem(43, "processing", "Loopt", "/mnt/media/loopt.mkv")], nodes: [{ ...node, active: [worker("w1", "/mnt/media/loopt.mkv")] }] }))} loading={false} />);
    for (const name of ["Problemen", "Volgende", "Beheer"]) {
      openMainTab(name);
      expect(screen.queryByRole("region", { name: "Lopende taak" })).toBeNull();
      expect(screen.queryByRole("region", { name: "Omzetting" })).toBeNull();
      expect(screen.queryByRole("region", { name: "Voorwaarden voor automatische verwerking" })).toBeNull();
    }
    openMainTab("Nu");
    expect(screen.getByRole("region", { name: "Lopende taak" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Voorwaarden voor automatische verwerking" })).toBeVisible();
  });

  it("shows the queue as rows that keep handoff, waiting and processing apart and imply no position", () => {
    const queue = [queueItem(1, "submitted", "Overdracht film", "/mnt/media/a.mkv"), queueItem(2, "queued", "Wachtfilm", "/mnt/media/b.mkv"), queueItem(3, "processing", "Actieve film", "/mnt/media/c.mkv")];
    render(<ProcessingWorkspace data={workspaceData()} error={null} live={live(tdarr({ queue }))} loading={false} />);
    fireEvent.click(screen.getByRole("tab", { name: /Wachtrij/ }));
    const table = within(screen.getByRole("tabpanel", { name: /Wachtrij/ })).getByRole("table", { name: "Platformtaken" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => within(row).getByRole("button").getAttribute("aria-label"))).toEqual([
      "Bezig: Actieve film. Details openen", "In wachtrij: Overdracht film. Details openen", "In wachtrij: Wachtfilm. Details openen",
    ]);
    // Handoff and waiting share the label; the row itself says which of the two it is.
    expect(rows[1]).toHaveTextContent("De veilige overdracht wordt nog door Tdarr bevestigd.");
    expect(rows[2]).toHaveTextContent("Tdarr heeft de taak bevestigd; ze wacht op een beschikbare worker.");
    expect(within(table).queryByRole("columnheader", { name: /#|Positie|Start/ })).not.toBeInTheDocument();
    expect(screen.getByText("Weergavevolgorde · Tdarr bepaalt de uitvoering")).toBeInTheDocument();
  });

  it("names an empty queue as automation off instead of healthy empty", () => {
    render(<ProcessingWorkspace data={workspaceData()} error={null} loading={false} live={live(tdarr({ automation: { ...tdarr().automation!, enabled: false } }))} />);
    fireEvent.click(screen.getByRole("tab", { name: /Wachtrij/ }));
    const panel = screen.getByRole("tabpanel", { name: /Wachtrij/ });
    expect(within(panel).getByText("Geen platformtaken · automatische verwerking staat uit")).toBeVisible();
    expect(within(panel).queryByText("Geen platformtaken actief")).not.toBeInTheDocument();
  });

  it("shows recent results as rows with the failure in the row itself and the full result for the chosen row", () => {
    const failed = qualityItem({ mediaId: 44, title: "Mislukte film", workflowState: "qc-failed",
      latestRun: { ...run, externalRunId: "tdarr-44", state: "failed", error: "Encoder crashed", failureCode: "encoder", failureDetail: "NVENC gaf een fout" } as QualityControlItem["latestRun"] });
    render(<ProcessingWorkspace data={workspaceData([qualityItem(), failed])} error={null} live={live(tdarr())} loading={false} />);
    openMainTab("Nu");
    fireEvent.click(screen.getByRole("tab", { name: /Recent/ }));
    const panel = screen.getByRole("tabpanel", { name: /Recent/ });
    const table = within(panel).getByRole("table", { name: "Recente resultaten" });
    const failedRow = within(table).getByText("Mislukte film").closest("tr")!;
    expect(failedRow).toHaveTextContent("NVENC gaf een fout");
    const detail = within(panel).getByRole("region", { name: "Volledig resultaat" });
    expect(detail).toHaveTextContent("av1_nvenc · CQ 23 · p7");
    fireEvent.click(within(failedRow).getByRole("button"));
    expect(within(panel).getByRole("region", { name: "Volledig resultaat" })).toHaveTextContent("Diagnose: encoder");
  });

  it("names the episode in a recent row and keeps the technical run id out of the list", () => {
    const episode = qualityItem({ mediaId: 45, title: "Timon & Pumbaa", path: "/media/Series/Timon & Pumbaa/Season 05/Timon & Pumbaa - S05E29 - Titel.mkv",
      latestRun: { ...run, externalRunId: "tdarr-flow:14eb3a99c7b78f186f4c0491cb697200" } as QualityControlItem["latestRun"] });
    render(<ProcessingWorkspace data={workspaceData([episode])} error={null} live={live(tdarr())} loading={false} />);
    fireEvent.click(screen.getByRole("tab", { name: /Recent/ }));
    const panel = screen.getByRole("tabpanel", { name: /Recent/ });
    const table = within(panel).getByRole("table", { name: "Recente resultaten" });
    expect(within(table).getByRole("button", { name: /Timon & Pumbaa · S05E29/ })).toBeInTheDocument();
    expect(table).not.toHaveTextContent("tdarr-flow:14eb3a99");
    // The run id stays available as evidence in the full result.
    expect(within(panel).getByRole("region", { name: "Volledig resultaat" })).toHaveTextContent("tdarr-flow:14eb3a99c7b78f186f4c0491cb697200");
  });

  it("keeps the reason and the next step of a recent result in its row", () => {
    const streamFailed = qualityItem({ mediaId: 51, title: "Streamfout", workflowState: "qc-failed",
      latestRun: { ...run, externalRunId: "tdarr-51", state: "completed", error: null, streamValidationPassed: false } as QualityControlItem["latestRun"] });
    const hdrFailed = qualityItem({ mediaId: 52, title: "HDR-herbeoordeling", workflowState: "qc-failed", policyReevaluation: "dynamic-hdr-to-hdr10",
      latestRun: { ...run, externalRunId: "tdarr-52", state: "completed", error: null } as QualityControlItem["latestRun"] });
    const preserved = qualityItem({ mediaId: 53, title: "Behouden met vervolg", workflowState: "preserved",
      preservationDisposition: { code: "upgrade-recommended", label: "Origineel behouden", summary: "Samenvatting", nextAction: "Zoek een betere bron", reasonCode: "quality-threshold-unmet", reasonLabel: "Kwaliteitsdoel niet gehaald" } as QualityControlItem["preservationDisposition"],
      latestRun: { ...run, externalRunId: "tdarr-53", state: "completed", error: null, preservationReason: "quality-threshold-unmet" } as unknown as QualityControlItem["latestRun"] });
    render(<ProcessingWorkspace data={workspaceData([streamFailed, hdrFailed, preserved])} error={null} live={live(tdarr())} loading={false} />);
    openMainTab("Nu");
    fireEvent.click(screen.getByRole("tab", { name: /Recent/ }));
    const panel = screen.getByRole("tabpanel", { name: /Recent/ });
    const table = within(panel).getByRole("table", { name: "Recente resultaten" });
    const row = (title: string) => within(table).getByText(title).closest("tr")!;
    // A failed check is named in the row, not replaced by the file sizes.
    expect(row("Streamfout")).toHaveTextContent("Streamcontrole niet gehaald");
    expect(row("Streamfout").querySelector(".ds-tag--danger")).not.toBeNull();
    // A re-evaluation note never hides that the run failed.
    expect(row("HDR-herbeoordeling").querySelector(".ds-tag--danger")).not.toBeNull();
    expect(row("HDR-herbeoordeling")).toHaveTextContent("HDR10-beleid");
    // A preserved source that still asks for an action says so in the row.
    expect(row("Behouden met vervolg")).toHaveTextContent("Zoek een betere bron");
    expect(within(panel).getByText("Kies een rij voor het volledige resultaat.")).toBeVisible();
  });

  it("shows skeletons in the final layout while the first load runs", () => {
    render(<ProcessingWorkspace data={null} error={null} loading />);
    // The blocker's live region is mounted too (silent here); the skeleton's status is the one with text.
    expect(screen.getByText("Verwerkingsgeschiedenis laden…")).toHaveAttribute("role", "status");
    expect(document.querySelector(".pw--loading")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    // Audit of De plank: the empty band on its shelf and the step line, as the page will stand; no bars.
    const ghost = document.querySelector(".pw-lying--ghost")!;
    expect(ghost.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(ghost.querySelector(".pw-lying__band")).not.toBeNull();
    expect(document.querySelectorAll(".pw-steps--ghost > li")).toHaveLength(6);
    // Only the heading bar of the status skeleton remains, no blocks of bars.
    expect(document.querySelectorAll(".pw--loading .ds-skeleton")).toHaveLength(1);
  });

  it("keeps the blocker visible above the quiet loading page", () => {
    render(<ProcessingWorkspace data={null} error={null} event={{ key: "storage", title: "Te weinig vrije ruimte", detail: "Er start niets tot dat is opgelost.", route: "processing" }} loading />);
    const block = screen.getByRole("region", { name: "Blokkade" });
    expect(within(block).getByRole("heading", { name: "Te weinig vrije ruimte" })).toBeVisible();
    expect(follows(block, document.querySelector(".pw-lying--ghost")!)).toBe(true);
  });

  it("shows a failed first load at its block with a retry", () => {
    const onRetry = vi.fn();
    render(<ProcessingWorkspace data={null} error="Kwaliteitsdata niet beschikbaar" loading={false} onRetry={onRetry} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Kwaliteitsdata niet beschikbaar");
    fireEvent.click(screen.getByRole("button", { name: "Opnieuw" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("keeps the last good data, marked as stale, when a refresh fails", () => {
    const onRetry = vi.fn();
    render(<ProcessingWorkspace data={workspaceData()} error="Verbinding onderbroken" live={live(tdarr())} loading={false} onRetry={onRetry} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Verbinding onderbroken");
    expect(alert).toHaveTextContent("laatst bekende gegevens");
    fireEvent.click(within(alert).getByRole("button", { name: "Opnieuw" }));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(screen.getByRole("tablist", { name: "Verwerkingsoverzicht" })).toBeInTheDocument();
  });

  it("shows activity warnings in full above the conditions", () => {
    const warnings = Array.from({ length: 5 }, (_, index) => ({ id: `w${index}`, title: `Voortgang stil ${index}`, message: "Geen voortgang", observedSince: "2026-09-21T11:00:00.000Z" }));
    render(<ProcessingWorkspace data={workspaceData()} error={null} loading={false} live={live(tdarr({ activityWarnings: warnings } as Partial<TdarrWorkspace>))} />);
    const region = screen.getByRole("region", { name: "Voortgang controleren" });
    expect(within(region).getAllByRole("heading")).toHaveLength(5);
    expect(follows(region, screen.getByRole("region", { name: "Voorwaarden voor automatische verwerking" }))).toBe(true);
  });
});

describe("Verwerking as a lying spine (De plank)", () => {
  const encoding = (overrides: Partial<ReturnType<typeof worker>> = {}) => ({ ...node, activeWorkers: 1, active: [{ ...worker("w1", "/mnt/media/movies/verified.mkv"), stage: "Execute", sourceSizeBytes: 40_000_000_000, outputSizeBytes: 10_000_000_000, ...overrides }] });
  const storageEvent = { key: "storage", title: "Te weinig vrije ruimte", detail: "Er start niets tot dat is opgelost.", route: "processing" as const };

  it("lays the running conversion on its side, with the six steps under it and no remaining time anywhere", () => {
    const item = queueItem(43, "processing", "Queue title", "/mnt/media/movies/verified.mkv");
    render(<ProcessingWorkspace data={workspaceData([qualityItem({ workflowState: "processing", latestRun: { ...run, state: "processing", comparisonCount: 0, streamValidationPassed: null } })])} error={null} loading={false}
      live={live(tdarr({ queue: [item], nodes: [encoding()] }))} />);
    const spine = screen.getByRole("region", { name: "Omzetting" });
    const bar = within(spine).getByRole("progressbar");
    expect(bar).toHaveAttribute("aria-valuenow", "58.4");
    // Definitieve encode from 5 %: the half-written 10 GB at 58,4 % is an estimate, striped.
    expect(spine.querySelector(".pw-lying__done--estimated")).not.toBeNull();
    expect(spine).toHaveTextContent("40 GB");
    const steps = screen.getByRole("list", { name: "Stappen van de omzetting" });
    expect(within(steps).getAllByRole("listitem")).toHaveLength(6);
    expect(within(steps).getByText("Omzetten naar AV1").closest("li")).toHaveAttribute("aria-current", "step");
    // Hybride v3: one hero; the title of what runs, the band and the steps stand beside the cover.
    expect(spine).toContainElement(screen.getByRole("region", { name: "Lopende taak" }));
    expect(spine).toContainElement(steps);
    // Every gate is ready: the one-line state of the conditions belongs to the hero, right under it.
    expect(spine.nextElementSibling).toContainElement(screen.getByRole("region", { name: "Voorwaarden voor automatische verwerking" }));
    // Tdarr's eta (12m) is not trusted: no remaining time on the whole screen.
    expect(document.body).not.toHaveTextContent(/12m|Resterend circa/);
  });

  it("lets the raw file name wrap at its separators over the whole width of the task, never inside a word", () => {
    const path = "/mnt/media/Films/Home Alone 2 Lost in New York (1992)/Home Alone 2 Lost in New York (1992) - Bluray-2160p h265 DTS-HD MA 5.1.mkv";
    const item = queueItem(43, "processing", "Home Alone 2: Lost in New York", path);
    render(<ProcessingWorkspace data={workspaceData([qualityItem({ path, title: "Home Alone 2: Lost in New York", workflowState: "processing", latestRun: { ...run, state: "processing", comparisonCount: 0, streamValidationPassed: null } })])} error={null} loading={false}
      live={live(tdarr({ queue: [item], nodes: [encoding({ file: path })] }))} />);
    const file = document.querySelector<HTMLElement>(".pw-now__file")!;
    expect(file).toHaveTextContent("Home Alone 2 Lost in New York (1992) - Bluray-2160p h265 DTS-HD MA 5.1.mkv");
    // A break may fall after a hyphen or a dot: "Bluray-" | "2160p", "DTS-" | "HD", "5." | "1".
    expect(file.querySelectorAll("wbr").length).toBeGreaterThanOrEqual(3);
    expect(file.innerHTML).toContain("DTS-<wbr>HD");
  });

  it("shows no running spine and no steps while nothing runs", () => {
    render(<ProcessingWorkspace data={workspaceData()} error={null} live={live(tdarr())} loading={false} />);
    expect(within(screen.getByRole("region", { name: "Omzetting" })).queryByRole("progressbar")).toBeNull();
    expect(screen.queryByRole("list", { name: "Stappen van de omzetting" })).toBeNull();
  });

  it("makes the blocker the heading, on every tab, announced once and never folded away", () => {
    const view = render(<ProcessingWorkspace data={workspaceData()} error={null} event={storageEvent} live={live(tdarr())} loading={false} />);
    for (const name of ["Problemen", "Volgende", "Beheer", "Nu"]) {
      openMainTab(name);
      const block = screen.getByRole("region", { name: "Blokkade" });
      expect(within(block).getByRole("heading", { level: 2, name: "Te weinig vrije ruimte" })).toBeVisible();
      expect(block).toHaveTextContent("Er start niets tot dat is opgelost.");
      expect(block.closest("details")).toBeNull();
      expect(follows(block, screen.getByRole("tablist", { name: "Verwerking" }))).toBe(true);
    }
    const status = screen.getAllByRole("status").find((element) => element.textContent?.includes("Te weinig vrije ruimte"))!;
    expect(status).toHaveTextContent("Te weinig vrije ruimte. Er start niets tot dat is opgelost.");
    // A poll with the same blocker does not change the live region, so nothing is announced again.
    view.rerender(<ProcessingWorkspace data={{ ...workspaceData() }} error={null} event={{ ...storageEvent }} live={live(tdarr())} loading={false} />);
    expect(status).toBeInTheDocument();
    expect(status).toHaveTextContent("Te weinig vrije ruimte. Er start niets tot dat is opgelost.");
  });

  // The shell leaves its blocker line out on Verwerking, so the screen says what blocks even before its data is there.
  it.each([
    ["while the first load runs", { error: null, loading: true }],
    ["when the first load fails", { error: "Kwaliteitsdata niet beschikbaar", loading: false }],
  ])("keeps the blocker heading, its stale time and its announcement %s", (_case, state) => {
    const freshness = { lastSuccessfulAt: new Date(2026, 11, 14, 14, 1).getTime(), stale: true };
    render(<ProcessingWorkspace data={null} event={storageEvent} freshness={freshness} {...state} />);
    const block = screen.getByRole("region", { name: "Blokkade" });
    expect(within(block).getByRole("heading", { level: 2, name: "Te weinig vrije ruimte" })).toBeVisible();
    expect(block).toHaveTextContent("Er start niets tot dat is opgelost.");
    expect(block).toHaveTextContent("Laatst bijgewerkt om 14:01. Wat van Tdarr komt, is onbekend.");
    const status = screen.getAllByRole("status").find((element) => element.textContent?.includes("Te weinig vrije ruimte"));
    // Outside the busy skeleton, so the announcement is not held back.
    expect(block.closest("[aria-busy='true']")).toBeNull();
    expect(status!.closest("[aria-busy='true']")).toBeNull();
    expect(status).toHaveTextContent("Te weinig vrije ruimte. Er start niets tot dat is opgelost. Laatst bijgewerkt om 14:01");
  });

  it("names an unreachable Tdarr as the heading while the first load runs", () => {
    render(<ProcessingWorkspace data={null} error={null} loading statusKind="unreachable" />);
    expect(within(screen.getByRole("region", { name: "Blokkade" })).getByRole("heading", { level: 2, name: "Tdarr antwoordt niet" })).toBeVisible();
  });

  it("keeps a silent live region and no blocker heading while nothing blocks", () => {
    render(<ProcessingWorkspace data={workspaceData()} error={null} freshness={{ lastSuccessfulAt: Date.now(), stale: false }} live={live(tdarr())} loading={false} />);
    expect(screen.queryByRole("region", { name: "Blokkade" })).toBeNull();
    expect(screen.getAllByRole("status").some((element) => element.classList.contains("sr-only") && element.textContent === "")).toBe(true);
  });

  it("says how old the data is when the live read is stale", () => {
    render(<ProcessingWorkspace data={workspaceData()} error={null} freshness={{ lastSuccessfulAt: new Date(2026, 11, 14, 14, 1).getTime(), stale: true }} live={live(tdarr())} loading={false} tdarrStale />);
    const block = screen.getByRole("region", { name: "Blokkade" });
    expect(within(block).getByRole("heading", { level: 2, name: "Tdarr antwoordt niet" })).toBeVisible();
    expect(block).toHaveTextContent("Laatst bijgewerkt om 14:01. Wat van Tdarr komt, is onbekend.");
    // The last snapshot puts nothing on the spine.
    openMainTab("Nu");
    expect(within(screen.getByRole("region", { name: "Omzetting" })).queryByRole("progressbar")).toBeNull();
  });

  it("names an unreachable Tdarr as the heading, keeps Problemen unknown and turns the controls off", () => {
    render(<ProcessingWorkspace data={workspaceData()} error={null} live={live(tdarr({ reachable: false, error: "Connector time-out", automation: { ...tdarr().automation!, enabled: false } }))} loading={false} />);
    expect(within(screen.getByRole("region", { name: "Blokkade" })).getByRole("heading", { name: "Tdarr antwoordt niet" })).toBeVisible();
    expect(within(screen.getByRole("tablist", { name: "Verwerking" })).getByRole("tab", { name: /^Problemen/ })).toHaveAccessibleName("Problemen onbekend");
    openMainTab("Beheer");
    expect(screen.getByRole("button", { name: "Start omzettingen" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Pauzeer node" })).toBeNull();
  });

  it("opens Handmatig beheer in place, not beside the page, and closes it with Escape", () => {
    render(<ProcessingWorkspace data={workspaceData()} error={null} live={live(tdarr())} loading={false} />);
    openMainTab("Beheer");
    const admin = screen.getByRole("tabpanel", { name: /^Beheer/ });
    const manage = within(admin).getByRole("button", { name: "Beheren" });
    fireEvent.click(manage);
    expect(manage).toHaveAttribute("aria-expanded", "true");
    const panel = within(admin).getByRole("region", { name: "Automatisering en uitzonderingen" });
    expect(manage).toHaveAttribute("aria-controls", panel.id);
    expect(within(panel).getByText("Handmatige tussenkomst")).toBeInTheDocument();
    expect(screen.queryByRole("complementary")).toBeNull();
    fireEvent.keyDown(within(panel).getByRole("link", { name: "Automatisering instellen" }), { key: "Escape" });
    expect(within(admin).queryByRole("region", { name: "Automatisering en uitzonderingen" })).toBeNull();
    expect(manage).toHaveFocus();
  });
});

