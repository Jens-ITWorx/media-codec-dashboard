import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { QualityRetries } from "../components/QualityRetries";
import { apiFetch } from "../lib/auth";
vi.mock("../lib/auth", async importOriginal => ({ ...await importOriginal<typeof import("../lib/auth")>(), apiFetch: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const state = { settings: { enabled: true, maxAttempts: 6 }, paused: true, attempts: [{ external_run_id: "one", source_path: "/Films/Example.mkv",
  attempt: 1, cq: 42, metric: "vmaf", score: 92.3, output_percent: 42, next_cq: 40, status: "pending", reason: "Opnieuw vanaf het origineel" }] };
it("explains a paused retry and saves policy without resuming automation", async () => {
  vi.mocked(apiFetch).mockResolvedValueOnce(new Response(JSON.stringify(state))).mockResolvedValueOnce(new Response(JSON.stringify({ enabled: true, maxAttempts: 4 })));
  render(<QualityRetries />);
  await screen.findByText("Gepauzeerd");
  fireEvent.click(screen.getByText("Automatisch kwaliteit verbeteren"));
  expect(screen.getByText(/CQ 42.*92.300.*58.0%/)).toBeInTheDocument();
  expect(screen.getByText(/volgende CQ 40/)).toBeInTheDocument();
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "4" } });
  fireEvent.click(screen.getByRole("button", { name: "Instellingen opslaan" }));
  await screen.findByText(/Opgeslagen. De algemene verwerkingspauze blijft gelden/);
  expect(apiFetch).toHaveBeenLastCalledWith("/api/operations/tdarr/quality-retries", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ enabled: true, maxAttempts: 4 }) }));
});
it("keeps a failed save visible and retains the draft", async () => {
  vi.mocked(apiFetch).mockResolvedValueOnce(new Response(JSON.stringify(state))).mockRejectedValueOnce(new Error("Verbinding verbroken"));
  render(<QualityRetries />); await screen.findByText("Gepauzeerd"); fireEvent.click(screen.getByText("Automatisch kwaliteit verbeteren"));
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "3" } });
  fireEvent.click(screen.getByRole("button", { name: "Instellingen opslaan" }));
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Verbinding verbroken"));
  expect(screen.getByRole("spinbutton")).toHaveValue(3);
});
