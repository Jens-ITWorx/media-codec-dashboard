import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IntegrationCards } from "../components/IntegrationCards";
import type { IntegrationCard } from "../lib/types";

const card = (overrides: Partial<IntegrationCard>): IntegrationCard => ({
  id: "sonarr-default", kind: "sonarr", label: "Sonarr · Standaard", explanation: "Levert de series en afleveringen; het dashboard leest alleen.",
  state: "untested", lastSuccessAt: null, detail: null, host: "172.16.20.5:8989", testable: true, lastTest: null, ...overrides,
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("integration cards", () => {
  it("shows a word for every state, the last success and a read-only test per integration", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/operations/integrations")) return json({ integrations: [
        card({}),
        card({ id: "tdarr", kind: "tdarr", label: "Tdarr", state: "attention", detail: "Antwoord HTTP 502.", lastSuccessAt: "2026-10-23T08:00:00.000Z" }),
        card({ id: "ollama", kind: "ollama", label: "Ollama", state: "off", testable: false, host: null }),
      ] });
      if (url.endsWith("/api/operations/integrations/sonarr-default/test") && init?.method === "POST") {
        return json(card({ state: "connected", lastSuccessAt: "2026-10-23T10:00:00.000Z", lastTest: { ok: true, detail: "Bereikbaar, versie 4.0.9.", version: "4.0.9", latencyMs: 42, checkedAt: "2026-10-23T10:00:00.000Z" } }));
      }
      return json({ error: "unexpected" }, 500);
    });
    render(<IntegrationCards />);
    const sonarr = (await screen.findByText("Sonarr · Standaard")).closest("li")!;
    expect(within(sonarr).getByText("Niet getest")).toBeInTheDocument();
    expect(within(sonarr).getByText("Nog geen geslaagde activiteit bekend.")).toBeInTheDocument();
    const tdarr = screen.getByText("Tdarr").closest("li")!;
    expect(within(tdarr).getByText("Aandacht")).toBeInTheDocument();
    expect(within(tdarr).getByText("Antwoord HTTP 502.")).toBeInTheDocument();
    const ollama = screen.getByText("Ollama").closest("li")!;
    expect(within(ollama).getByText("Uit")).toBeInTheDocument();
    expect(within(ollama).queryByRole("button", { name: "Test verbinding" })).toBeNull();

    fireEvent.click(within(sonarr).getByRole("button", { name: "Test verbinding" }));
    expect(await within(sonarr).findByText("Gelukt: Bereikbaar, versie 4.0.9.")).toBeInTheDocument();
    expect(within(sonarr).getByText("Verbonden")).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });

  it("shows the server's throttle message instead of failing silently", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => String(input).endsWith("/test") && init?.method === "POST"
      ? json({ error: "Wacht even voor een nieuwe test van deze verbinding." }, 429)
      : json({ integrations: [card({})] }));
    render(<IntegrationCards />);
    fireEvent.click(await screen.findByRole("button", { name: "Test verbinding" }));
    expect(await screen.findByText(/Wacht even voor een nieuwe test/)).toBeInTheDocument();
  });
});
