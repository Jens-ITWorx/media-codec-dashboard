import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IntegrationDiagnostics } from "../components/IntegrationDiagnostics";
import { fetchQualityCorpus, fetchTdarrWorkspace } from "../lib/api";
import type { TdarrWorkspace } from "../lib/types";

vi.mock("../lib/api", () => ({ fetchQualityCorpus: vi.fn(), fetchTdarrWorkspace: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
describe("installed Flow diagnostics", () => {
  it("shows exact installed identity and missing flags without claiming a successful encode test", async () => {
    vi.mocked(fetchQualityCorpus).mockRejectedValue(new Error("offline"));
    vi.mocked(fetchTdarrWorkspace).mockResolvedValue({ reachable: true, nodes: [], qualityReporting: {
      ready: true, flowContracts: [{ id: "flow-one", sha256: "a".repeat(64), reporterVersion: "2026.11", fingerprintAlgorithm: "sha256-canonical-json-v1", encodeFailureGuards: { xerror: false, emptyOutput: false } }],
    } } as unknown as TdarrWorkspace);
    render(<IntegrationDiagnostics />);
    expect(await screen.findByText("Flow flow-one · reporter 2026.11")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Geïnstalleerde Flow-versies en bescherming"));
    expect(screen.getByText(/Update controleren: stopvlaggen/)).toBeVisible();
    expect(screen.getByText(/geen geslaagde praktijktest/)).toBeVisible();
    fireEvent.click(screen.getByText("Exacte fingerprint"));
    expect(screen.getByText("a".repeat(64))).toBeVisible();
  });
  it("does not promote stale cached fingerprints when Tdarr is unreachable", async () => {
    vi.mocked(fetchQualityCorpus).mockRejectedValue(new Error("offline"));
    vi.mocked(fetchTdarrWorkspace).mockResolvedValue({ reachable: false, qualityReporting: { flowContracts: [{ id: "stale" }] } } as unknown as TdarrWorkspace);
    render(<IntegrationDiagnostics />);
    expect(await screen.findByText("Er is nog geen actuele Flow-fingerprint beschikbaar.")).toBeInTheDocument();
    expect(screen.queryByText(/Flow stale/)).not.toBeInTheDocument();
  });
  it("shows a dash, never 0, for report counts it could not read", async () => {
    vi.mocked(fetchQualityCorpus).mockRejectedValue(new Error("offline"));
    vi.mocked(fetchTdarrWorkspace).mockResolvedValue({ reachable: false } as unknown as TdarrWorkspace);
    render(<IntegrationDiagnostics />);
    const footer = (await screen.findByText(/AI-rapporten/)).closest("div")!;
    expect(footer).toHaveTextContent("— AI-rapporten");
    expect(footer).toHaveTextContent("— feedbacksignalen");
    expect(footer).toHaveTextContent("— Tdarr-koppelingen");
  });
  it("shows the report counts it did read and names the group parts below the screen title", async () => {
    vi.mocked(fetchQualityCorpus).mockResolvedValue({ counts: { generated: 4, feedback: 0 }, ollama: { configured: true, reachable: true, modelAvailable: true, model: "llama" } } as never);
    vi.mocked(fetchTdarrWorkspace).mockResolvedValue({ configured: true, reachable: true, nodes: [], queue: [], version: "2.1" } as unknown as TdarrWorkspace);
    render(<IntegrationDiagnostics />);
    const footer = (await screen.findByText(/AI-rapporten/)).closest("div")!;
    expect(await screen.findByText("Model gereed")).toBeInTheDocument();
    expect(footer).toHaveTextContent("4 AI-rapporten");
    expect(footer).toHaveTextContent("0 feedbacksignalen");
    expect(footer).toHaveTextContent("0 Tdarr-koppelingen");
    // The settings screen owns the group title and the anchor; this part is one level below it.
    expect(screen.getByRole("heading", { level: 3, name: "Tdarr & Ollama" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 2 })).not.toBeInTheDocument();
    expect(document.getElementById("integrations")).toBeNull();
    expect(screen.getByText("Bereikbaar")).toBeInTheDocument();
    expect(screen.getByText("Versie 2.1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Opnieuw controleren" })).toBeEnabled();
  });
});
