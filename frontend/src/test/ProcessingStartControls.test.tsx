import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProcessingStartControls } from "../components/ProcessingStartControls";
import type { TdarrWorkspace } from "../lib/types";

const tdarr = {
  configured: true, reachable: true, queue: [], error: null,
  nodes: [{ id: "node", name: "GPU", paused: false, workers: 1, activeWorkers: 1, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 1, active: [] }],
  automation: { enabled: false, status: "disabled", intervalMs: 60_000, batchSize: 4, maxActive: 10, active: 0, pendingReady: 1, blockedItems: 0, lastRunAt: null, lastSubmitted: 0, lastBatchId: null, lastError: null, settings: { enabled: false, batchSize: 4, maxActive: 10, perCollectionLimit: 2, maintenanceStart: null, maintenanceEnd: null, updatedAt: null } },
} as TdarrWorkspace;

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("processing start controls", () => {
  it("confirms automatic admission while waiting without claiming a submitted job", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: true, json: async () => ({ enabled: true, lastSubmitted: 0, lastError: "De kwaliteitswerkvoorraad wordt nog vernieuwd." }) } as Response);
    const onMutated = vi.fn();
    const view = render(<ProcessingStartControls onMutated={onMutated} tdarr={tdarr} />);
    fireEvent.click(screen.getByRole("button", { name: "Start omzettingen" }));
    fireEvent.click(screen.getByRole("button", { name: "Bevestig start omzettingen" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Automatische aanvoer ingeschakeld");
    expect(screen.getByRole("status")).toHaveTextContent("kwaliteitswerkvoorraad wordt nog vernieuwd");
    // The signal is read again right away; until it answers the button waits instead of offering a start again.
    expect(onMutated).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Bijwerken…" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Start omzettingen" })).not.toBeInTheDocument();
    view.rerender(<ProcessingStartControls onMutated={onMutated} tdarr={{ ...tdarr, automation: { ...tdarr.automation!, enabled: true } }} />);
    expect(screen.getByRole("button", { name: "Stop nieuwe omzettingen" })).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(/bestand naar Tdarr gestuurd/)).not.toBeInTheDocument();
  });

  it("distinguishes node healthchecks from conversion admission and confirms real work", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: true, json: async () => ({ enabled: true, lastSubmitted: 1 }) } as Response);
    render(<ProcessingStartControls tdarr={tdarr} />);
    expect(screen.getByText(/Een node hervatten start alleen de eigen Tdarr-taken, waaronder healthchecks/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Start omzettingen" }));
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Bevestig start omzettingen" }));
    expect(await screen.findByText(/1 bestand naar Tdarr gestuurd/)).toBeVisible();
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/operations/tdarr/automation/start");
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: "POST", body: JSON.stringify({ confirm: "START" }) });
  });

  it("shows a storage blocker rather than claiming a conversion started", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: false, json: async () => ({ error: "Omzettingen blijven uit: 480 GiB vrij, minimaal 500 GiB vereist." }) } as Response);
    render(<ProcessingStartControls tdarr={tdarr} />);
    fireEvent.click(screen.getByRole("button", { name: "Start omzettingen" }));
    fireEvent.click(screen.getByRole("button", { name: "Bevestig start omzettingen" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("minimaal 500 GiB vereist");
    expect(screen.queryByText(/bestand naar Tdarr gestuurd/)).not.toBeInTheDocument();
  });

  it("shows what the signal says after stopping, not a copy of its own", async () => {
    const enabled = { ...tdarr, automation: { ...tdarr.automation!, enabled: true, settings: { ...tdarr.automation!.settings!, enabled: true } } } as TdarrWorkspace;
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: true, json: async () => ({ settings: { enabled: false } }) } as Response);
    const onMutated = vi.fn();
    const view = render(<ProcessingStartControls onMutated={onMutated} tdarr={enabled} />);
    fireEvent.click(screen.getByRole("button", { name: "Stop nieuwe omzettingen" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Nieuwe omzettingen gestopt");
    expect(onMutated).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Bijwerken…" })).toBeDisabled();
    // The refreshed signal still says enabled (the stop did not take): the block follows the signal.
    view.rerender(<ProcessingStartControls onMutated={onMutated} tdarr={{ ...enabled }} />);
    expect(screen.getByRole("button", { name: "Stop nieuwe omzettingen" })).toBeEnabled();
    view.rerender(<ProcessingStartControls onMutated={onMutated} tdarr={tdarr} />);
    expect(screen.getByRole("button", { name: "Start omzettingen" })).toBeEnabled();
  });

  it("does not refresh the signal when the start failed", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: false, json: async () => ({ error: "Geblokkeerd" }) } as Response);
    const onMutated = vi.fn();
    render(<ProcessingStartControls onMutated={onMutated} tdarr={tdarr} />);
    fireEvent.click(screen.getByRole("button", { name: "Start omzettingen" }));
    fireEvent.click(screen.getByRole("button", { name: "Bevestig start omzettingen" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Geblokkeerd");
    expect(onMutated).not.toHaveBeenCalled();
  });
});
