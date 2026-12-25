import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProcessingPauseControl } from "../components/ProcessingPauseControl";
import { apiFetch } from "../lib/auth";
import { getGpuStatus } from "../lib/gpuStatus";
import type { TdarrWorkspace } from "../lib/types";

vi.mock("../lib/auth", async (load) => ({ ...await load<typeof import("../lib/auth")>(), apiFetch: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const worker = (type: string, fps: number | null) => ({ id: `w-${type}`, type, file: "/media/a.mkv", progress: 40, fps, eta: null, stage: null, startedAt: null, sourceSizeBytes: null, outputSizeBytes: null });
const node = (paused: boolean, active: ReturnType<typeof worker>[] = []) => ({ id: "n1", name: "Node", paused, workers: 1, activeWorkers: active.length, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0, active });
const tdarr = (nodes: ReturnType<typeof node>[], reachable = true) => ({ configured: true, reachable, nodes, queue: [] }) as unknown as TdarrWorkspace;

describe("GPU line in the top bar (Hybride v3)", () => {
  it("sums the fps Tdarr reports for running transcodes, and never remembers a number", () => {
    expect(getGpuStatus(tdarr([node(false, [worker("transcodegpu", 193.4), worker("healthcheckcpu", 50)])]), false)).toMatchObject({ label: "GPU · 193 fps", state: "busy" });
    expect(getGpuStatus(tdarr([node(false)]), false)).toMatchObject({ label: "GPU · vrij", state: "idle" });
    // A CPU transcode is not the GPU's work.
    expect(getGpuStatus(tdarr([node(false, [worker("transcodecpu", 40)])]), false).label).toBe("GPU · vrij");
    expect(getGpuStatus(tdarr([node(false, [worker("transcodegpu", null)])]), false)).toMatchObject({ label: "GPU · bezig", fps: null });
    expect(getGpuStatus(tdarr([node(false, [worker("transcodegpu", 193)])]), true).label).toBe("GPU · onbekend");
    expect(getGpuStatus(tdarr([], false), false).label).toBe("GPU · onbekend");
    expect(getGpuStatus(null, false).label).toBe("GPU · onbekend");
  });
});

describe("Pauzeren on Verwerking (Hybride v3)", () => {
  it("pauses the Tdarr nodes only after an explicit confirmation, and lets the running task finish", async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({ node: { ...node(true), id: "n1" } }), { status: 200, headers: { "content-type": "application/json" } }));
    const onMutated = vi.fn();
    render(<ProcessingPauseControl onMutated={onMutated} tdarr={tdarr([node(false)])} />);
    fireEvent.click(screen.getByRole("button", { name: "Pauzeren" }));
    expect(apiFetch).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Verwerking pauzeren" })).toHaveTextContent("niet geannuleerd");
    fireEvent.click(screen.getByRole("button", { name: "Bevestig pauzeren" }));
    await waitFor(() => expect(onMutated).toHaveBeenCalled());
    expect(apiFetch).toHaveBeenCalledWith("/api/operations/tdarr/nodes/n1", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ paused: true }) }));
    expect(await screen.findByRole("status")).toHaveTextContent("Verwerking gepauzeerd");
    // Until the next snapshot shows the paused nodes, the button waits instead of offering Pauzeren again.
    expect(screen.getByRole("button", { name: "Bijwerken…" })).toBeDisabled();
  });

  it("offers Hervatten when every node is paused, and nothing while Tdarr is unreachable", () => {
    const { unmount } = render(<ProcessingPauseControl tdarr={tdarr([node(true)])} />);
    expect(screen.getByRole("button", { name: "Hervatten" })).toBeEnabled();
    unmount();
    render(<ProcessingPauseControl tdarr={tdarr([node(false)], false)} />);
    expect(screen.getByRole("button", { name: "Pauzeren" })).toBeDisabled();
  });
});
