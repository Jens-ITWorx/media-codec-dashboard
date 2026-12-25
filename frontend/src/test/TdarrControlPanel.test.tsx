import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TdarrControlPanel } from "../components/TdarrControlPanel";
import { TdarrNodeControls } from "../components/TdarrNodeControls";
import type { QualityControlItem } from "../lib/types";

const ready: QualityControlItem[] = [{
  mediaId: 42,
  reportItemId: "audit-42",
  title: "Approved source",
  path: "/Films/Approved source/movie.mkv",
  codec: "hevc",
  resolution: "3840x2160",
  hdrType: "HDR10",
  sourceTier: "REMUX",
  sourceConfidence: "high",
  actionPriority: 90,
  recommendation: "Ready",
  reasons: null,
  workflowState: "ready-to-encode",
  latestRun: null,
}];

const connection = {
  configured: true,
  reachable: true,
  status: "good",
  version: "2.86.01",
  checkedAt: "2026-08-25T14:00:00.000Z",
  libraries: [{ id: "movies", name: "Movies", folder: "/mnt/media/Films" }],
  nodes: [{ id: "node", name: "RTX 4080 Super", paused: false, workers: 1, activeWorkers: 0, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 1, active: [] }],
  qualityReporting: { ready: true, configuredFlows: 1, requiredFlows: 1, missingLibraries: [], error: null },
  queue: [],
  error: null,
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("TdarrControlPanel", () => {
  it("refreshes strip and sentence right after pausing the node", async () => {
    const pausedNode = { ...connection.nodes[0]!, paused: true };
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: true, json: async () => ({ node: pausedNode, changed: true }) } as Response);
    const onMutated = vi.fn();
    const view = render(<TdarrNodeControls onMutated={onMutated} tdarr={connection} />);
    fireEvent.click(screen.getByRole("button", { name: "Pauzeer node" }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText(/Pauzeren geldt voor node RTX 4080 Super \(0 actieve workers\).*geen nieuwe taken.*mogen afronden en worden niet geannuleerd/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Bevestig pauzeren" }));
    expect(await screen.findByText(/RTX 4080 Super is gepauzeerd/)).toBeInTheDocument();
    // Refreshes strip and sentence right after pausing the node, and keeps no copy of the node state of its own.
    expect(onMutated).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/^Beschikbaar/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bijwerken…" })).toBeDisabled();
    view.rerender(<TdarrNodeControls onMutated={onMutated} tdarr={{ ...connection, nodes: [pausedNode] }} />);
    expect(screen.getByText(/^Gepauzeerd/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hervat node" })).toBeEnabled();
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/operations/tdarr/nodes/node");
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: "PATCH", body: JSON.stringify({ paused: true }) });
  });

  it("requires an explicit second click before resuming a paused node", async () => {
    const pausedNode = { ...connection.nodes[0]!, paused: true };
    const resumedNode = { ...pausedNode, paused: false };
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: true, json: async () => ({ node: resumedNode, changed: true }) } as Response);
    render(<TdarrNodeControls tdarr={{ ...connection, nodes: [pausedNode] }} />);
    fireEvent.click(screen.getByRole("button", { name: "Hervat node" }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText(/uiteindelijke doelschijf/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Bevestig hervatten" }));
    expect(await screen.findByText(/RTX 4080 Super is hervat/)).toBeInTheDocument();
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: "PATCH", body: JSON.stringify({ paused: false }) });
  });
  it("separates connector health from conversion eligibility", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: true, json: async () => connection } as Response);
    render(<TdarrControlPanel ready={[]} />);

    expect(await screen.findByText("Verbonden")).toBeInTheDocument();
    expect(screen.getByText("Tdarr 2.86.01")).toBeInTheDocument();
    expect(screen.getByText("1/1 toegewezen flows geverifieerd")).toBeInTheDocument();
    expect(screen.getByText("Nog geen geschikte media")).toBeInTheDocument();
    expect(screen.getByText(/codec-label alleen ontgrendelt nooit/i)).toBeInTheDocument();
  });

  it("shows the binary storage floor and batch reserve next to decimal free space", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        ...connection,
        automation: {
          enabled: true,
          status: "attention",
          intervalMs: 60_000,
          batchSize: 3,
          maxActive: 3,
          active: 0,
          pendingReady: 1,
          blockedItems: 1,
          lastRunAt: "2026-09-21T11:00:00.000Z",
          lastSubmitted: 0,
          lastBatchId: null,
          lastError: "Onvoldoende vrije opslag inclusief batchreserve.",
          storage: {
            availableBytes: 500_000_000_000,
            minimumFreeBytes: 536_870_912_000,
            reservedForBatchBytes: 20_000_000_000,
            safe: false,
          },
        },
      }),
    } as Response);

    render(<TdarrControlPanel ready={ready} />);

    expect(await screen.findByText(/500 GB vrij · 500 GiB veiligheidsvloer \(536,9 GB\) \+ 20 GB batchreserve/)).toBeInTheDocument();
  });

  it("counts only transcodes as Bezig, like the stage strip, not a running healthcheck", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ ...connection, nodes: [{ ...connection.nodes[0], activeWorkers: 1, active: [{ file: "/mnt/media/x.mkv", type: "healthcheckgpu" }] }] }),
    } as Response);
    render(<TdarrControlPanel ready={[]} />);
    await screen.findByText("Verbonden");
    const busy = screen.getByText("Bezig").closest("div") as HTMLElement;
    expect(within(busy).getByText("0")).toBeInTheDocument();
  });

  it("reads Tdarr again while open, so its counts follow the stage strip", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, json: async () => connection } as Response);
      render(<TdarrControlPanel ready={[]} />);
      await screen.findByText("Verbonden");
      const reads = () => fetchMock.mock.calls.filter(([url]) => url === "/api/operations/tdarr").length;
      const before = reads();
      await vi.advanceTimersByTimeAsync(16_000);
      expect(reads()).toBeGreaterThan(before);
    } finally { vi.useRealTimers(); }
  });

  it("never lets a slow background read overwrite a newer answer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let answerSlow!: (value: Response) => void;
      const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: true, json: async () => connection } as Response);
      render(<TdarrControlPanel ready={[]} />);
      await screen.findByText("Verbonden");
      fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => { answerSlow = resolve; }));
      await vi.advanceTimersByTimeAsync(16_000);
      // The operator checks again while the poll is still waiting; Tdarr now answers as unreachable.
      fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ ...connection, reachable: false, error: "Connector time-out" }) } as Response);
      fireEvent.click(screen.getByRole("button", { name: "Controleer" }));
      expect(await screen.findByText("Tdarr is niet beschikbaar")).toBeInTheDocument();
      answerSlow({ ok: true, json: async () => connection } as Response);
      await vi.advanceTimersByTimeAsync(10);
      expect(screen.getByText("Tdarr is niet beschikbaar")).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });

  it("does not turn an unreachable Tdarr queue into zero activity", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ...connection, reachable: false, error: "Connector time-out" }),
    } as Response);
    render(<TdarrControlPanel ready={[]} />);

    expect(await screen.findByText("Tdarr is niet beschikbaar")).toBeInTheDocument();
    expect(screen.getByText(/deze lijst kan daarom niet vaststellen/i)).toBeInTheDocument();
    const primaryStatus = document.querySelector<HTMLElement>(".tdarr-primary-status");
    expect(primaryStatus).not.toBeNull();
    expect(within(primaryStatus as HTMLElement).getAllByText("—").length).toBeGreaterThanOrEqual(3);
  });

  it("keeps queue controls disabled when the Tdarr Flow reporter is incomplete", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ...connection, qualityReporting: { ready: false, configuredFlows: 0, requiredFlows: 1, missingLibraries: ["Movies"], error: null } }),
    } as Response);
    render(<TdarrControlPanel ready={ready} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(/kwaliteitsrapportage na de encode is onvolledig voor Movies/i);
    expect(screen.getByRole("checkbox", { name: /Approved source/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Controleer Tdarr-koppeling" })).toBeDisabled();
  });

  it("labels manual candidates reopened by the HDR10 policy", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: true, json: async () => connection } as Response);
    render(<TdarrControlPanel ready={[{ ...ready[0]!, policyReevaluation: "dynamic-hdr-to-hdr10" }]} />);

    expect(await screen.findByText("Verbonden")).toBeInTheDocument();
    expect(screen.getByText(/HDR10-herbeoordeling/)).toBeInTheDocument();
  });

  it("labels an adaptive no-encode handoff as retained instead of failed", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        ...connection,
        queue: [{
          id: 1, batchId: "batch", mediaId: 42, externalRunId: "run", title: "Familie",
          sourcePath: "/Series/Familie.mkv", tdarrPath: "/mnt/media/Series/Familie.mkv",
          tdarrLibraryId: "tv", tdarrLibraryName: "TV", status: "failed",
          tdarrStatus: "Bewust behouden: de adaptieve kwaliteits- en besparingsanalyse vond geen verantwoorde AV1-omzetting; het origineel is niet vervangen.",
          submittedAt: "2026-08-26T14:00:00.000Z", lastCheckedAt: "2026-08-26T14:05:00.000Z", error: null,
        }],
      }),
    } as Response);
    render(<TdarrControlPanel ready={[]} />);

    expect(await screen.findByText("Behouden")).toBeInTheDocument();
    expect(screen.queryByText("Mislukt")).not.toBeInTheDocument();
    expect(screen.getByText(/het origineel is niet vervangen/)).toBeInTheDocument();
  });

  it("restores a quality-studio pilot and selects only items that still pass readiness", async () => {
    const reportItemId = "0123456789abcdef0123";
    const selectedItem = { ...ready[0]!, reportItemId };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith("/api/platform/quality-control/selection")) {
        return { ok: true, json: async () => ({ requested: [reportItemId], items: [selectedItem], ready: [selectedItem], blocked: [], missing: [] }) } as Response;
      }
      return { ok: true, json: async () => connection } as Response;
    });

    render(<TdarrControlPanel initialReportIds={[reportItemId]} ready={[]} />);

    expect(await screen.findByText(/1 bestand veilig gekoppeld en geselecteerd/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Approved source/ })).toBeChecked();
    expect(screen.getByText("1 geselecteerd")).toBeInTheDocument();
  });

  it("preflights exact targets and requires a review checkbox before submission", async () => {
    const batchId = "4df00a36-e229-46df-9ec3-e1d78ea8be98";
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: true, json: async () => connection } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          batchId,
          status: "previewed",
          items: [{ id: 42, title: "Approved source", source: "radarr", codec: "h265", tdarrPath: "/mnt/media/Films/Approved source/movie.mkv", tdarrLibraryId: "movies", tdarrLibraryName: "Movies" }],
        }),
      } as Response)
      .mockResolvedValueOnce({ ok: true, status: 202, json: async () => ({ submitted: 1, batchId, integration: "tdarr" }) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ...connection, queue: [] }) } as Response);

    const onMutated = vi.fn();
    render(<TdarrControlPanel onMutated={onMutated} ready={ready} />);
    await screen.findByText("Verbonden");
    fireEvent.click(screen.getByRole("checkbox", { name: /Approved source/ }));
    fireEvent.click(screen.getByRole("button", { name: "Controleer Tdarr-koppeling" }));

    expect(await screen.findByText("/mnt/media/Films/Approved source/movie.mkv")).toBeInTheDocument();
    const queueButton = screen.getByRole("button", { name: "Zet 1 in Tdarr" });
    expect(queueButton).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /Ik heb deze batch gecontroleerd/ }));
    fireEvent.click(queueButton);

    await screen.findByText("1 bestand door Tdarr aanvaard.");
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/operations/conversion-preview");
    expect(fetchMock.mock.calls[2]?.[0]).toBe("/api/operations/conversion-handoff");
    expect(fetchMock.mock.calls[2]?.[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ batchId, confirm: "SUBMIT" }),
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    // Accepted work changes the queue: the strip and Te doen are read again at once.
    expect(onMutated).toHaveBeenCalledTimes(1);
  });

  it("blocks retry and offers explicit recovery when Tdarr acceptance is uncertain", async () => {
    const batchId = "4df00a36-e229-46df-9ec3-e1d78ea8be98";
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: true, json: async () => connection } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ batchId, status: "previewed", items: [{ id: 42, title: "Approved source", source: "radarr", codec: "h265", tdarrPath: "/mnt/media/Films/Approved source/movie.mkv", tdarrLibraryId: "movies", tdarrLibraryName: "Movies", tdarrIndexed: true }] }) } as Response)
      .mockResolvedValueOnce({ ok: false, status: 502, json: async () => ({ batchId, status: "indeterminate", error: "Tdarr acceptance may be unknown" }) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ batchId, status: "failed", reconciled: true, trackingWarning: null }) } as Response);

    const onMutated = vi.fn();
    render(<TdarrControlPanel onMutated={onMutated} ready={ready} />);
    await screen.findByText("Verbonden");
    fireEvent.click(screen.getByRole("checkbox", { name: /Approved source/ }));
    fireEvent.click(screen.getByRole("button", { name: "Controleer Tdarr-koppeling" }));
    await screen.findByText("/mnt/media/Films/Approved source/movie.mkv");
    fireEvent.click(screen.getByRole("checkbox", { name: /Ik heb deze batch gecontroleerd/ }));
    fireEvent.click(screen.getByRole("button", { name: "Zet 1 in Tdarr" }));

    expect(await screen.findByText("De aanvaarding door Tdarr is onzeker")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "De batch is afwezig" }));
    expect(await screen.findByText(/selectie kan opnieuw worden gecontroleerd/)).toBeInTheDocument();
    expect(fetchMock.mock.calls[3]?.[0]).toBe(`/api/operations/conversion-handoff/${batchId}/reconcile`);
    // An uncertain handoff is not a change; its reconciliation is.
    expect(onMutated).toHaveBeenCalledTimes(1);
  });
});
