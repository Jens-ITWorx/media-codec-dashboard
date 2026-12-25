import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { LyingSpine, ProcessSteps } from "../components/LyingSpine";
import type { RunningSpine } from "../lib/overviewShelf";
import type { ProcessingActiveWorker } from "../lib/processingProjection";
import { getProcessSteps } from "../lib/processingPresentation";
import type { QualityControlItem, TdarrQueueItem } from "../lib/types";

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.motion;
});

const task = (overrides: Partial<RunningSpine> = {}): RunningSpine => ({
  title: "Two and a Half Men · S09E07", posterUrl: null, bytes: 31_200_000_000, progress: 42, share: 0.45, phase: "Definitieve encode", ...overrides,
});

const queueItem = (status: TdarrQueueItem["status"]): TdarrQueueItem => ({
  id: 7, batchId: "b7", mediaId: 7, externalRunId: "run-7", title: "Film", sourcePath: "/media/film.mkv", tdarrPath: "/mnt/media/film.mkv",
  tdarrLibraryId: "movies", tdarrLibraryName: "Films", status, tdarrStatus: status, submittedAt: "2026-12-14T01:00:00.000Z", lastCheckedAt: "2026-12-14T01:05:00.000Z", error: null,
});
const worker = (stage: string, type = "transcodegpu"): ProcessingActiveWorker => ({
  id: "w1", type, file: "/mnt/media/film.mkv", progress: 40, fps: 30, eta: "12m", stage, startedAt: null, sourceSizeBytes: null, outputSizeBytes: null, nodeName: "Server",
});
const run = (overrides: Partial<NonNullable<QualityControlItem["latestRun"]>> = {}) => ({
  externalRunId: "run-7", state: "processing", encoder: "av1_nvenc", cq: 23, preset: "p7", sourceSizeBytes: null, outputSizeBytes: null, savingPercent: null,
  startedAt: null, completedAt: null, updatedAt: null, error: null, comparisonCount: 0, comparisonFailures: 0, comparisonMetric: null, comparisonScore: null,
  evidenceScope: null, sampleCount: null, sampleDurationSeconds: null, streamValidationPassed: null, policyVersion: null, ...overrides,
}) as unknown as NonNullable<QualityControlItem["latestRun"]>;

describe("getProcessSteps", () => {
  it("names the six real steps in plain words", () => {
    const steps = getProcessSteps({ current: null, run: null, worker: null });
    expect(steps.map((s) => s.label)).toEqual(["Bron goedgekeurd", "Overgedragen aan Tdarr", "Omzetten naar AV1", "Kwaliteit meten", "Beeld en geluid controleren", "Origineel veilig vervangen"]);
    expect(steps.every((step) => step.state === "unknown")).toBe(true);
  });

  it("keeps the rules: a handoff runs until Tdarr confirms it, the encode runs on a worker, a probe is quality", () => {
    expect(getProcessSteps({ current: queueItem("submitted"), run: null, worker: null }).map((s) => s.state)).toEqual(["done", "active", "unknown", "unknown", "unknown", "unknown"]);
    expect(getProcessSteps({ current: queueItem("processing"), run: run(), worker: worker("Execute") }).map((s) => s.state)).toEqual(["done", "done", "active", "unknown", "unknown", "unknown"]);
    // A quality probe is not the encode: the encode has no signal while the probe runs.
    expect(getProcessSteps({ current: queueItem("processing"), run: run(), worker: worker("Adaptive AV1 Quality (VMAF)") }).map((s) => s.state)).toEqual(["done", "done", "unknown", "active", "unknown", "unknown"]);
    // A healthcheck is no conversion.
    expect(getProcessSteps({ current: null, run: null, worker: worker("Processing", "healthcheckgpu") })[2]!.state).toBe("unknown");
    // Only a completed run with a comparison and a passed stream check replaces the original.
    const finished = run({ state: "completed", comparisonCount: 1, streamValidationPassed: true });
    expect(getProcessSteps({ current: queueItem("processing"), run: finished, worker: null }).map((s) => s.state)).toEqual(["done", "done", "done", "done", "done", "done"]);
  });
});

describe("getProcessSteps with real-shaped Tdarr workers (audit of De plank)", () => {
  /** As /api/operations/tdarr reported it on 16 Dec 2026: one GPU worker in the final encode. */
  const live: ProcessingActiveWorker = {
    id: "kind-kite", type: "transcodegpu", nodeName: "Node Name",
    file: "/mnt/media/Films/Home Alone 2 Lost in New York (1992)/Home Alone 2 Lost in New York (1992) - Bluray-2160p h265 DTS-HD MA 5.1.mkv",
    progress: 32.99, fps: 58, eta: "1:11:32", stage: "Execute", startedAt: "2026-12-16T21:27:36.719Z", sourceSizeBytes: 35_484_706_967, outputSizeBytes: 7_744_628_906,
  };
  const active = (stage: string) => getProcessSteps({ current: queueItem("processing"), run: run(), worker: { ...live, stage } }).filter((step) => step.state === "active").map((step) => step.label);

  it("marks only the encode as running during the final encode", () => {
    expect(active("Execute")).toEqual(["Omzetten naar AV1"]);
  });

  it("marks exactly the step the stage names, and none for a stage it does not know", () => {
    const expected: Array<[string, string[]]> = [
      ["Execute", ["Omzetten naar AV1"]],
      ["AV1 encode", ["Omzetten naar AV1"]],
      ["Run ffmpeg command", ["Omzetten naar AV1"]],
      // Validation wording names the final check, also when it checks the quality report.
      ["Validate quality report", ["Beeld en geluid controleren"]],
      ["Verify streams", ["Beeld en geluid controleren"]],
      ["HDR quality check", ["Kwaliteit meten"]],
      ["Adaptive AV1 Quality (VMAF) - stream check", ["Kwaliteit meten"]],
      ["VMAF analyse and mux", ["Kwaliteit meten"]],
      ["XPSNR compare", ["Kwaliteit meten"]],
      ["quality", ["Kwaliteit meten"]],
      ["Replace original file", ["Origineel veilig vervangen"]],
      ["Scanning", ["Overgedragen aan Tdarr"]],
      ["Check file exists", ["Overgedragen aan Tdarr"]],
      ["Probe source streams", ["Overgedragen aan Tdarr"]],
      // Not a conversion step, or no phase at all: unknown stays unknown.
      ["Notify Sonarr", []],
      // Words that only happen to appear: a notify or a report is no conversion step, whatever it is about; a verify
      // is the final check, also when it checks VMAF.
      ["Notify Radarr quality", []],
      ["Report encode stats", []],
      ["Verify VMAF", ["Beeld en geluid controleren"]],
      ["", []],
      ["Custom plugin 7", []],
    ];
    for (const [stage, steps] of expected) expect(active(stage), stage || "(empty stage)").toEqual(steps);
  });
});

describe("ProcessSteps", () => {
  it("says 'geen signaal' for a step without a signal, also when a later step runs", () => {
    render(<ProcessSteps steps={getProcessSteps({ current: queueItem("processing"), run: run(), worker: worker("Adaptive AV1 Quality (VMAF)") })} />);
    const list = screen.getByRole("list", { name: "Stappen van de omzetting" });
    const step = (label: string) => within(list).getByText(label).closest("li")!;
    expect(step("Omzetten naar AV1")).toHaveTextContent("geen signaal");
    expect(step("Kwaliteit meten")).toHaveTextContent("nu bezig");
    expect(step("Kwaliteit meten")).toHaveAttribute("aria-current", "step");
    expect(step("Bron goedgekeurd")).toHaveTextContent("klaar");
    expect(step("Origineel veilig vervangen")).toHaveTextContent("geen signaal");
  });
});

describe("LyingSpine", () => {
  it("lies on its side: the done part is the estimated share high, striped, and the progress is a progress bar", () => {
    render(<LyingSpine idle={{ reason: "" }} task={task()} />);
    const region = screen.getByRole("region", { name: "Omzetting" });
    const bar = within(region).getByRole("progressbar");
    expect(bar).toHaveAttribute("aria-valuenow", "42");
    expect(bar).toHaveAttribute("aria-valuemin", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "100");
    expect(bar.style.getPropertyValue("--lying-progress")).toBe("42%");
    expect(bar.style.getPropertyValue("--lying-share")).toBe("45%");
    expect(region.querySelector(".pw-lying__done")).toHaveClass("pw-lying__done--estimated");
    // The untouched rest carries the real size.
    expect(region).toHaveTextContent("31,2 GB");
    expect(region).toHaveTextContent("geschat 14 GB");
    expect(region).toHaveTextContent("De gestreepte maat is een schatting tot de controle slaagt.");
    expect(region).not.toHaveTextContent("Nog geen schatting van de nieuwe maat");
  });

  it("carries its facts on the band itself: title, real size, progress and the estimate (audit of De plank)", () => {
    render(<LyingSpine idle={{ reason: "" }} task={task()} />);
    const band = screen.getByRole("progressbar");
    expect(band).toHaveTextContent("Two and a Half Men · S09E07");
    expect(band).toHaveTextContent("31,2 GB");
    expect(band).toHaveTextContent("42 % omgezet");
    expect(band.querySelector(".pw-lying__done")).toHaveTextContent("geschat 14 GB");
    cleanup();
    render(<LyingSpine idle={{ reason: "" }} task={task({ share: null, progress: null })} />);
    expect(screen.getByRole("progressbar")).toHaveTextContent("nog geen schatting");
    expect(screen.getByRole("progressbar")).not.toHaveTextContent("omgezet");
  });

  it("calls the percentage 'omgezet' only in the final encode, and names the phase it belongs to otherwise", () => {
    render(<LyingSpine idle={{ reason: "" }} task={task({ phase: "Proefencodes en kwaliteitsvergelijking", progress: 80 })} />);
    const band = screen.getByRole("progressbar");
    expect(band).not.toHaveTextContent("omgezet");
    expect(band).toHaveTextContent("Proefencodes en kwaliteitsvergelijking: 80 %");
    expect(band).toHaveAttribute("aria-valuetext", "Proefencodes en kwaliteitsvergelijking, 80\u00a0%");
  });

  it("shows no stripes and says there is no estimate yet without a share, at full height", () => {
    render(<LyingSpine idle={{ reason: "" }} task={task({ share: null, phase: "Bronanalyse" })} />);
    const region = screen.getByRole("region", { name: "Omzetting" });
    expect(region.querySelector(".pw-lying__done--estimated")).toBeNull();
    expect(within(region).getByRole("progressbar").style.getPropertyValue("--lying-share")).toBe("100%");
    expect(region).toHaveTextContent("Nog geen schatting van de nieuwe maat");
  });

  it("has a progress bar without a value when Tdarr reports no percentage", () => {
    render(<LyingSpine idle={{ reason: "" }} task={task({ progress: null, share: null })} />);
    const bar = screen.getByRole("progressbar");
    expect(bar).not.toHaveAttribute("aria-valuenow");
    expect(bar).toHaveAttribute("aria-valuetext", "Definitieve encode, nog geen percentage");
    expect(screen.getByRole("region", { name: "Omzetting" }).querySelector(".pw-lying__line")).toBeNull();
  });

  it("never names a remaining time", () => {
    render(<LyingSpine idle={{ reason: "" }} task={task()} />);
    expect(screen.getByRole("region", { name: "Omzetting" })).not.toHaveTextContent(/resterend|nog ongeveer|minuten|\bmin\b|ETA/i);
  });

  it("says an unknown size, never a made-up one", () => {
    render(<LyingSpine idle={{ reason: "" }} task={task({ bytes: null, share: null })} />);
    expect(screen.getByRole("region", { name: "Omzetting" })).toHaveTextContent("grootte onbekend");
  });

  it("lets the width glide only while motion is allowed", () => {
    const view = render(<LyingSpine idle={{ reason: "" }} task={task()} />);
    expect(screen.getByRole("region", { name: "Omzetting" })).toHaveClass("pw-lying--moving");
    view.unmount();
    document.documentElement.dataset.motion = "reduced";
    render(<LyingSpine idle={{ reason: "" }} task={task()} />);
    expect(screen.getByRole("region", { name: "Omzetting" })).not.toHaveClass("pw-lying--moving");
  });

  it("shows an empty band without a task, with no progress bar, and an open outline while it is unconfirmed", () => {
    const view = render(<LyingSpine idle={{ reason: "Wacht op het verwerkingstijdvenster" }} task={null} />);
    let region = screen.getByRole("region", { name: "Omzetting" });
    expect(within(region).queryByRole("progressbar")).toBeNull();
    expect(region).toHaveClass("pw-lying--idle");
    expect(region).not.toHaveClass("pw-lying--unknown");
    view.unmount();
    render(<LyingSpine idle={{ reason: "Tdarr-status onbekend", title: "Lopende taak nog niet bevestigd" }} task={null} />);
    region = screen.getByRole("region", { name: "Omzetting" });
    expect(region).toHaveClass("pw-lying--unknown");
  });
});
