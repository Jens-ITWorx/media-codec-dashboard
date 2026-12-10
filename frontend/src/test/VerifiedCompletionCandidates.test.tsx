import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { VerifiedCompletionCandidates } from "../components/VerifiedCompletionCandidates";

function respond(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const candidate = { id: 4441, title: "Lisa", secondaryTitle: "S01E11", sourcePath: "/Series/Lisa/Lisa - S01E11.mkv", submittedAt: "2026-10-18T22:40:09.461Z",
  lastCheckedAt: "2026-10-18T22:45:39.429Z", reporterRunId: "tdarr-flow:proof", route: "same-path-sync" };
const state = { status: "failed", terminalOutcome: "failed", tdarrStatus: "Transcode error" };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("VerifiedCompletionCandidates", () => {
  it("scans only on request and keeps a per-row preview before confirmation", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(respond({ scanned: 456, candidates: [candidate] }))
      .mockResolvedValueOnce(respond({ result: "eligible", reporterRunId: "tdarr-flow:proof", route: "same-path-sync", before: state, after: { ...state, status: "completed", terminalOutcome: "completed" } }))
      .mockResolvedValueOnce(respond({ result: "applied", reporterRunId: "tdarr-flow:proof", route: "same-path-sync", before: state, after: { ...state, status: "completed", terminalOutcome: "completed" } }));
    vi.stubGlobal("fetch", fetchMock);
    render(<VerifiedCompletionCandidates />);
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Zoek afrondbare overdrachten" }));
    const row = (await screen.findByText("Lisa · S01E11")).closest("li")!;
    expect(String(fetchMock.mock.calls[0]![0])).toContain("/api/operations/tdarr/queue/verified-completion-candidates");
    expect(screen.getByText(/1 van 1 nog af te ronden · 456 gecontroleerd/)).toBeInTheDocument();
    expect(within(row).getByText(/Overdracht #4441/)).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: "Bewijs controleren" }));
    fireEvent.click(await within(row).findByRole("button", { name: "Bevestig afronding" }));
    await waitFor(() => expect(screen.getByText(/0 van 1 nog af te ronden/)).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2]![1]).toMatchObject({ method: "POST" });
  });

  it("shows an explicit empty result", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(respond({ scanned: 12, candidates: [] })));
    render(<VerifiedCompletionCandidates />);
    fireEvent.click(screen.getByRole("button", { name: "Zoek afrondbare overdrachten" }));
    expect(await screen.findByText(/Geen afrondbare overdrachten gevonden \(12/)).toBeInTheDocument();
  });
});
