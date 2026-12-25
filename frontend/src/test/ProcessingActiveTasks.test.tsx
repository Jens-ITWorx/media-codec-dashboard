import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ProcessingActiveTasks } from "../components/ProcessingActiveTasks";
import type { ProcessingActiveWorker } from "../lib/processingProjection";
import type { TdarrQueueItem } from "../lib/types";

const file = "/mnt/media/Series/Example/Example - S02E03 - WEBDL-1080p h264 AAC 2.0.mkv";
const worker: ProcessingActiveWorker = {
  id: "worker-1", type: "transcodegpu", nodeName: "Media node", file,
  progress: 45, fps: 90, eta: "Calc...", stage: "Execute", startedAt: null,
  sourceSizeBytes: 4_000_000_000, outputSizeBytes: 1_000_000_000,
};
const queue: TdarrQueueItem = {
  id: 1, mediaId: 1, batchId: "batch-1", externalRunId: "run-1", title: "Example",
  sourcePath: file, tdarrPath: file, tdarrLibraryId: "tv", tdarrLibraryName: "Series",
  sourceSizeBytes: 4_000_000_000, sourceCodec: "h264", status: "processing", tdarrStatus: "Execute",
  submittedAt: "2026-10-20T06:00:00Z", lastCheckedAt: "2026-10-20T06:01:00Z", error: null,
  artwork: { mediaId: 1, path: file, posterUrl: "https://example.test/poster.jpg" },
};
afterEach(cleanup);
const show = (workers = [worker], items = [queue], unknown = false, activeCount: number | null = 1) => render(<ProcessingActiveTasks workers={workers} queue={items} qualityItems={[]} unknown={unknown} activeCount={activeCount} />);

describe("active processing tasks", () => {
  it("uses exact queue identity and artwork while keeping the original file available", () => {
    const { container } = show();
    expect(screen.getByRole("heading", { name: "Example", level: 4 })).toBeInTheDocument();
    expect(screen.getByText(/S02E03 · H\.264/)).toBeInTheDocument();
    expect(screen.getByText("Definitieve encode")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("value", "45");
    expect(container.querySelector("img")).not.toBeNull();
    const details = container.querySelector("details")!;
    expect(details.open).toBe(false);
    fireEvent.click(screen.getByText("Bestandsdetails"));
    expect(details.open).toBe(true);
    expect(screen.getByText(file)).toBeVisible();
  });
  it("never shows the ledger's codec group 'other' as a codec", () => {
    show([worker], [{ ...queue, sourceCodec: "other" }]);
    expect(screen.getByText("S02E03 · 4 GB")).toBeInTheDocument();
    expect(screen.queryByText(/OTHER/i)).not.toBeInTheDocument();
  });
  it("never associates a same-title file on a different path or ambiguous queue ownership", () => {
    const { container } = show([worker], [{ ...queue, tdarrPath: "/mnt/other/Example.mkv" }]);
    expect(screen.queryByRole("heading", { name: "Example" })).not.toBeInTheDocument();
    expect(screen.getByText(/Nog niet eenduidig/)).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    cleanup();
    show([worker], [queue, { ...queue, id: 2 }]);
    expect(screen.getByText(/Nog niet eenduidig/)).toBeInTheDocument();
  });
  it("shows healthchecks and unavailable progress without implying a conversion or a result", () => {
    show([{ ...worker, type: "healthcheckgpu", progress: null, outputSizeBytes: null }]);
    expect(screen.getByText("Bestandscontrole · geen omzetting")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.getByText("Actief · percentage onbekend")).toBeInTheDocument();
    expect(screen.queryByText(/Calc/)).not.toBeInTheDocument();
    expect(screen.getByText(/nog geen eindresultaat/)).toBeInTheDocument();
  });
  it("distinguishes unknown status from an idle or partially reported node", () => {
    show([], [], true, null);
    expect(screen.getByText("Workerstatus onbekend")).toBeInTheDocument();
    cleanup(); show([], [], false, 1);
    expect(screen.getByText("Actieve workers zonder taakdetails")).toBeInTheDocument();
    cleanup(); show([], [], false, 0);
    expect(screen.getByText("Geen actieve workers")).toBeInTheDocument();
  });
});
