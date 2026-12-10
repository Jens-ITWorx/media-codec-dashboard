import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { EncoderPasses } from "../components/EncoderPasses";
import { apiFetch } from "../lib/auth";
vi.mock("../lib/auth", async importOriginal => ({ ...await importOriginal<typeof import("../lib/auth")>(), apiFetch: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const state = {
  settings: { enabled: false, maxGpuPercent: 130, nightStartHour: 1, nightEndHour: 7 }, flowReady: false, inNightWindow: false,
  counts: [{ kind: "gpu-measure", status: "pending", outcome: "", count: 12 }, { kind: "svt-av1", status: "finished", outcome: "converted", count: 3 }],
  recent: [{ external_run_id: "pass:1", kind: "svt-av1", status: "finished", outcome: "converted", gpu_percent: 112, source_size_bytes: 1000, output_size_bytes: 740,
    updated_at: "2026-10-25T03:00:00Z", title: "Zorro", secondary_title: "S02E09" }],
};
it("shows pass progress and saves the policy without starting work itself", async () => {
  vi.mocked(apiFetch).mockResolvedValueOnce(new Response(JSON.stringify(state)))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ...state, settings: { ...state.settings, enabled: true } })));
  render(<EncoderPasses />);
  await screen.findByText("Uitgeschakeld");
  fireEvent.click(screen.getByText("Tweede poging met de CPU"));
  expect(screen.getByText(/GPU-metingen: 12 wachtend/)).toBeInTheDocument();
  expect(screen.getByText(/ondersteunt tweede passes nog niet/)).toBeInTheDocument();
  expect(screen.getByText(/SVT-AV1 \(CPU\) · GPU had 112% nodig · 26.0% besparing/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Instellingen opslaan" }));
  await screen.findByText(/Opgeslagen/);
  expect(apiFetch).toHaveBeenLastCalledWith("/api/operations/tdarr/encoder-passes", expect.objectContaining({ method: "PATCH",
    body: JSON.stringify({ enabled: true, maxGpuPercent: 130, nightStartHour: 1, nightEndHour: 7 }) }));
});
it("does not save a night window that starts and ends at the same hour", async () => {
  vi.mocked(apiFetch).mockResolvedValueOnce(new Response(JSON.stringify(state)));
  render(<EncoderPasses />); await screen.findByText("Uitgeschakeld"); fireEvent.click(screen.getByText("Tweede poging met de CPU"));
  fireEvent.change(screen.getByLabelText("Einde nachtvenster"), { target: { value: "1" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Instellingen opslaan" })).toBeDisabled());
});
