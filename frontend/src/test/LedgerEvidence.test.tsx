import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LedgerEvidence } from "../components/LedgerEvidence";
import { apiFetch } from "../lib/auth";
vi.mock("../lib/auth", async (original) => ({ ...await original<typeof import("../lib/auth")>(), apiFetch: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
describe("ledger evidence", () => {
  it("handles server errors and resets attempt paging when switching media", async () => {
    const response=(mediaId:number,hasMore=false)=>new Response(JSON.stringify({mediaId,currentRunId:null,attempts:[],page:{offset:0,total:30,hasMore}}));
    vi.mocked(apiFetch).mockResolvedValueOnce(response(1,true)).mockResolvedValueOnce(response(1)).mockResolvedValueOnce(new Response(JSON.stringify({error:"Tijdelijk niet beschikbaar"}),{status:503}));
    const {rerender}=render(<LedgerEvidence mediaId={1} />);
    await waitFor(()=>expect(screen.getByRole("button",{name:"Meer pogingen"})).toBeEnabled());
    fireEvent.click(screen.getByRole("button",{name:"Meer pogingen"}));
    await waitFor(()=>expect(apiFetch).toHaveBeenCalledWith("/api/platform/ledger/1/evidence?offset=25",expect.anything()));
    rerender(<LedgerEvidence mediaId={2} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Tijdelijk niet beschikbaar");
    expect(apiFetch).toHaveBeenLastCalledWith("/api/platform/ledger/2/evidence?offset=0",expect.anything());
    expect(screen.getByRole("button",{name:"Vorige pogingen"})).toBeDisabled();
  });
  it("distinguishes a measured sample from whole-file validation and keeps historical errors secondary", async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({ mediaId: 1, currentRunId: "current", attempts: [
      { id: "old", current: false, state: "failed", createdAt: "2026-10-10T01:00:00Z", comparisons: [], validation: null, detail: "Oude fout" },
      { id: "current", current: true, state: "completed", createdAt: "2026-10-11T01:00:00Z", comparisons: [{ metric: "vmaf", meanScore: 97.2, threshold: 95, passed: true, scope: "sampled-aggregate", sampleCount: 5, sampleDurationSeconds: 8, model: "vmaf", modelVersion: "1" }], validation: { hdr: 1, audio: 1, subtitles: 1, container: 1 } },
    ], page: { offset: 0, total: 2, hasMore: false } }), { status: 200, headers: { "Content-Type": "application/json" } }));
    render(<LedgerEvidence mediaId={1} identity={{ title: "Bronfilm", path: "/media/bron.mkv", reportItemId: "report-a" }} source={{ codec: "hevc", hdr: "HDR10", resolution: "1080p", tier: "Blu-ray", confidence: "high", sizeBytes: 900, importedAt: "2026-10-01T00:00:00Z" }} decision={{ label: "Bron aanvaard", reason: "Geen blokkerend signaal", evidenceLevel: "Deterministische controle" }} />);
    expect(await screen.findByText(/Steekproef · 5 fragmenten van 8 seconden/)).toBeInTheDocument();
    const dossier = screen.getByRole("region", { name: "Gedeeld media- en kwaliteitsdossier" });
    expect(dossier).toHaveTextContent("Bronfilm");
    expect(dossier).toHaveTextContent(/Media-ID\s*1/);
    expect(dossier).toHaveTextContent("Codec hevc · HDR HDR10");
    expect(dossier).toHaveTextContent("Actuele generatie · Afgerond");
    expect(dossier).not.toHaveTextContent("Actuele generatie · completed");
    expect(dossier).toHaveTextContent("Bron aanvaard");
    expect(dossier).toHaveTextContent(/streamcontrole:\s*Geslaagd/i);
    expect(screen.getByText("Actuele uitkomst").closest("details")).toHaveAttribute("open");
    expect(screen.getByText("Historische poging").closest("details")).not.toHaveAttribute("open");
    expect(screen.getAllByText("Controle geslaagd")).toHaveLength(4);
    expect(screen.queryByText("Volledig bestand")).not.toBeInTheDocument();
  });

  it("anchors a queue dossier to its expected run when a newer generation exists", async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({ mediaId: 8, currentRunId: "generation-b", attempts: [
      { id: "generation-b", current: true, state: "completed", terminalOutcome: "completed", createdAt: "2026-10-18T02:00:00Z", sourceSizeBytes: 2000, outputSizeBytes: 900, comparisons: [{ metric: "vmaf", meanScore: 99, threshold: 95, passed: true, scope: "full-file", sampleCount: null, sampleDurationSeconds: null, model: "vmaf", modelVersion: "2" }], validation: { hdr: 1, audio: 1, subtitles: 1, container: 1 } },
      { id: "generation-a", current: false, state: "failed", terminalOutcome: "failed", createdAt: "2026-10-17T02:00:00Z", sourceSizeBytes: 1000, outputSizeBytes: null, comparisons: [], validation: null },
    ], page: { offset: 0, total: 2, hasMore: false } }), { status: 200, headers: { "Content-Type": "application/json" } }));

    render(<LedgerEvidence mediaId={8} expectedExternalRunId="generation-a" identity={{ title: "Queued source A", path: "/source/a.mkv" }} source={{ codec: "h265", hdr: "HDR10", sizeBytes: 1000 }} />);

    const dossier = await screen.findByRole("region", { name: "Gedeeld media- en kwaliteitsdossier" });
    const header = dossier.querySelector(".media-evidence-header__outcome");
    expect(header).toHaveTextContent("Historische poging · Mislukt");
    expect(header).not.toHaveTextContent("Actuele generatie · Afgerond");
    expect(header).not.toHaveTextContent("1 vergelijking(en)");
  });

  it("shows unmatched generation explicitly and never borrows the current run's evidence", async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({ mediaId: 9, currentRunId: "generation-b", attempts: [
      { id: "generation-b", current: true, state: "completed", terminalOutcome: "completed", createdAt: "2026-10-18T02:00:00Z", sourceSizeBytes: 2000, outputSizeBytes: 900, comparisons: [{ metric: "vmaf", meanScore: 99, threshold: 95, passed: true, scope: "full-file", sampleCount: null, sampleDurationSeconds: null, model: "vmaf", modelVersion: "2" }], validation: { hdr: 1, audio: 1, subtitles: 1, container: 1 } },
    ], page: { offset: 0, total: 30, hasMore: true } }), { status: 200, headers: { "Content-Type": "application/json" } }));

    render(<LedgerEvidence mediaId={9} expectedExternalRunId="generation-a" identity={{ title: "Queued source A", path: "/source/a.mkv", reportItemId: "quality-report-a" }} source={{ codec: "UNMATCHED QUALITY SOURCE", hdr: "UNMATCHED HDR", sizeBytes: 1000 }} decision={{ label: "UNMATCHED QUALITY DECISION", reason: "Unmatched attempt", evidenceLevel: "Unmatched" }} playbackStatus="dolby-vision-only" />);

    await waitFor(() => expect(screen.getAllByRole("status").some((element) => element.textContent?.includes("Verwachte poging generation-a ontbreekt") && element.textContent.includes("actuele generatie is niet aan deze bronregel gekoppeld"))).toBe(true));
    const dossier = screen.getByRole("region", { name: "Gedeeld media- en kwaliteitsdossier" });
    const header = dossier.querySelector(".media-evidence-header__outcome");
    expect(header).toHaveTextContent("Geen omzetting gekoppeld aan deze versie");
    expect(header).toHaveTextContent("Geen gekoppelde vergelijking");
    expect(header).not.toHaveTextContent("Actuele generatie · Afgerond");
    expect(header).not.toHaveTextContent("99");
    expect(dossier).toHaveTextContent("Rapport-IDquality-report-a");
    expect(dossier).not.toHaveTextContent("UNMATCHED QUALITY SOURCE");
    expect(dossier).not.toHaveTextContent("UNMATCHED HDR");
    expect(dossier).not.toHaveTextContent("UNMATCHED QUALITY DECISION");
    expect(dossier).not.toHaveTextContent("Afspelen Alleen Dolby Vision");
    expect(dossier).toHaveTextContent("/source/a.mkv");
  });
});
