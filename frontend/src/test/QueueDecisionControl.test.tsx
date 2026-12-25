import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { QueueDecisionControl } from "../components/QueueDecisionControl";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

describe("QueueDecisionControl", () => {
  it("loads one decision from the lightweight endpoint and saves locally", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          conversionConfigured: false,
          conversionEligibility: { eligible: false, reason: "Source assessment is required.", state: "assessment-pending" },
          decision: { disposition: "planned" },
        }),
      } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({}) } as Response);

    const onSaved = vi.fn();
    render(<QueueDecisionControl mediaId={42} onSaved={onSaved} />);

    const planned = screen.getByRole("button", { name: "Inplannen" });
    await waitFor(() => expect(planned).toHaveAttribute("aria-pressed", "true"));
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/operations/decisions/42");

    fireEvent.click(screen.getByRole("button", { name: "Uitstellen" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Uitstellen" })).toHaveAttribute("aria-pressed", "true"));
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/operations/decisions/42");
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: "PUT" });
    // The library, the priorities and the signal read again after a saved decision.
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it("does not allow a write until the initial decision read has completed", async () => {
    const initialRead = deferred<Response>();
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockImplementationOnce(() => initialRead.promise)
      .mockResolvedValueOnce({ ok: true, json: async () => ({}) } as Response);

    render(<QueueDecisionControl mediaId={42} />);
    const deferredButton = screen.getByRole("button", { name: "Uitstellen" });
    expect(deferredButton).toBeDisabled();
    fireEvent.click(deferredButton);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      initialRead.resolve({
        ok: true,
        json: async () => ({ conversionConfigured: false, decision: { disposition: "planned" } }),
      } as Response);
      await initialRead.promise;
    });

    await waitFor(() => expect(deferredButton).toBeEnabled());
    fireEvent.click(deferredButton);
    await waitFor(() => expect(deferredButton).toHaveAttribute("aria-pressed", "true"));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("ignores a stale decision read after switching media", async () => {
    const firstRead = deferred<Response>();
    const secondRead = deferred<Response>();
    vi.spyOn(globalThis, "fetch")
      .mockImplementationOnce(() => firstRead.promise)
      .mockImplementationOnce(() => secondRead.promise);

    const { rerender } = render(<QueueDecisionControl mediaId={1} />);
    rerender(<QueueDecisionControl mediaId={2} />);

    await act(async () => {
      secondRead.resolve({ ok: true, json: async () => ({ decision: { disposition: "deferred" } }) } as Response);
      await secondRead.promise;
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Uitstellen" })).toHaveAttribute("aria-pressed", "true"));

    await act(async () => {
      firstRead.resolve({ ok: true, json: async () => ({ decision: { disposition: "ignored" } }) } as Response);
      await firstRead.promise;
    });
    expect(screen.getByRole("button", { name: "Uitstellen" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Uitsluiten" })).toHaveAttribute("aria-pressed", "false");
  });

  it("says in Dutch that processing is blocked, that a decision can be cleared and that reading or saving failed", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: true, json: async () => ({ conversionEligibility: { eligible: false, reason: "Source assessment is required before conversion.", state: "assessment-pending" }, decision: { disposition: "planned" } }) } as Response)
      .mockRejectedValueOnce("netwerk weg");
    const first = render(<QueueDecisionControl mediaId={42} />);
    expect(await screen.findByText("Verwerking geblokkeerd")).toBeInTheDocument();
    // The reason is said in Dutch from the state; the English sentence of the server is not shown.
    expect(screen.getByText("De bron moet eerst beoordeeld worden.")).toBeInTheDocument();
    expect(screen.queryByText(/Source assessment/)).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Wissen" }));
    expect(await screen.findByRole("status")).toHaveTextContent("De lokale beslissing kon niet worden opgeslagen.");
    first.unmount();

    fetchMock.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) } as Response);
    render(<QueueDecisionControl mediaId={43} />);
    expect(await screen.findByRole("status")).toHaveTextContent("De lokale beslissing is niet beschikbaar.");
  });

  it("routes approved items to the central Tdarr workspace", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        conversionConfigured: true,
        conversionIntegration: "tdarr",
        conversionEligibility: { eligible: true, reason: "Source assessment passed.", state: "ready-to-encode" },
        decision: null,
      }),
    } as Response);

    render(<QueueDecisionControl mediaId={42} />);

    const link = await screen.findByRole("link", { name: /^Open in Verwerking/ });
    expect(link).toHaveAttribute("href", "/processing");
    // The control speaks Dutch: its name, its explanation, the verdict and the choices.
    const control = screen.getByLabelText("Lokale wachtrijbeslissing");
    expect(control).toHaveTextContent("Eigen beslissing");
    expect(control).toHaveTextContent("Inplannen gaat nooit boven bronbewijs; de bronbibliotheken blijven alleen-lezen.");
    expect(control).toHaveTextContent("Klaar voor verwerking");
    expect(control).toHaveTextContent("De bronbeoordeling is geslaagd.");
    expect(control).not.toHaveTextContent(/Source assessment/);
    expect(control).not.toHaveTextContent(/Operator decision|Planning never|Quality-approved|Tdarr processing/);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });
});

describe("conversionEligibilityReason", () => {
  it("has Dutch words for every state the server can send and keeps the server's sentence for one it does not know", async () => {
    const { conversionEligibilityReason } = await import("../lib/conversionEligibilityLabels");
    for (const state of ["assessment-pending", "source-review", "ready-to-encode", "processing", "av1-existing", "qc-pending", "verified", "preserved", "qc-failed", "exception", "not-tracked"]) {
      expect(conversionEligibilityReason({ state, reason: "English sentence." })).not.toBe("English sentence.");
    }
    expect(conversionEligibilityReason({ state: "brand-new", reason: "English sentence." })).toBe("English sentence.");
  });
});
