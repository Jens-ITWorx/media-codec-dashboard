import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TdarrControlPanel } from "../components/TdarrControlPanel";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Tdarr operational state", () => {
  it("surfaces reconciliation blockers before manual queue controls", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        configured: true,
        reachable: true,
        status: "good",
        version: "2.86.01",
        checkedAt: "2026-09-11T00:00:00.000Z",
        libraries: [],
        nodes: [{ id: "gpu", name: "GPU", paused: false, workers: 1, activeWorkers: 0, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0 }],
        qualityReporting: { ready: true, configuredFlows: 1, requiredFlows: 1, missingLibraries: [], error: null },
        queue: [],
        error: null,
        operationalStatus: "action-required",
        reconciliation: {
          status: "action-required",
          active: 2,
          stale: 1,
          unknown: 1,
          failedChecks: 0,
          oldestActiveAt: "2026-09-10T23:00:00.000Z",
          blockers: [
            "1 actieve overdracht heeft een onduidelijke Tdarr-status.",
            "1 actieve overdracht heeft al meer dan twintig minuten geen verse status.",
          ],
          checkedAt: "2026-09-11T00:00:00.000Z",
        },
      }),
    } as Response);

    render(<TdarrControlPanel ready={[]} />);

    expect(await screen.findByText(/Actie nodig\./)).toBeInTheDocument();
    expect(screen.getByText(/onduidelijke Tdarr-status/)).toBeInTheDocument();
    expect(screen.getByText(/meer dan twintig minuten geen verse status/)).toBeInTheDocument();
  });

  it("shows a wait for the graphics card as a wait, not as something to act on", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        configured: true,
        reachable: true,
        status: "good",
        version: "2.86.01",
        checkedAt: "2026-12-24T23:00:00.000Z",
        libraries: [],
        nodes: [{ id: "gpu", name: "GPU", paused: false, workers: 1, activeWorkers: 0, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0 }],
        qualityReporting: { ready: true, configuredFlows: 1, requiredFlows: 1, missingLibraries: [], error: null },
        queue: [],
        error: null,
        operationalStatus: "healthy",
        automation: { enabled: true, status: "attention", lastError: "Nieuwe omzettingen wachten", lastErrorCode: "gpu", active: 0, maxActive: 1, pendingReady: 2, storage: { availableBytes: null, totalBytes: null, minimumFreeBytes: 0, reservedForBatchBytes: 0, safe: true } },
      }),
    } as Response);

    render(<TdarrControlPanel ready={[]} />);

    expect(await screen.findByText("Omzettingen wachten op de grafische kaart")).toBeInTheDocument();
    expect(screen.queryByText("Actie nodig")).not.toBeInTheDocument();
  });

  it("states explicitly when automatic admission is intentionally blocked", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        configured: true,
        reachable: true,
        status: "good",
        version: "2.86.01",
        checkedAt: "2026-09-11T00:00:00.000Z",
        libraries: [],
        nodes: [],
        qualityReporting: { ready: true, configuredFlows: 1, requiredFlows: 1, missingLibraries: [], error: null },
        queue: [],
        error: null,
        operationalStatus: "blocked",
        reconciliation: { status: "healthy", active: 0, stale: 0, unknown: 0, failedChecks: 0, oldestActiveAt: null, blockers: [], checkedAt: "2026-09-11T00:00:00.000Z" },
      }),
    } as Response);

    render(<TdarrControlPanel ready={[]} />);

    expect(await screen.findByText(/Geblokkeerd\./)).toBeInTheDocument();
    expect(screen.getByText(/Automatische admission staat bewust uit/)).toBeInTheDocument();
  });
});
