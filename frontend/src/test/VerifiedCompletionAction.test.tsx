import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { VerifiedCompletionAction } from "../components/VerifiedCompletionAction";

const before = { status: "failed", terminalOutcome: "failed", tdarrStatus: "Transcode error" };
const after = { status: "completed", terminalOutcome: "completed", tdarrStatus: "Geslaagde omzetting bevestigd door kwaliteitsrapport tdarr-flow:proof. Let op: Tdarr meldde daarna een fout" };

function respond(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("VerifiedCompletionAction", () => {
  it("previews the proof before an explicitly confirmed apply", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(respond({ result: "eligible", reporterRunId: "tdarr-flow:proof", route: "same-path-sync", before, after }))
      .mockResolvedValueOnce(respond({ result: "applied", reporterRunId: "tdarr-flow:proof", route: "same-path-sync", before, after }));
    vi.stubGlobal("fetch", fetchMock);
    const onApplied = vi.fn();
    render(<VerifiedCompletionAction queueItemId={4441} onApplied={onApplied} />);
    fireEvent.click(screen.getByRole("button", { name: "Bewijs controleren" }));
    expect(await screen.findByRole("group", { name: "Voorgestelde afronding" })).toHaveTextContent("op hetzelfde pad");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toContain("/api/operations/tdarr/queue/4441/verified-completion");
    expect(fetchMock.mock.calls[0]![1]?.method ?? "GET").toBe("GET");
    expect(onApplied).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Bevestig afronding" }));
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[1]![1]).toMatchObject({ method: "POST", body: JSON.stringify({ confirm: "CONFIRM_VERIFIED_COMPLETION" }) });
    expect(screen.getByRole("status")).toHaveTextContent("Overdracht afgerond");
  });

  it("explains a refusal and never applies", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(respond({ result: "ineligible", reason: "Er is geen exact, eenduidig kwaliteits- en vervangingsbewijs voor deze overdracht.", current: before }));
    vi.stubGlobal("fetch", fetchMock);
    const onApplied = vi.fn();
    render(<VerifiedCompletionAction queueItemId={7} onApplied={onApplied} />);
    fireEvent.click(screen.getByRole("button", { name: "Bewijs controleren" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Niet afgerond");
    expect(screen.queryByRole("button", { name: "Bevestig afronding" })).toBeNull();
    expect(onApplied).not.toHaveBeenCalled();
  });
});
