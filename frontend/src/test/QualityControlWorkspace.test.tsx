import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SourceAutopilotSettings } from "../components/SourceAutopilotSettings";
import { ProcessingWorkspace } from "../components/ProcessingWorkspace";
import type { LiveOperations, QualityControlWorkspace } from "../lib/types";

const data: QualityControlWorkspace = {
  generatedAt: "2026-08-25T13:00:00.000Z",
  summary: {
    total: 10,
    needsAttention: 2,
    unlinkedEvidence: 0,
    assessedPercent: 100,
    verifiedPercent: 70,
    states: { "assessment-pending": 0, "source-review": 1, "ready-to-encode": 1, processing: 0, "av1-existing": 0, "qc-pending": 0, verified: 7, preserved: 0, "qc-failed": 1, exception: 0 },
  },
  review: [{
    mediaId: 42,
    reportItemId: "source-42",
    title: "Source",
    path: "/movies/source.mkv",
    codec: "hevc",
    resolution: "3840x2160",
    hdrType: "HDR10",
    sourceTier: "REMUX",
    sourceConfidence: "low",
    actionPriority: 62,
    recommendation: "Compare a better source",
    reasons: "Suspicious density",
    workflowState: "source-review",
    latestRun: null,
  }],
  ready: [],
  processing: [{
    mediaId: 43,
    reportItemId: null,
    title: "Verified output",
    path: "/movies/verified.mkv",
    codec: "av1",
    resolution: "3840x2160",
    hdrType: "HDR10",
    sourceTier: "REMUX",
    sourceConfidence: "high",
    actionPriority: 2,
    recommendation: null,
    reasons: null,
    workflowState: "verified",
    latestRun: { externalRunId: "tdarr-43", state: "completed", encoder: "av1_nvenc", cq: 23, preset: "p7", sourceSizeBytes: 40_000_000_000, outputSizeBytes: 12_000_000_000, savingPercent: 70, startedAt: null, completedAt: "2026-08-25T13:00:00.000Z", updatedAt: "2026-08-25T13:00:00.000Z", error: null, comparisonCount: 1, comparisonFailures: 0, comparisonMetric: "xpsnr", comparisonScore: 44.2, evidenceScope: "sampled-aggregate", sampleCount: 5, sampleDurationSeconds: 8, streamValidationPassed: true, policyVersion: "adaptive-av1-hdr10-fallback-v2" },
  }],
};

/** Opens one of the four tabs of Verwerking (Afwerking slice 1). */
const openMainTab = (name: "Nu" | "Problemen" | "Volgende" | "Beheer") =>
  fireEvent.click(within(screen.getByRole("tablist", { name: "Verwerking" })).getByRole("tab", { name: new RegExp(`^${name}`) }));
const problemsTab = () => within(screen.getByRole("tablist", { name: "Verwerking" })).getByRole("tab", { name: /^Problemen/ });

const live: LiveOperations = {
  generatedAt: "2026-08-26T01:00:00.000Z",
  audit: {
    available: true,
    status: "running",
    phase: "deep",
    phaseLabel: "Diepe bronanalyse",
    completed: 1_818,
    total: 4_034,
    percent: 45.1,
    currentFile: "Episode.mkv",
    startedAt: "2026-08-25T18:00:00.000Z",
    updatedAt: "2026-08-26T01:00:00.000Z",
    elapsedSeconds: 25_380,
    etaSeconds: 31_000,
    throughputPerHour: 257.4,
    freshnessSeconds: 6,
  },
  tdarr: null,
};

// The chosen tab of Verwerking lives in the address; every test starts on /processing without one.
afterEach(() => { cleanup(); window.history.replaceState({}, "", "/"); });

describe("quality-control workspaces", () => {
  it("shows node pause and resume controls on the processing screen", () => {
    const withNode: LiveOperations = { ...live, tdarr: {
      configured: true, reachable: true, queue: [], error: null,
      nodes: [{ id: "n", name: "Node", paused: false, workers: 1, activeWorkers: 0, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0, active: [] }],
    } };
    render(<ProcessingWorkspace data={data} error={null} live={withNode} loading={false} />);
    openMainTab("Beheer");
    expect(screen.getByRole("button", { name: "Pauzeer node" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Beheren" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region", { name: "Herstel van eerdere verwerkingspogingen" })).not.toBeInTheDocument();
    openMainTab("Problemen");
    expect(problemsTab()).toHaveAttribute("aria-selected", "true");
    const recovery = screen.getByRole("region", { name: "Herstel van eerdere verwerkingspogingen" });
    expect(recovery).toBeVisible();
    expect(recovery.closest("#processing-recovery")).not.toBeNull();
  });

  it("labels a Tdarr healthcheck as analysis instead of an AV1 conversion", () => {
    const withHealthcheck: LiveOperations = { ...live, tdarr: {
      configured: true, reachable: true, queue: [], error: null,
      nodes: [{ id: "n", name: "Node", paused: false, workers: 1, activeWorkers: 1, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 1,
        active: [{ id: "hc", type: "healthcheckgpu", file: "/mnt/media/Films/Source.mkv", progress: 50, fps: null, eta: null, stage: "Processing", startedAt: null, sourceSizeBytes: null, outputSizeBytes: null }] }],
    } };
    render(<ProcessingWorkspace data={data} error={null} live={withHealthcheck} loading={false} />);
    expect(within(screen.getByRole("region", { name: "Actieve Tdarr-workers" })).getByText("Bestandscontrole · geen omzetting")).toBeVisible();
    expect(screen.getByText("Tdarr-healthcheck · geen omzetting")).toBeInTheDocument();
  });

  it("labels an active conversion in Dutch", () => {
    const withConversion: LiveOperations = { ...live, tdarr: {
      configured: true, reachable: true, queue: [], error: null,
      nodes: [{ id: "n", name: "Node", paused: false, workers: 1, activeWorkers: 1, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0,
        active: [{ id: "encode", type: "transcodegpu", file: "/mnt/media/Films/Source.mkv", progress: 50, fps: 20, eta: "60", stage: "Transcode", startedAt: null, sourceSizeBytes: null, outputSizeBytes: null }] }],
    } };
    render(<ProcessingWorkspace data={data} error={null} live={withConversion} loading={false} />);
    expect(within(screen.getByRole("region", { name: "Actieve Tdarr-workers" })).getByText("Omzetting")).toBeVisible();
    expect(screen.queryByText("Transcode", { selector: ".processing-worker-kind" })).not.toBeInTheDocument();
  });

  it("shows settings, size efficiency and both QC layers for a Tdarr run", () => {
    render(<ProcessingWorkspace data={data} error={null} loading={false} />);
    expect(screen.getByText("av1_nvenc · CQ 23 · p7")).toBeInTheDocument();
    expect(screen.getByText(/70% bespaard/)).toBeInTheDocument();
    expect(screen.getByText("XPSNR 44,20 · 5×8s · 0 afgekeurd")).toBeInTheDocument();
    expect(screen.getByText("Gevalideerd")).toBeInTheDocument();
    expect(screen.getByText("Dynamische HDR → HDR10 · statische metadata en 10-bit uitvoer gevalideerd")).toBeInTheDocument();
  });

  it("keeps processing records task-focused and opens management only on request", () => {
    const activeQueue: LiveOperations = {
      ...live,
      tdarr: {
        configured: true,
        reachable: true,
        version: "2.86.01",
        error: null,
        nodes: [],
        queue: [{
          id: 88,
          batchId: "batch-88",
          mediaId: 88,
          externalRunId: "tdarr-88",
          title: "Current queue item",
          sourcePath: "/movies/current.mkv",
          tdarrPath: "/mnt/media/movies/current.mkv",
          tdarrLibraryId: "movies",
          tdarrLibraryName: "Movies",
          status: "queued",
          tdarrStatus: "Queued",
          submittedAt: "2026-09-13T00:00:00.000Z",
          lastCheckedAt: "2026-09-13T00:01:00.000Z",
          error: null,
        }],
        automation: { enabled: true, status: "idle", intervalMs: 60000, batchSize: 1, maxActive: 1, active: 0, pendingReady: 1,
          blockedItems: 0, lastRunAt: null, lastSubmitted: 0, lastBatchId: null, lastError: null, forecast: {
            averageEncodeSeconds: 3600, timingSampleCount: 5, timingLatestAt: "2026-09-13T00:00:00.000Z", timingWindowDays: 30,
            encodeSecondsP10: 3600, encodeSecondsP90: 3600, completed24h: 1, retained: 0, completed: 1, verifiedConversions: 1,
            sourceBytes: 0, outputBytes: 0, savedBytes: 0, savingPercent: null, estimatedDrainSeconds: null,
            estimatedDrainReason: "queue-cohort-unknown", timingCohorts: [{ sourceCodec: "hevc", qualityMetric: "vmaf", sampleCount: 5,
              latestAt: "2026-09-13T00:00:00.000Z", endToEndSecondsP10: 120, endToEndSecondsP90: 240, qualification: "comparable", qualificationReasons: [] }],
          } },
      },
    };

    render(<ProcessingWorkspace data={data} error={null} live={activeQueue} loading={false} />);

    expect(screen.getByText("Goedgekeurd voor omzetting")).toBeInTheDocument();
    expect(screen.getByText("Beschikbare plaatsen")).toBeInTheDocument();
    expect(screen.getByText("Laatste 24 uur afgerond")).toBeInTheDocument();
    expect(screen.getByText("Resterende looptijd wachtrij")).toBeInTheDocument();
    expect(screen.getByText("Nog niet betrouwbaar te ramen")).toBeInTheDocument();
    expect(screen.getByText(/Dit zijn volledige runlooptijden van start tot afronding/)).toBeInTheDocument();
    expect(screen.getByText(/hevc · vmaf · 5 runs; beschrijvende groep op broncodec en meetmethode, encoder\/hardware\/preset zijn niet gelijkgesteld: voldoende metingen voor beschrijvende P10–P90/)).toBeInTheDocument();
    expect(screen.queryByText("Naar AV1")).not.toBeInTheDocument();
    expect(screen.queryByText("Verwachte leegloop")).not.toBeInTheDocument();

    expect(screen.getByRole("tab", { name: /Wachtrij/ })).toHaveAttribute("aria-selected", "true");
    expect(within(screen.getByRole("tabpanel", { name: /Wachtrij/ })).getByText("Current queue item")).toBeInTheDocument();
    openMainTab("Beheer");
    const manage = screen.getByRole("button", { name: "Beheren" });
    expect(manage).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(manage);
    expect(manage).toHaveAttribute("aria-expanded", "true");
    // De plank: Handmatig beheer opens in place under its button, not in a column beside the page or a modal drawer.
    const management = screen.getByRole("region", { name: "Automatisering en uitzonderingen" });
    expect(management).toBeVisible();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe("");
    fireEvent.keyDown(within(management).getByRole("link", { name: "Automatisering instellen" }), { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Automatisering en uitzonderingen" })).not.toBeInTheDocument();
    expect(manage).toHaveFocus();
    expect(document.body.style.overflow).toBe("");
  });

  it("keeps a confirmed queue task truthful and opens its progressive detail with the keyboard", () => {
    const queued: LiveOperations = {
      ...live,
      tdarr: {
        configured: true,
        reachable: true,
        checkedAt: "2026-09-13T01:10:00.000Z",
        error: null,
        nodes: [],
        queue: [{
          id: 43,
          batchId: "batch-43",
          mediaId: 43,
          externalRunId: "tdarr-43",
          title: "Misleading ready title",
          sourcePath: "/movies/verified.mkv",
          tdarrPath: "/mnt/media/movies/verified.mkv",
          tdarrLibraryId: "movies",
          tdarrLibraryName: "Films",
          sourceCodec: "h264",
          sourceSizeBytes: 8_285_256_172,
          status: "queued",
          tdarrStatus: "Queued",
          submittedAt: "2026-09-13T00:00:00.000Z",
          lastCheckedAt: "2026-09-13T01:10:00.000Z",
          error: null,
        }],
      },
    };

    render(<ProcessingWorkspace data={data} error={null} live={queued} loading={false} />);
    fireEvent.click(screen.getByRole("tab", { name: /Wachtrij/ }));
    const panel = screen.getByRole("tabpanel", { name: /Wachtrij/ });
    fireEvent.change(within(panel).getByRole("searchbox", { name: "Zoek verwerkingstaak" }), { target: { value: "Misleading ready title" } });
    const row = within(panel).getByRole("button", { name: /In wachtrij: Misleading ready title\. Details openen/ });

    // The task is one table row: the button names it, the status sits in its own cell.
    const line = row.closest("tr")!;
    expect(line).toHaveTextContent("In wachtrij");
    expect(line).not.toHaveTextContent("Klaar");
    expect(line).not.toHaveTextContent("/mnt/media/movies/verified.mkv");
    expect(line).not.toHaveTextContent("Verified output");
    row.focus();
    fireEvent.keyDown(row, { key: "Enter" });

    const drawer = screen.getByRole("region", { name: "Misleading ready title" });
    expect(drawer).toHaveTextContent("H.264/AVC-prioriteit");
    expect(drawer).toHaveTextContent("Tdarr heeft geen betrouwbare positie gemeld");
    expect(drawer).toHaveTextContent("/movies/verified.mkv");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Misleading ready title" })).not.toBeInTheDocument();
    expect(row).toHaveFocus();
  });

  it("closes a task's details when its tab is left, and Beheren's when Beheer is left", () => {
    const queued: LiveOperations = { ...live, tdarr: { configured: true, reachable: true, checkedAt: "2026-09-13T01:10:00.000Z", error: null, nodes: [], queue: [{
      id: 43, batchId: "batch-43", mediaId: 43, externalRunId: "tdarr-43", title: "Wachtende titel", sourcePath: "/movies/wacht.mkv",
      tdarrPath: "/mnt/media/movies/wacht.mkv", tdarrLibraryId: "movies", tdarrLibraryName: "Films", sourceCodec: "h264",
      sourceSizeBytes: 8_285_256_172, status: "queued", tdarrStatus: "Queued", submittedAt: "2026-09-13T00:00:00.000Z",
      lastCheckedAt: "2026-09-13T01:10:00.000Z", error: null,
    }] } } as LiveOperations;
    render(<ProcessingWorkspace data={data} error={null} live={queued} loading={false} />);
    fireEvent.click(screen.getByRole("tab", { name: /Wachtrij/ }));
    const panel = screen.getByRole("tabpanel", { name: /Wachtrij/ });
    fireEvent.click(within(panel).getByRole("button", { name: /Wachtende titel\. Details openen/ }));
    expect(screen.getByRole("region", { name: "Wachtende titel" })).toBeInTheDocument();

    // Another sub-tab of Nu, then another main tab: the details of the hidden row do not stay behind.
    fireEvent.click(screen.getByRole("tab", { name: /^Recent/ }));
    expect(screen.queryByRole("region", { name: "Wachtende titel" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /Wachtrij/ }));
    fireEvent.click(within(panel).getByRole("button", { name: /Wachtende titel\. Details openen/ }));
    openMainTab("Problemen");
    expect(screen.queryByRole("region", { name: "Wachtende titel" })).not.toBeInTheDocument();

    openMainTab("Beheer");
    fireEvent.click(screen.getByRole("button", { name: "Beheren" }));
    expect(screen.getByRole("region", { name: "Automatisering en uitzonderingen" })).toBeInTheDocument();
    openMainTab("Nu");
    expect(screen.queryByRole("region", { name: "Automatisering en uitzonderingen" })).not.toBeInTheDocument();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });

  it("shows exact worker telemetry for an active queue row and avoids a second queue row", () => {
    const active: LiveOperations = {
      ...live,
      tdarr: {
        configured: true,
        reachable: true,
        error: null,
        queue: [{
          id: 43, batchId: "batch-43", mediaId: 43, externalRunId: "tdarr-43", title: "Verified output",
          sourcePath: "/movies/verified.mkv", tdarrPath: "/mnt/media/movies/verified.mkv",
          tdarrLibraryId: "movies", tdarrLibraryName: "Films", status: "processing", tdarrStatus: "Processing",
          submittedAt: "2026-09-13T00:00:00.000Z", lastCheckedAt: "2026-09-13T00:01:00.000Z", error: null,
        }],
        nodes: [{
          id: "node-1", name: "RTX 4080 Super", paused: false, workers: 1, activeWorkers: 1,
          gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0,
          active: [{
            id: "worker-1", type: "transcodegpu", file: "/mnt/media/movies/verified.mkv", progress: 58.4,
            fps: 47, eta: "12m", stage: "AV1 encode", startedAt: "2026-09-13T00:00:00.000Z",
            sourceSizeBytes: 8_285_256_172, outputSizeBytes: 6_128_173_828,
          }],
        }],
      },
    };

    render(<ProcessingWorkspace data={data} error={null} live={active} loading={false} />);
    fireEvent.click(screen.getByRole("tab", { name: /Wachtrij/ }));
    const panel = screen.getByRole("tabpanel", { name: /Wachtrij/ });
    const rows = within(panel).getAllByRole("button", { name: /Bezig: Verified output\. Details openen/ });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("58,4% · 47 fps · RTX 4080 Super");
    expect(within(rows[0]).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "58.4");
  });

  it("shows truthful live activity when Tdarr progress and ETA are unreliable", () => {
    const withLiveEncode: LiveOperations = {
      ...live,
      tdarr: {
        configured: true, reachable: true, version: "2.68.01", libraries: [], queue: [], error: null,
        nodes: [{
          id: "node-1", name: "RTX 4080 Super", paused: false, workers: 1, activeWorkers: 1,
          gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0,
          active: [{
            id: "worker-1", type: "transcodegpu", file: "/mnt/media/Films/The Godfather.mkv",
            progress: null, fps: 53, eta: null, stage: "Execute", startedAt: "2026-08-28T04:28:08.172Z",
            sourceSizeBytes: 8_285_256_172, outputSizeBytes: 6_128_173_828,
          }],
        }],
      },
    };

    render(<ProcessingWorkspace data={data} error={null} live={withLiveEncode} loading={false} />);

    expect(screen.getByText("Encode actief · 53 fps · output nu 74% van bron")).toBeInTheDocument();
    expect(screen.getByText("RTX 4080 Super · ETA nog niet betrouwbaar")).toBeInTheDocument();
    expect(screen.getByLabelText("Encode actief; Tdarr levert geen betrouwbaar tijdspercentage"))
      .toHaveClass("worker-card__progress--indeterminate");
  });

  it("shows an untimed VMAF stage as active analysis instead of frozen zero percent", () => {
    const withLiveAnalysis: LiveOperations = {
      ...live,
      tdarr: {
        configured: true, reachable: true, version: "2.86.01", libraries: [], queue: [], error: null,
        nodes: [{
          id: "node-1", name: "RTX 4080 Super", paused: false, workers: 1, activeWorkers: 1,
          gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0,
          active: [{
            id: "worker-1", type: "transcodegpu", file: "/mnt/media/Series/Episode.mkv",
            progress: 0, fps: 0, eta: "Calc...", stage: "Adaptive AV1 Quality (VMAF / HDR XPSNR)",
            startedAt: "2026-08-28T08:00:00.000Z", sourceSizeBytes: 500_000_000, outputSizeBytes: 0,
          }],
        }],
      },
    };

    render(<ProcessingWorkspace data={data} error={null} live={withLiveAnalysis} loading={false} />);

    expect(screen.getByText("Kwaliteitsanalyse actief · nog geen tijdspercentage")).toBeInTheDocument();
    expect(screen.getByText("RTX 4080 Super · ETA wordt tijdens analyse niet berekend")).toBeInTheDocument();
    expect(screen.getByLabelText("Kwaliteitsanalyse actief; deze stap levert geen tijdspercentage"))
      .toHaveClass("worker-card__progress--indeterminate");
  });

  it("labels only observed processing stages as completed or active", () => {
    const withObservedAnalysis: LiveOperations = {
      ...live,
      tdarr: {
        configured: true, reachable: true, version: "2.86.01", libraries: [], error: null,
        queue: [{
          id: 43, batchId: "batch-43", mediaId: 43, externalRunId: "tdarr-43", title: "Verified output",
          sourcePath: "/movies/verified.mkv", tdarrPath: "/mnt/media/movies/verified.mkv",
          tdarrLibraryId: "movies", tdarrLibraryName: "Movies", status: "processing",
          tdarrStatus: "Processing", submittedAt: "2026-08-28T08:00:00.000Z", lastCheckedAt: "2026-08-28T08:01:00.000Z", error: null,
        }],
        nodes: [{
          id: "node-1", name: "RTX 4080 Super", paused: false, workers: 1, activeWorkers: 1,
          gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0,
          active: [{
            id: "worker-1", type: "transcodegpu", file: "/mnt/media/movies/verified.mkv",
            progress: 0, fps: 0, eta: "Calc...", stage: "Adaptive AV1 Quality (VMAF)",
            startedAt: "2026-08-28T08:00:00.000Z", sourceSizeBytes: null, outputSizeBytes: null,
          }],
        }],
      },
    };
    const activeData: QualityControlWorkspace = {
      ...data,
      processing: [{
        ...data.processing[0]!,
        latestRun: { ...data.processing[0]!.latestRun!, state: "processing", comparisonCount: 0, streamValidationPassed: null },
      }],
    };

    render(<ProcessingWorkspace data={activeData} error={null} live={withObservedAnalysis} loading={false} />);

    // De plank: the six steps lie under the spine, in plain words (getProcessSteps keeps the rules).
    const timeline = within(screen.getByRole("list", { name: "Stappen van de omzetting" }));
    expect(timeline.getByText("Omzetten naar AV1").closest("li")).toHaveClass("pw-steps__step--unknown");
    expect(timeline.getByText("Kwaliteit meten").closest("li")).toHaveClass("pw-steps__step--active");
    expect(timeline.getByText("Beeld en geluid controleren").closest("li")).toHaveTextContent("geen signaal");
    expect(timeline.getByText("Origineel veilig vervangen").closest("li")).toHaveTextContent("geen signaal");
  });

  it("presents automatic handoff as the default and manual submission as an exception", () => {
    const automated: LiveOperations = {
      ...live,
      tdarr: {
        configured: true,
        reachable: true,
        version: "2.68.01",
        nodes: [],
        libraries: [],
        qualityReporting: { ready: true, requiredFlows: 2, configuredFlows: 2, missingLibraries: [], error: null },
        queue: [],
        error: null,
        automation: {
          enabled: true,
          status: "idle",
          intervalMs: 60_000,
          batchSize: 10,
          maxActive: 10,
          active: 4,
          pendingReady: 26,
          blockedItems: 0,
          lastRunAt: "2026-08-26T10:00:00.000Z",
          lastSubmitted: 6,
          lastBatchId: "auto-batch",
          lastError: null,
          settings: {
            enabled: true,
            batchSize: 10,
            maxActive: 10,
            perCollectionLimit: 2,
            maintenanceStart: null,
            maintenanceEnd: null,
            updatedAt: null,
          },
        },
      },
    };

    render(<ProcessingWorkspace data={data} error={null} live={automated} loading={false} />);

    expect(screen.getByRole("heading", { name: "Goedgekeurde bronnen lopen vanzelf door" })).toBeInTheDocument();
    expect(screen.getByText("6 vrij van 10")).toBeInTheDocument();
    expect(screen.getByText("Laatste 24 uur afgerond")).toBeInTheDocument();
    const activeWork = document.querySelector(".processing-stage");
    expect(activeWork).not.toBeNull();
    expect(within(screen.getByRole("tabpanel", { name: /Recent/, hidden: true })).getByRole("table", { name: "Recente resultaten", hidden: true })).toBeInTheDocument();
    openMainTab("Beheer");
    fireEvent.click(screen.getByRole("button", { name: "Beheren" }));
    expect(screen.getByText("Handmatige tussenkomst")).toBeInTheDocument();
    expect(document.querySelector(".processing-stage")).toBeNull();
    expect(document.querySelector(".automation-settings")).toBeNull();
    expect(screen.getByRole("link", {name:"Automatisering instellen"})).toHaveAttribute("href","/settings#automation");

  });

  it("keeps Tdarr failure diagnostics visible outside the manual submission disclosure", () => {
    const problem: NonNullable<NonNullable<LiveOperations["tdarr"]>["problems"]>[number] = {
      jobId: "job-error", file: "/mnt/media/Films/Example.mkv", title: "Example.mkv", libraryId: "movies",
      nodeName: "RTX 4080 Super", status: "error", startedAt: "2026-08-27T18:00:00.000Z",
      completedAt: "2026-08-27T18:02:00.000Z", durationSeconds: 120, reasonCode: "webhook-timeout",
      summary: "De encodeflow kon het kwaliteitsresultaat niet tijdig aan Media Fidelity melden.",
      technicalDetail: "Media Fidelity webhook timed out", action: "Controleer de dashboardverbinding en bied het bestand daarna opnieuw aan.",
      reportAvailable: true,
    };
    const withProblem: LiveOperations = {
      ...live,
      tdarr: {
        configured: true, reachable: true, version: "2.68.01", nodes: [], libraries: [], queue: [], error: null,
        problemDiagnostics: { configured: true, available: true, error: null },
        problems: Array.from({ length: 24 }, (_, index) => ({
          ...problem,
          jobId: `job-error-${index + 1}`,
          title: `Example ${index + 1}.mkv`,
        })),
      },
    };

    render(<ProcessingWorkspace data={data} error={null} live={withProblem} loading={false} />);

    // Nothing runs and a group needs action: Problemen opens on the first load, without a click.
    expect(problemsTab()).toHaveAttribute("aria-selected", "true");
    expect(problemsTab()).toHaveTextContent("Problemen 1");
    const heading = screen.getByText("Problemen en eerdere diagnoses");
    expect(heading.closest(".processing-submission")).toBeNull();
    expect(screen.getByText("24 getroffen bestanden · group:problem:tdarr:webhook-timeout:0")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Bestanden en exacte taakdetails (24)"));
    expect(screen.getByText("Example 1.mkv")).toBeInTheDocument();
    expect(screen.getByText("Example 4.mkv")).toBeInTheDocument();
    expect(screen.getAllByText(/kwaliteitsresultaat niet tijdig/i).length).toBeGreaterThanOrEqual(24);
    fireEvent.change(screen.getByRole("searchbox", { name: "Zoek probleem" }), { target: { value: "Example 24" } });
    expect(screen.getByText("Example 1.mkv")).toBeInTheDocument();
    expect(screen.getByText("Example 24.mkv")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Probleemfilters wissen" }));
    expect(screen.getByText("24 getroffen bestanden · group:problem:tdarr:webhook-timeout:0")).toBeInTheDocument();
  });

  it("waits for Tdarr before choosing the initial processing tab", () => {
    const activityOnly: LiveOperations = { ...live, tdarr: null };
    const queued: LiveOperations = {
      ...live,
      tdarr: {
        configured: true,
        reachable: true,
        error: null,
        nodes: [],
        queue: [{
          id: 77,
          batchId: "batch-77",
          mediaId: 77,
          externalRunId: "tdarr-77",
          title: "Queued after live load",
          sourcePath: "/movies/queued.mkv",
          tdarrPath: "/mnt/media/movies/queued.mkv",
          tdarrLibraryId: "movies",
          tdarrLibraryName: "Movies",
          status: "queued",
          tdarrStatus: "Queued",
          submittedAt: "2026-09-21T12:00:00.000Z",
          lastCheckedAt: "2026-09-21T12:01:00.000Z",
          error: null,
        }],
      },
    };
    const view = render(<ProcessingWorkspace data={data} error={null} live={activityOnly} loading={false} />);

    expect(screen.getByRole("tab", { name: /Actief/ })).toHaveAttribute("aria-selected", "true");

    view.rerender(<ProcessingWorkspace data={data} error={null} live={queued} loading={false} />);

    expect(screen.getByRole("tab", { name: /Wachtrij/ })).toHaveAttribute("aria-selected", "true");
  });

  it("opens tracked processing before historical issues while keeping blockers on Problemen", () => {
    const withActiveAndIssue: LiveOperations = { ...live, tdarr: {
      configured: true, reachable: true, error: null, nodes: [],
      queue: [{ id: 88, batchId: "batch-88", mediaId: 88, externalRunId: "tdarr-88", title: "Current conversion",
        sourcePath: "/movies/current.mkv", tdarrPath: "/mnt/media/movies/current.mkv", tdarrLibraryId: "movies", tdarrLibraryName: "Movies",
        status: "processing", tdarrStatus: "Transcoding", submittedAt: "2026-09-13T00:00:00.000Z", lastCheckedAt: "2026-09-13T00:01:00.000Z", error: null }],
      problems: [{ jobId: "old-problem", file: "/movies/old.mkv", title: "Historical failure", libraryId: null, nodeName: null,
        status: "error", startedAt: "2026-09-12T00:00:00.000Z", completedAt: "2026-09-12T00:01:00.000Z", durationSeconds: 60,
        reasonCode: "encoder", summary: "Encoder failed", technicalDetail: null, action: "Inspect the failure", reportAvailable: false }],
    } };
    render(<ProcessingWorkspace data={data} error={null} live={withActiveAndIssue} loading={false} />);
    expect(screen.getByRole("tab", { name: /Actief/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: /Actief/ })).toHaveTextContent("Current conversion");
    fireEvent.click(screen.getByRole("button", { name: "Fouten en herstel" }));
    expect(problemsTab()).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Historical failure")).toBeInTheDocument();
  });

  it("shows grouped failure causes with each exact file and node", () => {
    const failure = (jobId: string, file: string, reasonCode: "encoder" | "quality-gate") => ({
      jobId, file, title: file.split("/").at(-1)!, libraryId: "movies", nodeName: "GPU-A", status: "error" as const,
      startedAt: "2026-09-12T00:00:00.000Z", completedAt: null, durationSeconds: null, reasonCode,
      summary: reasonCode === "encoder" ? "De encoder of mediaverwerking is technisch mislukt." : "Kwaliteitsbeveiliging stopte de flow.",
      technicalDetail: `Details ${jobId}`, action: reasonCode === "encoder" ? "Controleer de GPU-worker." : "Controleer kwaliteitsbewijs.", reportAvailable: false,
    });
    const withFailures: LiveOperations = { ...live, tdarr: {
      configured: true, reachable: true, queue: [], error: null, nodes: [],
      problems: [failure("job-a", "/tdarr/a.mkv", "encoder"), failure("job-b", "/tdarr/b.mkv", "encoder"), failure("job-c", "/tdarr/c.mkv", "quality-gate")],
    } };
    render(<ProcessingWorkspace data={data} error={null} live={withFailures} loading={false} />);
    openMainTab("Problemen");
    expect(screen.getByText("2 getroffen bestanden · group:problem:tdarr:encoder:0")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Bestanden en exacte taakdetails (2)"));
    const group = screen.getByText("2 getroffen bestanden · group:problem:tdarr:encoder:0").closest("article")!;
    expect(within(group).getByText("/tdarr/a.mkv")).toBeInTheDocument();
    expect(within(group).getByText("/tdarr/b.mkv")).toBeInTheDocument();
    expect(within(group).getAllByText("Node: GPU-A")).toHaveLength(2);
    expect(screen.getByText("Kwaliteitsbeveiliging")).toBeInTheDocument();
  });

  it("sorts critical issues before earlier informational entries before pagination", () => {
    const withIssues: LiveOperations = { ...live, tdarr: {
      configured: true, reachable: true, queue: [], error: null, nodes: [],
      alerts: [
        ...Array.from({ length: 11 }, (_, index) => ({ id: `info-${index}`, severity: "info" as const, title: `Diagnose ${index}`, message: "Info", action: "Bekijk" })),
        { id: "critical-storage", severity: "critical" as const, title: "Opslag geblokkeerd", message: "Ruimte op", action: "Controleer opslag" },
      ],
    } };
    render(<ProcessingWorkspace data={data} error={null} live={withIssues} loading={false} />);
    openMainTab("Problemen");
    fireEvent.change(screen.getByRole("combobox", { name: "Opvolging" }), { target: { value: "all" } });
    expect(screen.getByText("Opslag geblokkeerd")).toBeInTheDocument();
    expect(screen.getByText("1–10 van 12 problemen")).toBeInTheDocument();
  });

  it("does not treat a healthcheck worker as an active conversion when blockers need attention", () => {
    const healthcheckWithIssue: LiveOperations = { ...live, tdarr: {
      configured: true, reachable: true, queue: [], error: null,
      nodes: [{ id: "n", name: "Node", paused: false, workers: 1, activeWorkers: 1, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 1,
        active: [{ id: "hc", type: "healthcheckgpu", file: "/mnt/media/Films/Source.mkv", progress: 50, fps: null, eta: null, stage: "Processing", startedAt: null, sourceSizeBytes: null, outputSizeBytes: null }] }],
      alerts: [{ id: "storage", severity: "critical", title: "Opslag geblokkeerd", message: "Schijfruimte laag", action: "Controleer opslag" }],
    } };
    render(<ProcessingWorkspace data={data} error={null} live={healthcheckWithIssue} loading={false} />);
    // The healthcheck is not an active conversion: the critical alert is on screen on the first load, without a click.
    expect(problemsTab()).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Opslag geblokkeerd")).toBeVisible();
    expect(problemsTab()).toHaveTextContent("Problemen 1");
    expect(problemsTab().querySelector(".detail-tab__badge--warning")).not.toBeNull();
  });

  it("uses Problemen immediately when the live Tdarr request failed", () => {
    const activityOnly: LiveOperations = { ...live, tdarr: null };
    render(<ProcessingWorkspace data={data} error={null} live={activityOnly} liveError="De Tdarr-status is niet beschikbaar" loading={false} />);

    expect(problemsTab()).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Status niet beschikbaar")).toBeVisible();
    expect(problemsTab()).toHaveAccessibleName("Problemen onbekend");
  });

  it("keeps an unreadable or old Tdarr status on every tab, and a good one on Nu", () => {
    const good: LiveOperations = { ...live, tdarr: { configured: true, reachable: true, queue: [], error: null, nodes: [], version: "3.10.00" } };
    const view = (props: Partial<Parameters<typeof ProcessingWorkspace>[0]>) => <ProcessingWorkspace data={data} error={null} live={good} loading={false} {...props} />;
    const { rerender } = render(view({}));
    openMainTab("Nu");
    expect(screen.getByText("Live · Tdarr 3.10.00")).toBeVisible();
    for (const tab of ["Problemen", "Volgende", "Beheer"] as const) {
      rerender(view({}));
      openMainTab(tab);
      expect(screen.queryByText("Live · Tdarr 3.10.00"), tab).not.toBeInTheDocument();
      rerender(view({ live: { ...live, tdarr: null }, liveError: "De Tdarr-status is niet beschikbaar" }));
      expect(screen.getByText("Status niet beschikbaar"), tab).toBeVisible();
      rerender(view({ live: { ...live, tdarr: { ...good.tdarr!, reachable: false } } }));
      expect(screen.getByText("Tdarr offline"), tab).toBeVisible();
      rerender(view({ tdarrStale: true }));
      expect(screen.getByText("Tdarr-status verouderd"), tab).toBeVisible();
    }
  });

  it("keeps hook order stable from loading to data and opens unknown processing on Problemen", () => {
    const unavailable: LiveOperations = {
      ...live,
      tdarr: {
        configured: true,
        reachable: false,
        queue: [],
        error: "Connector time-out",
      },
    };
    const view = render(<ProcessingWorkspace data={null} error={null} live={unavailable} loading />);

    expect(screen.getByText("Verwerkingsgeschiedenis laden…")).toBeInTheDocument();

    view.rerender(<ProcessingWorkspace data={data} error={null} live={unavailable} loading={false} />);

    expect(problemsTab()).toHaveAttribute("aria-selected", "true");
    expect(problemsTab()).toHaveAccessibleName("Problemen onbekend");
    expect(screen.queryByRole("tab", { name: /Actief/, hidden: true })).toBeNull();
    openMainTab("Nu");
    expect(screen.getByRole("tab", { name: /Actief/ })).toHaveTextContent("Actief —");
  });

  it("keeps processing activity unknown when Tdarr is unreachable", () => {
    const unavailable: LiveOperations = {
      ...live,
      tdarr: {
        configured: true,
        reachable: false,
        queue: [],
        error: "Connector time-out",
      },
    };

    render(<ProcessingWorkspace data={data} error={null} live={unavailable} loading={false} />);

    expect(problemsTab()).toHaveAttribute("aria-selected", "true");
    openMainTab("Nu");
    fireEvent.click(screen.getByRole("tab", { name: /Wachtrij/ }));
    expect(screen.getByText("Platformtaken onbekend")).toBeInTheDocument();
    expect(screen.getByText(/wachtrij wordt bewust niet als leeg gepresenteerd/i)).toBeInTheDocument();
    openMainTab("Problemen");
    expect(screen.getByText("— op te volgen")).toBeInTheDocument();
    expect(screen.queryByText("Geen platformtaken actief")).not.toBeInTheDocument();
  });

  it("explains a deliberate no-encode result as preservation instead of failure", () => {
    const preserved: QualityControlWorkspace = {
      ...data,
      summary: { ...data.summary, states: { ...data.summary.states, verified: 6, preserved: 1 } },
      processing: [{
        ...data.processing[0]!,
        title: "Familie",
        codec: "h265",
        resolution: "1920x1080",
        hdrType: "SDR",
        workflowState: "preserved",
        latestRun: {
          ...data.processing[0]!.latestRun!,
          state: "failed",
          outputSizeBytes: null,
          savingPercent: null,
          error: "Bewust behouden: de adaptieve kwaliteits- en besparingsanalyse vond geen verantwoorde AV1-omzetting; het origineel is niet vervangen.",
          preservationReason: "quality-size-tradeoff",
          preservationDetail: "CQ 33 haalde VMAF 97.67 maar voorspelde 216% van de bronvideo.",
          preservationEvidence: {
            provenance: "tdarr-job-report", quality: "exact", metric: "vmaf", threshold: 97,
            maximumSourcePercent: 85, observations: [{ cq: 33, score: 97.67, predictedSourcePercent: 216 }],
          },
        },
      }],
    };

    render(<ProcessingWorkspace data={preserved} error={null} loading={false} />);
    // The outcome is also a tag in the row; the full result of the chosen row carries the explanation.
    const result = within(screen.getByRole("region", { name: "Volledig resultaat", hidden: true }));
    expect(result.getByText("Behouden")).toBeInTheDocument();
    expect(screen.getByText("Optimaal behouden")).toBeInTheDocument();
    expect(screen.getByText("Geen actie nodig")).toBeInTheDocument();
    expect(screen.getByText("Exact Tdarr-bewijs")).toBeInTheDocument();
    expect(screen.getByText("1 proefpunt")).toBeInTheDocument();
    expect(screen.queryByText("Encoder crashed")).not.toBeInTheDocument();
  });

  it("presents historical dynamic HDR protection as a manual HDR10 reassessment", () => {
    const reassessment: QualityControlWorkspace = {
      ...data,
      processing: [{
        ...data.processing[0]!,
        title: "Scream 4",
        workflowState: "qc-failed",
        policyReevaluation: "dynamic-hdr-to-hdr10",
        preservationDisposition: null,
        latestRun: {
          ...data.processing[0]!.latestRun!,
          state: "failed",
          preservationReason: "dynamic-hdr-protected",
          preservationDetail: "Protected by the previous dynamic-HDR policy",
          error: "Bewust behouden: dynamische HDR is beschermd.",
        },
      }],
    };

    render(<ProcessingWorkspace data={reassessment} error={null} loading={false} />);
    fireEvent.click(screen.getByRole("tab", { name: /Recent/ }));
    expect(screen.getByText("HDR10-herbeoordeling beschikbaar")).toBeInTheDocument();
    expect(screen.getByText(/Alleen handmatig/)).toBeInTheDocument();
    expect(screen.getByText(/PQ\/BT\.2020/)).toBeInTheDocument();
  });

  it("keeps real Sonarr/Radarr source automation visibly opt-in", () => {
    const withAutopilot: LiveOperations = {
      ...live,
      tdarr: {
        configured: true, reachable: true, version: "2.86.01", nodes: [], libraries: [], queue: [], error: null,
        sourceAutopilot: {
          enabled: false, status: "disabled", intervalMs: 1_800_000, candidateCount: 120, eligibleCount: 18,
          dailyUsed: 0, lastRunAt: null, lastSearched: 0, lastError: null,
          settings: { enabled: false, minimumPriority: 60, maxSearchesPerRun: 2, maxSearchesPerDay: 5, cooldownDays: 14, updatedAt: null },
          preview: [{ reportItemId: "source-42", mediaId: 42, title: "Source", collectionTitle: "Source", source: "radarr", sourceTier: "WEBRip", priority: 88, reason: "Zwakke bron" }],
        },
      },
    };

    render(<SourceAutopilotSettings autopilot={withAutopilot.tdarr!.sourceAutopilot!} />);
    expect(screen.getByText("Betere bronnen automatisch zoeken")).toBeInTheDocument();
    expect(screen.getByText("Standaard uit · start begrensde Sonarr/Radarr-zoekopdrachten voor verplichte bronvervangingen")).toBeInTheDocument();
    expect(screen.getByText("Uitgeschakeld")).toBeInTheDocument();
  });
});
