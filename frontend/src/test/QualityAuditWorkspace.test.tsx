import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { QualityAuditWorkspace } from "../components/QualityAuditWorkspace";
import type { QualityCorpusReport, QualityIntelligenceReport, QualityRecommendation, QualityReportsModule, QualityReportFilters, QualityReportWorkspace } from "../lib/types";

const filters: QualityReportFilters = {
  codec: "all",
  collection: null,
  deep: "all",
  direction: "desc",
  hdr: "all",
  minPriority: 0,
  mediaKind: "all",
  search: "",
  sort: "priority",
  workflow: "replace",
  decision: "all",
  av1Health: "all",
  evidence: "all",
};

const data: QualityReportWorkspace = {
  available: true,
  auditVersion: "1.1.0",
  generatedAt: "2026-08-25T12:00:00.000Z",
  page: { hasMore: false, limit: 100, offset: 0, returned: 1, total: 1 },
  collectionPage: { hasMore: false, limit: 60, returned: 1, total: 1 },
  summary: { candidates: 1, deepAnalyzed: 1, errors: 0, hdr: 0, review: 1, total: 1, workflows: { replace: 1, convert: 0, review: 0, keep: 0 }, decisions: { "replace-source": 1, "source-upgrade-optional": 0, "ready-for-av1": 0, processing: 0, retained: 0, "av1-verified": 0, "verification-pending": 0, "manual-review": 0, "av1-present": 0 }, sourceDispositions: { accepted: 0, "upgrade-optional": 0, "replace-required": 1, invalid: 0 }, codecDispositions: { "already-av1": 0, "ready-for-av1": 0, processing: 0, "verification-pending": 0, verified: 0, preserved: 0, blocked: 1 }, av1Health: { "reference-verified": 0, "reference-failed": 0, "no-anomalies": 0, inspect: 0, "probable-loss": 0, "technical-failure": 0, "not-assessed": 0, "not-av1": 1 }, evidence: { "reference-verified": 0, "measured-retain": 0, "indicative-checked": 0, "legacy-unverified": 0, other: 1 } },
  items: [{
    id: "0123456789abcdef0123",
    collectionId: "abcdef0123456789",
    collectionKind: "movie",
    collectionTitle: "Low",
    collectionSubtitle: "Film",
    auditVersion: "1.1.0",
    path: "/media/Low.mkv",
    name: "Low.mkv",
    sizeBytes: 1_000_000,
    durationSeconds: 120,
    codec: "hevc",
    profile: "Main 10",
    width: 1920,
    height: 1080,
    fps: 23.976,
    bitDepth: 10,
    hdrType: "SDR",
    videoBitrateBps: 1_500_000,
    equivalentH264Bppf: 0.04,
    sourceTier: "Blu-ray",
    audioCodecs: "aac",
    maxAudioChannels: 6,
    subtitleStreams: 1,
    deepAnalyzed: true,
    blockMean: 21.482,
    blurMean: 5.89,
    qualityScore: 58,
    redownloadPriority: 72,
    priorityLabel: "HOOG",
    sourceConfidence: "low",
    recommendation: "Find a better source",
    reasons: "Low normalized bitrate",
    probeError: "",
    workflowLane: "replace",
    decision: { code: "replace-source", label: "Bron vervangen", summary: "Huidige bron is te zwak", nextAction: "Zoek eerst een betere bron", tone: "danger" },
    sourceDisposition: { code: "replace-required", label: "Bron eerst vervangen", summary: "Bron blokkeert verwerking", tone: "danger", reasonCode: "source-confidence-low", reasonLabel: "De bronzekerheid is laag" },
    codecDisposition: { code: "blocked", label: "Codecactie geblokkeerd", summary: "Eerst bron vervangen", tone: "review" },
    av1Health: { status: "not-av1", mode: "not-applicable", label: "Niet van toepassing", summary: "Alleen voor AV1", confidence: "none", risk: 0, reasons: [], cohort: null, cohortSize: 0, densityPercentile: null, metric: null, metricScore: null, evidenceScope: null, sampleCount: null, sampleDurationSeconds: null, streamValidationPassed: null },
    evidence: { kind: "other", label: "Bronbeoordeling", summary: "Nog geen AV1-eindbewijs" },
  }],
  collections: [{ id: "abcdef0123456789", kind: "movie", title: "Low", subtitle: "Film", total: 1, sizeBytes: 1_000_000, hdr: 0, deepAnalyzed: 1, maxPriority: 72, averagePriority: 72, codecs: [{ label: "hevc", count: 1 }], decisions: [{ code: "replace-source", label: "Bron vervangen", tone: "danger", count: 1 }], pilotItems: [] }],
  selectedItem: null,
};

/** Part of the note that says the shown dossier was not chosen by the operator. */
const UNCHOSEN = /Dit is het eerste bestand van deze selectie/;
const chosenTitle: QualityReportFilters = { ...filters, collection: data.collections[0]!.id };

afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState(null, "", "/"); });

describe("QualityAuditWorkspace", () => {
  it("shows matched artwork and original replacement evidence without claiming resolution", () => {
    const item = { ...data.items[0]!, library: { mediaId: 42, posterUrl: "https://image.tmdb.org/t/p/w500/poster.jpg", sourceUpgrade: { status: "detected" as const, requestedAt: "2026-10-10T01:00:00Z", detectedAt: "2026-10-10T02:00:00Z", baselinePath: "/media/original.mkv", baselineSizeBytes: 999, baselineImportedAt: "2026-10-01T01:00:00Z" } } };
    const { container } = render(<QualityAuditWorkspace data={{ ...data, items: [item], selectedItem: item }} error={null} filters={filters} loading={false} loadingMore={false} onFiltersChange={vi.fn()} onSelect={vi.fn()} selectedId={item.id} />);
    expect(container.querySelector(".kw-dossier .ds-poster img")?.getAttribute("src")).toMatch(/^\/api\/artwork\?/);
    fireEvent.click(screen.getByText(/Opvolging bronvervanging/));
    expect(screen.getByText("/media/original.mkv")).toBeInTheDocument();
    expect(screen.getByText(/De zoekstatus alleen bewijst geen geslaagde hercontrole van de nieuwe bestandsversie/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Pogingen en meetbewijs" })).not.toBeInTheDocument();
  });

  it("keeps a later ledger run separate from the source and decision in the older quality scan", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ mediaId: 42, currentRunId: "run-b", attempts: [
      { id: "run-b", current: true, state: "completed", terminalOutcome: "completed", createdAt: "2026-10-18T12:00:00Z", sourceSizeBytes: 2_000_000, outputSizeBytes: 900_000, comparisons: [], validation: null },
    ], page: { offset: 0, total: 1, hasMore: false } }), { headers: { "Content-Type": "application/json" } }));
    const item = { ...data.items[0]!, library: { mediaId: 42, posterUrl: null, sourceUpgrade: null } };
    render(<QualityAuditWorkspace data={{ ...data, items: [item], selectedItem: item }} error={null} filters={filters} loading={false} loadingMore={false} onFiltersChange={vi.fn()} onSelect={vi.fn()} selectedId={item.id} />);
    const scanDossier = screen.getByRole("region", { name: "Gedeeld media- en kwaliteitsdossier" });
    expect(scanDossier).toHaveTextContent("Bron eerst vervangen");
    // The scan dossier names codec and HDR once, in its head line; the shared block does not repeat them.
    expect(scanDossier).not.toHaveTextContent("Codec hevc · HDR SDR");
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Verwerkingsgeschiedenis"));
    const ledger = await screen.findByRole("region", { name: "Pogingen en meetbewijs" });
    await waitFor(()=>expect(fetch).toHaveBeenCalledWith("/api/platform/ledger/42/evidence?offset=0", expect.anything()));
    expect(ledger).toHaveTextContent("run-b");
    const dossier = within(ledger).getByRole("region", { name: "Gedeeld media- en kwaliteitsdossier" });
    expect(dossier).toHaveTextContent("Rapport-IDOnbekend");
    expect(dossier).toHaveTextContent("Codec onbekend");
    expect(dossier).toHaveTextContent("HDR onbekend");
    expect(dossier).toHaveTextContent("BronbesluitOnbekend");
    expect(dossier).toHaveTextContent("Afgerond");
    expect(dossier).not.toHaveTextContent("Bron eerst vervangen");
    expect(dossier).not.toHaveTextContent("Bron vervangen");
  });

  it("opens the device-profile deep link with a complete independent replacement selection", () => {
    window.history.replaceState(null, "", "/quality?view=playback");
    const change = vi.fn();
    render(<QualityAuditWorkspace data={data} error={null} filters={{ ...filters, codec: "av1", search: "previous" }} loading={false} loadingMore={false} onFiltersChange={change} onSelect={vi.fn()} selectedId={null} />);
    expect(screen.getByRole("heading", { name: "HDR10 en HDR10+ · zonder Dolby Vision" })).toBeInTheDocument();
    expect(change).toHaveBeenCalledWith(expect.objectContaining({ playback: "dolby-vision-only", codec: "all", workflow: "all", search: "", collection: null }));
  });

  it("separates evidence coverage from failures and exposes exactly three primary domains", () => {
    render(<QualityAuditWorkspace data={data} error={null} filters={filters} loading={false} loadingMore={false} onFiltersChange={vi.fn()} onSelect={vi.fn()} selectedId={null} />);
    expect(screen.getByRole("navigation", { name: "Kwaliteitsonderdelen" }).querySelectorAll("button")).toHaveLength(3);
    expect(screen.getByText("Scanaantallen en domeindekking").closest("details")).toHaveTextContent(/1 van 1 diep gemeten/);
    expect(screen.getByText(/Aantallen kunnen overlappen/)).toBeInTheDocument();
    expect(screen.queryByText("Direct encodeerbaar")).not.toBeInTheDocument();
  });

  it("groups title collections by evidence-backed urgency before impact and exposes server-backed volume sorting", () => {
    const optional = { ...data.collections[0]!, id: "optional", title: "Groot optioneel seizoen", total: 24, sizeBytes: 24_000_000, maxPriority: 99, decisions: [{ code: "source-upgrade-optional" as const, label: "Bronupgrade aanbevolen", tone: "warning" as const, count: 24 }] };
    const onFiltersChange = vi.fn();
    render(<QualityAuditWorkspace data={{ ...data, collections: [optional, data.collections[0]!], collectionPage: { ...data.collectionPage, returned: 2, total: 2 } }} error={null} filters={{ ...filters, workflow: "all" }} loading={false} loadingMore={false} onFiltersChange={onFiltersChange} onSelect={vi.fn()} selectedId={null} />);
    // De plank: Per titel opens on the shelf; the groups as table headings are in the list.
    fireEvent.click(screen.getByRole("button", { name: "Compacte lijst" }));
    // Regiekamer slice 5: one table, one heading per urgency group (was one region per group).
    const table = screen.getByRole("table", { name: "Kwaliteit per titel" });
    const groups = within(table).getAllByRole("heading", { level: 3 }).map((heading) => heading.closest("th")!);
    expect(groups.map((group) => within(group).getByRole("heading").textContent)).toEqual(["Bronactie vereist", "Aanbevolen verbetering"]);
    expect(groups[0]).toHaveTextContent(/De scan blokkeert verwerking op basis van de getoonde bronreden; een risicoscore alleen bewijst geen afspeelfout/i);
    expect(groups[0]).toHaveTextContent("1 titel · 1 bestand");
    expect(groups[1]).toHaveTextContent("1 titel · 24 bestanden");
    expect(screen.getByRole("heading", { name: "Bronactie vereist" }).compareDocumentPosition(screen.getByRole("heading", { name: "Aanbevolen verbetering" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "Sorteren" }), { target: { value: "files:desc" } });
    expect(onFiltersChange).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "files", direction: "desc" }));
  });

  it("switches between compact titles and posters without changing the selected population", () => {
    const change = vi.fn();
    render(<QualityAuditWorkspace data={data} error={null} filters={filters} loading={false} loadingMore={false} onFiltersChange={change} onSelect={vi.fn()} selectedId={null} />);
    expect(screen.getByRole("navigation", { name: "Kies een kwaliteitsweergave" })).toHaveTextContent("Per titel");
    expect(screen.getByRole("navigation", { name: "Filter op soort media" })).toHaveTextContent("Series");
    expect(screen.getByRole("textbox", { name: "Zoeken" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Sorteren" })).toBeInTheDocument();
    // Hybride v3: the list is the first view; the shelf and the posters are the other two.
    expect(screen.getByRole("button", { name: "Compacte lijst" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Plank" }));
    expect(screen.getByRole("button", { name: "Plank" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Compacte lijst" }));
    expect(screen.getByRole("button", { name: "Compacte lijst" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("table", { name: "Kwaliteit per titel" })).toBeVisible();
    expect(within(screen.getByRole("region", { name: "Films en seizoenen" })).getByText("1 titel")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Posters" }));
    expect(screen.queryByRole("table", { name: "Kwaliteit per titel" })).not.toBeInTheDocument();
    // The poster view keeps its cards under the same group heading.
    const posterGroup = screen.getByRole("region", { name: "Bronactie vereist" });
    expect(within(posterGroup).getByRole("heading", { name: "Bronactie vereist" })).toBeInTheDocument();
    expect(within(posterGroup).getByRole("button", { name: "Open bestanden" })).toBeInTheDocument();
    expect(change).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Compacte lijst" }));
    fireEvent.click(screen.getByRole("button", { name: /^Low/ }));
    expect(change).toHaveBeenLastCalledWith({ ...filters, collection: data.collections[0]!.id });
  });

  it("clears stale domain constraints when returning to source quality", () => {
    const change = vi.fn();
    render(<QualityAuditWorkspace data={data} error={null} filters={{ ...filters, deep: "yes", minPriority: 80, hdr: "HDR10", codec: "av1", playback: "dolby-vision-only", sort: "name", direction: "asc" }} loading={false} loadingMore={false} onFiltersChange={change} onSelect={vi.fn()} selectedId={null} />);
    fireEvent.click(screen.getByRole("button", { name: /Bronkwaliteit/ }));
    expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ deep: "all", minPriority: 0, hdr: "all", codec: "all", playback: "all", workflow: "replace", sort: "priority", direction: "desc" }));
  });

  it("returns the 'all source advice' quick filter to the replace lane its count describes", () => {
    const change = vi.fn();
    render(<QualityAuditWorkspace data={data} error={null} filters={{ ...filters, workflow: "all", sourceReason: "playback-dolby-vision-only" }} loading={false} loadingMore={false} onFiltersChange={change} onSelect={vi.fn()} selectedId={null} />);
    const all = screen.getByRole("button", { name: /Alle bronadviezen \(1\)/ });
    expect(all).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(all);
    expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ workflow: "replace", decision: "all", sourceReason: "all", collection: null }));
  });

  it("keeps the first dossier closed until a title is chosen", () => {
    const props = { data, error: null, filters, loading: false, loadingMore: false, onFiltersChange: vi.fn(), onSelect: vi.fn(), selectedId: null };
    const note = "Geen titel gekozen. Dit is het eerste bestand van deze selectie; kies een titel in de lijst voor een ander dossier.";
    const { rerender } = render(<QualityAuditWorkspace {...props} />);
    expect(screen.queryByText(note)).toBeNull();
    expect(document.querySelector(".kw-dossier")).toBeNull();
    rerender(<QualityAuditWorkspace {...props} filters={{ ...filters, collection: "abcdef0123456789" }} />);
    expect(screen.queryByText(note)).toBeNull();
    expect(screen.queryByText(UNCHOSEN)).toBeNull();
  });

  it("keeps the guarded action out of the list until a file is chosen", () => {
    const props = { data, error: null, filters: { ...filters, sort: "name" as const, direction: "asc" as const }, loading: false, loadingMore: false, onFiltersChange: vi.fn(), onSelect: vi.fn(), selectedId: null };
    const note = "Geen bestand gekozen. Dit is het eerste bestand van deze selectie; kies een bestand in de lijst voor een ander dossier.";
    const { rerender } = render(<QualityAuditWorkspace {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Alle bestanden" }));
    expect(screen.queryByText(note)).toBeNull();
    expect(document.querySelector(".kw-dossier")).toBeNull();
    expect(screen.queryByRole("button", { name: "Zoek betere bron" })).toBeNull();
    // Nobody pressed this row: the dossier beside it is only the first file of the selection.
    const row = () => within(screen.getByRole("table", { name: "Kwaliteit per bestand" })).getByRole("button", { name: /^Low/ });
    expect(row()).toHaveAttribute("aria-pressed", "false");
    rerender(<QualityAuditWorkspace {...props} selectedId={data.items[0]!.id} />);
    expect(screen.queryByText(UNCHOSEN)).toBeNull();
    expect(row()).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Zoek betere bron" })).toBeInTheDocument();
  });

  it("hides stale source collections and dossier results after a filter change", () => {
    const props = { data, error: null, filters, loading: false, loadingMore: false, onFiltersChange: vi.fn(), onSelect: vi.fn(), selectedId: null };
    const { rerender } = render(<QualityAuditWorkspace {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Compacte lijst" }));
    expect(screen.getByRole("table", { name: "Kwaliteit per titel" })).toBeInTheDocument();
    rerender(<QualityAuditWorkspace {...props} filters={chosenTitle} />);
    expect(document.querySelector(".kw-dossier")).not.toBeNull();
    rerender(<QualityAuditWorkspace {...props} dataMatchesFilters={false} />);
    expect(screen.queryByRole("table", { name: "Kwaliteit per titel" })).not.toBeInTheDocument();
    expect(document.querySelector(".kw-dossier")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("De vorige lijst blijft verborgen");
  });

  it("explains the additional evidence needed for uncertain playback without requiring replacement", () => {
    render(<QualityAuditWorkspace data={data} error={null} filters={{ ...filters, playback: "review" }} loading={false} loadingMore={false} onFiltersChange={vi.fn()} onSelect={vi.fn()} selectedId={null} />);
    expect(screen.getByText(/een nieuwe profielanalyse met Dolby Vision-profiel, compatibiliteits-ID en bevestigde basislaag/)).toBeInTheDocument();
    expect(screen.getByText(/Onzeker betekent nog niet dat vervanging nodig is/)).toBeInTheDocument();
  });

  it("opens the complete playback replacement view and separates unknown evidence", () => {
    const change = vi.fn();
    const counts = { "dolby-vision-only": 28, "hdr10-base": 2, review: 3, "not-assessed": 4, "not-dolby-vision": 5 };
    render(<QualityAuditWorkspace data={{ ...data, summary: { ...data.summary, playback: counts } }} error={null} filters={{ ...filters, search: "old", codec: "av1", deep: "yes", mediaKind: "series" }} loading={false} loadingMore={false} onFiltersChange={change} onSelect={vi.fn()} selectedId={null} />);
    fireEvent.click(screen.getByRole("button", { name: /Afspelen op mijn apparaten/ }));
    expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ playback: "dolby-vision-only", search: "", deep: "all", mediaKind: "all", codec: "all", workflow: "all", sourceReason: "all" }));
    expect(screen.getByRole("heading", { name: "HDR10 en HDR10+ · zonder Dolby Vision" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /HDR10-basislaag aanwezig.*2/ })).toBeInTheDocument();
    const compactFilter = screen.getByRole("combobox", { name: "Filter op afspeelcompatibiliteit" });
    expect(within(compactFilter).getByRole("option", { name: "HDR10-basislaag aanwezig · 2" })).toBeInTheDocument();
    expect(within(compactFilter).getByRole("option", { name: "Nog niet beoordeeld · 4" })).toBeInTheDocument();
    fireEvent.change(compactFilter, { target: { value: "review" } });
    expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ playback: "review" }));
    expect(screen.getByText(/4 bestanden missen de profielanalyse/)).toBeInTheDocument();
    expect(screen.getByText(/Laatste scan:.*dagen geleden/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Fallback controleren.*3/ }));
    expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ playback: "review", sourceReason: "all" }));
    fireEvent.click(screen.getByRole("button", { name: /Bronkwaliteit/ }));
    expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ playback: "all" }));
  });

  it("hides previous-query files when playback filters have not loaded and clears playback on reset", () => {
    const change = vi.fn();
    render(<QualityAuditWorkspace data={data} dataMatchesFilters={false} error="offline" filters={{ ...filters, playback: "dolby-vision-only" }} loading={false} loadingMore={false} onFiltersChange={change} onSelect={vi.fn()} selectedId={null} />);
    fireEvent.click(screen.getByRole("button", { name: /Afspelen op mijn apparaten/ }));
    expect(screen.getByText(/Bestanden voor deze selectie zijn nog niet geladen/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Low.mkv/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Volgende" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Filters wissen" }));
    expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ playback: "all" }));
  });

  it("describes all workflows correctly, exposes hidden filters and provides one sorting control", () => {
    const change = vi.fn();
    render(<QualityAuditWorkspace data={data} error={null} filters={{ ...filters, workflow: "all", codec: "av1", hdr: "HDR10" }} loading={false} loadingMore={false} onFiltersChange={change} onSelect={vi.fn()} selectedId={null} />);
    fireEvent.click(screen.getByText("Meer filters"));
    expect(screen.getByRole("combobox", { name: "Bronactie" })).toHaveValue("all");
    expect(screen.getByRole("button", { name: "Codec: AV1 verwijderen" })).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "Sorteren" }), { target: { value: "size:desc" } });
    expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "size", direction: "desc" }));
    fireEvent.click(screen.getByRole("button", { name: /Alle bestanden/ }));
    expect(screen.getAllByRole("combobox", { name: "Sorteren" })).toHaveLength(1);
    fireEvent.change(screen.getByRole("combobox", { name: "Sorteren" }), { target: { value: "quality:asc" } });
    expect(change).toHaveBeenCalledWith(expect.objectContaining({ sort: "quality", direction: "asc" }));
    fireEvent.click(screen.getByRole("button", { name: "Filters wissen" }));
    expect(change).toHaveBeenCalledWith(expect.objectContaining({ workflow: "all", codec: "all", hdr: "all", sourceReason: "all", collection: null }));
  });
  it("shows unassessed legacy playback and provides an explicit Dolby Vision replacement filter", () => {
    const onFiltersChange = vi.fn();
    render(<QualityAuditWorkspace data={{ ...data, selectedItem: data.items[0]! }} error={null} filters={filters} loading={false} loadingMore={false} onFiltersChange={onFiltersChange} onSelect={vi.fn()} selectedId={data.items[0]!.id} />);
    expect(screen.getAllByText("Afspelen nog niet beoordeeld").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByText("Exacte status of reden kiezen"));
    fireEvent.click(screen.getByRole("button", { name: /Vervangen: Dolby Vision zonder HDR10/ }));
    expect(onFiltersChange).toHaveBeenCalledWith(expect.objectContaining({ sourceReason: "playback-dolby-vision-only", workflow: "all", codec: "all" }));
  });
  it("explains measured profile and fallback separately from source risk", () => {
    const item = { ...data.items[0]!, playbackCompatibility: { status: "dolby-vision-only" as const, label: "Vervangen wegens afspelen", summary: "Geen HDR10-basislaag; metadata verwijderen herstelt de kleuren niet.", profile: 5, compatibilityId: 0, baseLayerPresent: 1 } };
    render(<QualityAuditWorkspace data={{ ...data, items: [item], selectedItem: item }} error={null} filters={filters} loading={false} loadingMore={false} onFiltersChange={vi.fn()} onSelect={vi.fn()} selectedId={item.id} />);
    expect(screen.getAllByText("Vervangen wegens afspelen").length).toBeGreaterThan(0);
    expect(screen.getByText(/Dolby Vision-profiel 5 · compatibiliteits-ID 0/)).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Gedeeld media- en kwaliteitsdossier" })).toHaveTextContent(/Afspeelcompatibiliteit\s*Alleen Dolby Vision/);
  });

  it("keeps a proven Dolby Vision-only replacement as the sole primary advice over legacy positive recommendations", () => {
    const incompatible = {
      ...data.items[0]!,
      recommendation: "Geen duidelijke reden om opnieuw te downloaden; waarschijnlijk bruikbaar.",
      reasons: "Lage bitrate, maar geen bevestigde bronfout.",
      playbackCompatibility: { status: "dolby-vision-only" as const, label: "Vervangen wegens afspelen", summary: "Profiel 5 heeft geen HDR10-fallback voor deze apparaten.", profile: 5, compatibilityId: 0, baseLayerPresent: 0 },
    };
    const positivePassport: QualityIntelligenceReport = {
      itemKey: incompatible.id,
      advisoryOnly: true,
      deterministic: { verdict: "transcode", worthTranscoding: true, confidence: "high", summary: "Transcode aanbevolen", rationale: "Geschatte ruimtewinst", evidence: ["Lage bitrate"], risks: [], expectedSavingsLow: 30, expectedSavingsHigh: 40, settingsNotes: "AV1" },
      ai: null,
      aiStale: false,
      ollama: { configured: true, reachable: true, model: "local", modelAvailable: true, error: null },
    };
    const { container } = render(<QualityAuditWorkspace data={{ ...data, items: [incompatible], selectedItem: incompatible }} error={null} filters={filters} intelligence={{ report: positivePassport, corpus: null, reports: null, error: null, loading: false, reportsLoading: false, analyzingItem: false, analyzingCorpus: false, analyzeItem: vi.fn(), analyzeCorpus: vi.fn(), loadReports: vi.fn(), reviewRecommendation: vi.fn(), submitFeedback: vi.fn() }} loading={false} loadingMore={false} onFiltersChange={vi.fn()} onSelect={vi.fn()} selectedId={incompatible.id} />);
    const dossier = container.querySelector(".kw-dossier") as HTMLElement;
    const dossierQueries = within(dossier);
    expect(dossier).toHaveTextContent("Vervangen wegens afspelen");
    expect(dossier).toHaveTextContent("Profiel 5 heeft geen HDR10-fallback");
    expect(dossierQueries.getByRole("button", { name: "Zoek betere bron" })).toBeVisible();
    // The lane recommendation is left out entirely, in the head and in the evidence, so it cannot contradict the proven problem.
    expect(dossier).not.toHaveTextContent("Aanbevolen werkstroom");
    expect(dossier.querySelector(".kw-dossier__kind")).toHaveTextContent(/^Film$/);
    expect(within(dossier).getByRole("region", { name: "Oordeel van de scan" })).toHaveTextContent("Bewezen afspeelprobleem");
    expect(within(dossier).getByRole("region", { name: "Oordeel van de scan" })).toHaveClass("kw-verdict--danger");
    expect(dossierQueries.getByText(/Geen duidelijke reden om opnieuw te downloaden/)).not.toBeVisible();
    const hiddenPositiveAdvice = dossierQueries.getAllByText("Transcode aanbevolen");
    expect(hiddenPositiveAdvice).toHaveLength(2);
    hiddenPositiveAdvice.forEach((element) => expect(element).not.toBeVisible());
    const details = dossierQueries.getByText("Aanvullende bron- en AI-analyse").closest("details");
    expect(details).not.toHaveAttribute("open");
    fireEvent.click(dossierQueries.getByText("Aanvullende bron- en AI-analyse"));
    expect(dossierQueries.getByText(/Geen duidelijke reden om opnieuw te downloaden/)).toBeVisible();
    dossierQueries.getAllByText("Transcode aanbevolen").forEach((element) => expect(element).toBeVisible());
    expect(dossierQueries.getByText(/leidend/)).toBeVisible();
  });

  it("keeps absent playback fields unknown and names the exact profile evidence needed", () => {
    const unknown = { ...data.items[0]!, playbackCompatibility: { status: "not-assessed" as const, label: "Afspelen nog niet beoordeeld", summary: "Geen profielmetadata beschikbaar.", profile: null, compatibilityId: null, baseLayerPresent: null } };
    render(<QualityAuditWorkspace data={{ ...data, items: [unknown], selectedItem: unknown }} error={null} filters={{ ...filters, playback: "not-assessed" }} loading={false} loadingMore={false} onFiltersChange={vi.fn()} onSelect={vi.fn()} selectedId={null} />);
    expect(screen.getByText(/HDR10-basislaag onbekend/)).toBeInTheDocument();
    expect(screen.getByText(/ontbrekende metadata is de compatibiliteit onbekend/)).toBeInTheDocument();
    expect(screen.getByText(/Onzeker betekent nog niet dat vervanging nodig is/)).toBeInTheDocument();
  });
  it("opens the file dossier immediately when arriving with a selected report", () => {
    render(<QualityAuditWorkspace data={{ ...data, selectedItem: data.items[0]! }} error={null} filters={filters} loading={false} loadingMore={false} onFiltersChange={vi.fn()} onSelect={vi.fn()} selectedId={data.items[0]!.id} />);
    // The dossier is headed by the title; the file name stays visible below it.
    expect(screen.getByRole("heading", { name: "Low" })).toBeInTheDocument();
    expect(screen.getByText("Low.mkv")).toBeInTheDocument();
    expect(screen.getByText("Low normalized bitrate")).toBeInTheDocument();
    const dossier = screen.getByRole("region", { name: "Gedeeld media- en kwaliteitsdossier" });
    expect(dossier).toHaveTextContent(/Media-ID\s*Onbekend/);
    // Codec, HDR, resolution and tier stand once, in the facts line of the head; the shared block does not repeat them.
    expect(dossier).not.toHaveTextContent("Codec hevc · HDR SDR");
    expect(document.querySelector(".kw-dossier__facts")).toHaveTextContent("HEVC · 1920×1080 · SDR · 10-bit");
    expect(dossier).toHaveTextContent("Bronbewijs ontbreekt of is onvolledig");
    expect(dossier).toHaveTextContent("Geen omzetting gekoppeld aan deze versie");
  });

  it("shows the transparent ranking and updates filters", () => {
    const onFiltersChange = vi.fn();
    const props = { data, error: null, loading: false, loadingMore: false, onFiltersChange, onSelect: vi.fn(), selectedId: null };
    const { rerender } = render(<QualityAuditWorkspace {...props} filters={filters} />);

    expect(screen.getByRole("heading", { name: "Kwaliteitsstudio" })).toBeInTheDocument();
    fireEvent.click(screen.getByText("Meer filters"));
    expect(screen.getByRole("combobox", { name: "Bronactie" })).toHaveValue("replace");
    fireEvent.click(screen.getByText("Exacte status of reden kiezen"));
    expect(screen.getByRole("heading", { name: "Exacte status of reden kiezen" })).toBeInTheDocument();
    expect(screen.getAllByText(/Opnieuw encoderen kan verloren detail niet herstellen/).length).toBeGreaterThan(0);
    expect(document.querySelector(".kw-dossier")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Low/ }));
    // The click is what chooses the title: the dossier below is only asserted after the real flow.
    expect(onFiltersChange).toHaveBeenLastCalledWith(chosenTitle);
    rerender(<QualityAuditWorkspace {...props} dataMatchesFilters={false} filters={chosenTitle} />);
    expect(screen.queryByText("hoger = meer aandacht nodig")).not.toBeInTheDocument();
    rerender(<QualityAuditWorkspace {...props} filters={chosenTitle} />);
    expect(screen.queryByText(UNCHOSEN)).toBeNull();
    expect(screen.getByRole("button", { name: /^Low/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("hoger = meer aandacht nodig")).toBeInTheDocument();
    expect(screen.getByText("Low normalized bitrate")).toBeInTheDocument();
    expect(screen.getAllByText("De bronzekerheid is laag").length).toBeGreaterThan(0);
    expect(screen.getAllByText("source-confidence-low").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Bronbewijs ontbreekt of is onvolledig/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Het is geen bewezen afspeelfout/)).toBeInTheDocument();
    expect(screen.getByText(/Aan de krappe kant, maar inhoud en bron blijven bepalend/)).toBeInTheDocument();
    expect(screen.getByText(/sterke aanwijzing voor blokvorming; geen opvallende onscherpte/)).toBeInTheDocument();
    expect(screen.getByText(/Technische waarden: blokvorming 21,482 · onscherpte 5,89/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Series" }));
    expect(onFiltersChange).toHaveBeenCalledWith(expect.objectContaining({ mediaKind: "series", collection: null }));

    fireEvent.click(screen.getByText("Meer filters"));
    fireEvent.change(screen.getByRole("combobox", { name: "Bronactie" }), { target: { value: "convert" } });
    expect(onFiltersChange).toHaveBeenCalledWith(expect.objectContaining({ workflow: "convert", minPriority: 0 }));
  });

  it("explains how to generate the first report", () => {
    render(<QualityAuditWorkspace data={{ ...data, available: false, items: [], selectedItem: null, summary: { candidates: 0, deepAnalyzed: 0, errors: 0, hdr: 0, review: 0, total: 0, workflows: { replace: 0, convert: 0, review: 0, keep: 0 }, decisions: { "replace-source": 0, "source-upgrade-optional": 0, "ready-for-av1": 0, processing: 0, retained: 0, "av1-verified": 0, "verification-pending": 0, "manual-review": 0, "av1-present": 0 }, sourceDispositions: { accepted: 0, "upgrade-optional": 0, "replace-required": 0, invalid: 0 }, codecDispositions: { "already-av1": 0, "ready-for-av1": 0, processing: 0, "verification-pending": 0, verified: 0, preserved: 0, blocked: 0 }, av1Health: { "reference-verified": 0, "reference-failed": 0, "no-anomalies": 0, inspect: 0, "probable-loss": 0, "technical-failure": 0, "not-assessed": 0, "not-av1": 0 }, evidence: { "reference-verified": 0, "measured-retain": 0, "indicative-checked": 0, "legacy-unverified": 0, other: 0 } } }} error={null} filters={filters} loading={false} loadingMore={false} onFiltersChange={vi.fn()} onSelect={vi.fn()} selectedId={null} />);
    expect(screen.getByText("Er is nog geen bibliotheekscan uitgevoerd")).toBeInTheDocument();
    expect(screen.getByText(/run-library-audit\.ps1/)).toBeInTheDocument();
  });

  it("makes clear that a flagged existing AV1 is a source action, not a new transcode", () => {
    const av1Item = {
      ...data.items[0]!,
      codec: "av1",
      decision: { code: "replace-source" as const, label: "Betere AV1-versie zoeken", summary: "Al AV1; bronkwaliteit vraagt aandacht", nextAction: "Zoek betere bron", tone: "danger" as const },
      sourceDisposition: { code: "replace-required" as const, label: "AV1-versie vanuit betere bron nodig", summary: "Bronkwaliteit vraagt aandacht", tone: "danger" as const, reasonCode: "source-risk-60-plus", reasonLabel: "Bronrisico 88/100 overschrijdt de vervangingsgrens 60" },
      codecDisposition: { code: "already-av1" as const, label: "AV1 aanwezig", summary: "Geen codecconversie nodig", tone: "calm" as const },
      av1Health: { status: "inspect" as const, mode: "no-reference" as const, label: "Visuele controle aanbevolen", summary: "Enkele signalen verdienen controle", confidence: "medium" as const, risk: 55, reasons: ["Mogelijke blokvorming in steekproeven"], cohort: "1080p · SDR · 10-bit", cohortSize: 120, densityPercentile: 7.5, metric: null, metricScore: null, evidenceScope: null, sampleCount: null, sampleDurationSeconds: null, streamValidationPassed: null },
    };
    const av1Data: QualityReportWorkspace = {
      ...data,
      items: [av1Item],
      summary: { ...data.summary, codecDispositions: { ...data.summary.codecDispositions, "already-av1": 1, blocked: 0 }, av1Health: { ...data.summary.av1Health, "not-av1": 0, inspect: 1 } },
    };
    const onFiltersChange = vi.fn();
    const props = { data: av1Data, error: null, loading: false, loadingMore: false, onFiltersChange, onSelect: vi.fn(), selectedId: null };
    const { rerender } = render(<QualityAuditWorkspace {...props} filters={filters} />);

    expect(document.querySelector(".kw-dossier")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Low/ }));
    expect(onFiltersChange).toHaveBeenLastCalledWith(chosenTitle);
    rerender(<QualityAuditWorkspace {...props} dataMatchesFilters={false} filters={chosenTitle} />);
    expect(screen.queryByRole("region", { name: "Oordeel van de scan" })).not.toBeInTheDocument();
    rerender(<QualityAuditWorkspace {...props} filters={chosenTitle} />);
    expect(screen.queryByText(UNCHOSEN)).toBeNull();
    // One verdict says it once: the operator sees, without opening anything, that the existing AV1 is not re-encoded
    // and which signal put it in the source workflow. The second "Uitleg bestaande AV1" box is gone.
    const dossier = document.querySelector(".kw-dossier") as HTMLElement;
    expect(within(dossier).getAllByRole("region", { name: "Oordeel van de scan" })).toHaveLength(1);
    expect(screen.queryByRole("region", { name: "Uitleg bestaande AV1" })).not.toBeInTheDocument();
    const verdict = within(dossier).getByRole("region", { name: "Oordeel van de scan" });
    const safeguards = within(verdict).getByRole("list", { name: "Waarborgen" });
    const av1Safeguard = within(safeguards).getByText("Al AV1: niet opnieuw transcoderen");
    expect(av1Safeguard).toBeVisible();
    expect(av1Safeguard.closest("details")).toBeNull();
    expect(within(verdict).getByText("Bronrisico 88/100 overschrijdt de vervangingsgrens 60.").closest("details")).toBeNull();
    expect(within(dossier).getAllByText(/niet opnieuw transcoderen/i)).toHaveLength(1);
    // The longer wording stays available behind Uitleg.
    const more = within(verdict).getByText("Uitleg").closest("details")!;
    expect(more).not.toHaveAttribute("open");
    expect(more).toHaveTextContent("Het huidige bestand blijft intact tot er een aantoonbaar betere bron beschikbaar is.");
    expect(screen.getAllByText("AV1 aanwezig").length).toBeGreaterThan(0);
    // The facts do not restate the safeguard; the full source and codec wording stays in the two-axis evidence card.
    expect(dossier.querySelector(".kw-facts")).not.toHaveTextContent("Geen codecconversie nodig");
    expect(dossier.querySelector(".kw-facts")).not.toHaveTextContent("Bronkwaliteit vraagt aandacht");
    const axes = within(dossier).getByRole("region", { name: "Onafhankelijke bron- en codecbeslissing" });
    expect(axes).toHaveTextContent("Geen codecconversie nodig");
    expect(axes).toHaveTextContent("Bronkwaliteit vraagt aandacht");
    expect(screen.getByRole("region", { name: "AV1-gezondheidsrapport" })).toHaveTextContent("Zonder originele bron");
  });

  it("offers a scalable AV1 health overview with explicit evidence levels", () => {
    const onFiltersChange = vi.fn();
    const av1Item = { ...data.items[0]!, codec: "av1", av1Health: { status: "no-anomalies" as const, mode: "no-reference" as const, label: "Geen afwijkingen gevonden", summary: "Geen kwaliteitsgarantie zonder bron", confidence: "medium" as const, risk: 5, reasons: ["Geen opvallende afwijkingen"], cohort: "1080p · SDR · 10-bit", cohortSize: 42, densityPercentile: 44, metric: null, metricScore: null, evidenceScope: null, sampleCount: null, sampleDurationSeconds: null, streamValidationPassed: null } };
    const av1Data = { ...data, items: [av1Item], summary: { ...data.summary, av1Health: { ...data.summary.av1Health, "not-av1": 0, "no-anomalies": 1 } } };
    render(<QualityAuditWorkspace data={av1Data} error={null} filters={filters} loading={false} loadingMore={false} onFiltersChange={onFiltersChange} onSelect={vi.fn()} selectedId={null} />);

    fireEvent.click(screen.getByRole("button", { name: /AV1-verificatie/ }));
    expect(screen.getByRole("heading", { name: "AV1-gezondheid" })).toBeInTheDocument();
    expect(screen.getByText(/Met bron:/)).toBeInTheDocument();
    expect(screen.getByText(/Zonder bron:/)).toBeInTheDocument();
    expect(screen.getAllByText("Geen afwijkingen gevonden").length).toBeGreaterThan(0);
    expect(onFiltersChange).toHaveBeenCalledWith(expect.objectContaining({ codec: "av1", av1Health: "all", workflow: "all" }));
  });

  it("builds a bounded pilot from a full collection and hands its report ids to processing", () => {
    const onOpenProcessing = vi.fn();
    const convertItem = { ...data.items[0]!, workflowLane: "convert" as const, redownloadPriority: 8, decision: { code: "ready-for-av1" as const, label: "Klaar voor automatische Tdarr-analyse", summary: "Broncontrole geslaagd", nextAction: "Wordt automatisch aangeboden", tone: "ready" as const }, sourceDisposition: { code: "accepted" as const, label: "Bron aanvaard", summary: "Geen bronalarm", tone: "calm" as const }, codecDisposition: { code: "ready-for-av1" as const, label: "Klaar voor AV1-analyse", summary: "Tdarr mag analyseren", tone: "ready" as const } };
    const convertData: QualityReportWorkspace = {
      ...data,
      items: [convertItem],
      collections: [{ ...data.collections[0]!, maxPriority: 8, averagePriority: 8, decisions: [{ code: "ready-for-av1", label: "Klaar voor automatische Tdarr-analyse", tone: "ready", count: 1 }], pilotItems: [{ id: convertItem.id, name: convertItem.name, codec: convertItem.codec, hdrType: convertItem.hdrType, sourceTier: convertItem.sourceTier, sizeBytes: convertItem.sizeBytes }] }],
      summary: { ...data.summary, workflows: { replace: 0, convert: 1, review: 0, keep: 0 }, decisions: { ...data.summary.decisions, "replace-source": 0, "ready-for-av1": 1 } },
    };
    render(<QualityAuditWorkspace data={convertData} error={null} filters={{ ...filters, workflow: "convert" }} loading={false} loadingMore={false} onFiltersChange={vi.fn()} onOpenProcessing={onOpenProcessing} onSelect={vi.fn()} selectedId={null} />);

    expect(screen.getByText(/voeg één bestand toe vanuit het dossier van dat bestand/)).toBeInTheDocument();
    // A sample of a whole title is added from the list (the shelf offers the file's own toggle in its dossier).
    fireEvent.click(screen.getByRole("button", { name: "Compacte lijst" }));
    fireEvent.click(screen.getByRole("button", { name: "Voeg staal toe" }));
    expect(screen.getByText("1/10 gekozen")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Controleer in Verwerking/ }));
    expect(onOpenProcessing).toHaveBeenCalledWith([convertItem.id]);
  });

  it("lets an operator accept an Ollama policy recommendation without applying it automatically", () => {
    const recommendation: QualityRecommendation = {
      key: "a".repeat(64), category: "measurement", title: "Meer HDR-pilots", rationale: "Nog weinig meetdata.",
      evidence: "Twee HDR-uitkomsten", confidence: "medium", proposedChange: "Voer tien HDR-pilots uit.", minimumSampleSize: 10, review: null,
    };
    const ollama = { configured: true, reachable: true, model: "qwen3.5:9b", modelAvailable: true, error: null };
    const corpus: QualityCorpusReport = {
      counts: { assessed: 1, nonAv1: 1, reacquireReview: 0, generated: 1, feedback: 0, useful: 0, needsAdjustment: 0 },
      cohorts: [], fingerprint: "f".repeat(64), analysis: { model: "qwen3.5:9b", sampleCount: 2, summary: "Meer bewijs verzamelen.", suggestions: [recommendation], generatedAt: "2026-08-26T20:00:00.000Z" }, ollama, safety: "Adviserend",
    };
    const reports: QualityReportsModule = {
      summary: { itemReports: 1, feedback: 0, pendingRecommendations: 1, acceptedRecommendations: 0, rejectedRecommendations: 0 },
      recommendations: [recommendation], reviewHistory: [], recentReports: [], model: "qwen3.5:9b", ollama, safety: "Adviserend",
    };
    const reviewRecommendation = vi.fn(async () => undefined);
    render(<QualityAuditWorkspace data={data} error={null} filters={filters} loading={false} loadingMore={false} onFiltersChange={vi.fn()} onSelect={vi.fn()} selectedId={null} intelligence={{ report: null, corpus, reports, error: null, loading: false, reportsLoading: false, analyzingItem: false, analyzingCorpus: false, analyzeItem: async () => undefined, analyzeCorpus: async () => undefined, loadReports: async () => undefined, submitFeedback: async () => undefined, reviewRecommendation }} />);

    fireEvent.click(screen.getByText("Adviserende AI-rapporten"));
    fireEvent.click(screen.getByRole("button", { name: /AI-rapporten/ }));
    expect(screen.getByRole("heading", { name: "Ollama-rapporten" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Accepteren" }));
    expect(reviewRecommendation).toHaveBeenCalledWith(recommendation.key, { decision: "accepted", note: undefined });
  });

  it("has no serious or critical accessibility violations in the review flow", async () => {
    render(<QualityAuditWorkspace data={data} error={null} filters={filters} loading={false} loadingMore={false} onFiltersChange={vi.fn()} onSelect={vi.fn()} selectedId={null} />);
    const results = await axe.run(document.body, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations.filter((violation) => violation.impact === "critical" || violation.impact === "serious")).toEqual([]);
  });

  describe("Regiekamer layout", () => {
    const base = { data, error: null, filters, loading: false, loadingMore: false, onFiltersChange: vi.fn(), onSelect: vi.fn(), selectedId: null };
    /** A window as wide as the given breakpoints: a phone matches both, a tablet only the 1180 px one. */
    const widthOf = (queries: string[]) => () => vi.stubGlobal("matchMedia", (query: string) => ({ matches: queries.includes(query), media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    // The phone and tablet widths; the dossier opens in place at both (De plank).
    const narrow = widthOf(["(max-width: 1180px)", "(max-width: 780px)"]);
    const tablet = widthOf(["(max-width: 1180px)"]);
    /** A screen that starts wide and can be resized: returns the switch to (or from) the narrow layout. */
    const resizable = () => {
      let matches = false;
      const listeners = new Set<() => void>();
      vi.stubGlobal("matchMedia", (query: string) => ({ get matches() { return matches; }, media: query, addEventListener: (_type: string, listener: () => void) => { listeners.add(listener); }, removeEventListener: (_type: string, listener: () => void) => { listeners.delete(listener); } }));
      return (next: boolean) => { matches = next; act(() => { listeners.forEach((listener) => listener()); }); };
    };
    afterEach(() => { vi.unstubAllGlobals(); });

    it("shows the dossier in the block after the list and marks no row that the operator did not choose", () => {
      const { rerender } = render(<QualityAuditWorkspace {...base} />);
      fireEvent.click(screen.getByRole("button", { name: "Compacte lijst" }));
      const list = screen.getByRole("region", { name: "Films en seizoenen" });
      const row = within(list).getByRole("button", { name: /^Low/ });
      expect(row).toHaveAttribute("aria-pressed", "false");
      expect(screen.queryByRole("complementary")).toBeNull();
      fireEvent.click(row);
      rerender(<QualityAuditWorkspace {...base} filters={chosenTitle} />);
      // De plank: the block under the list, never a drawer or a column beside the page.
      const dossier = screen.getByRole("region", { name: "Dossier" });
      expect(screen.queryByRole("complementary")).toBeNull();
      expect(list.compareDocumentPosition(dossier) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(within(dossier).getByRole("heading", { name: "Low" })).toBeInTheDocument();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(within(list).getByRole("button", { name: /^Low/ })).toHaveAttribute("aria-pressed", "true");
    });

    it("reopens decisions after switching to another view on the same route", () => {
      const { rerender } = render(<QualityAuditWorkspace {...base} focusDecisions sectionRequest={1} />);
      fireEvent.click(screen.getByRole("button", { name: /AV1-verificatie/ }));
      expect(screen.getByRole("heading", { name: "AV1-gezondheid" })).toBeVisible();
      rerender(<QualityAuditWorkspace {...base} focusDecisions sectionRequest={2} />);
      expect(screen.getByRole("table", { name: "Kwaliteit per titel" })).toBeVisible();
    });

    it("distinguishes live decisions from the scan and leaves unknown counts unknown", () => {
      const { rerender } = render(<QualityAuditWorkspace {...base} focusDecisions decisionCount={null} analysisCount={7} />);
      expect(screen.getByText("— open beslissingen")).toHaveTextContent("7 in analyse");
      expect(screen.getByText(/De teller volgt de live beoordeling/)).toBeInTheDocument();
      rerender(<QualityAuditWorkspace {...base} decisionCount={0} />);
      expect(screen.getByText("Geen open beslissingen")).toBeInTheDocument();
      expect(screen.getByRole("table", { name: "Kwaliteit per titel" })).toBeInTheDocument();
    });

    it("splits the open decisions into what you decide, each part a filter on that decision", () => {
      const onFiltersChange = vi.fn();
      render(<QualityAuditWorkspace {...base} onFiltersChange={onFiltersChange} decisionCount={6938} liveDecisions={{ "replace-source": 4665, "source-upgrade-optional": 1909, "manual-review": 364, "av1-present": 22491 }} />);
      expect(screen.getByText("6.938 open beslissingen", { exact: false })).toBeInTheDocument();
      const split = document.querySelector(".kw-split")!;
      expect(split).toHaveTextContent("4.665 bron vervangen · 1.909 upgrade aanbevolen · 364 handmatig controleren");
      expect(split.closest(".ds-reveal-row")).toBeNull();
      fireEvent.click(within(split as HTMLElement).getByRole("button", { name: "1.909 upgrade aanbevolen" }));
      expect(onFiltersChange).toHaveBeenLastCalledWith(expect.objectContaining({ decision: "source-upgrade-optional", workflow: "replace", collection: null }));
    });

    it("leaves the split out when its parts do not add up to the count", () => {
      render(<QualityAuditWorkspace {...base} decisionCount={8437} liveDecisions={{ "replace-source": 4665, "source-upgrade-optional": 1909, "manual-review": 364 }} />);
      expect(document.querySelector(".kw-split")).toBeNull();
    });

    it("filters on a decision from a title's tag in the list and from the poster cards", () => {
      const onFiltersChange = vi.fn();
      render(<QualityAuditWorkspace {...base} onFiltersChange={onFiltersChange} />);
      fireEvent.click(within(screen.getByRole("table", { name: "Kwaliteit per titel" })).getByRole("button", { name: "Bron vervangen" }));
      expect(onFiltersChange).toHaveBeenLastCalledWith(expect.objectContaining({ decision: "replace-source", sourceReason: "all", collection: null }));
      fireEvent.click(screen.getByRole("button", { name: "Posters" }));
      const card = document.querySelector(".quality-collection-card")!;
      expect(card.querySelector(".kw-next .ds-tag--danger")).toHaveTextContent("Bron vervangen");
      expect(card.querySelector(".quality-decision-badge")).toBeNull();
      fireEvent.click(within(card as HTMLElement).getByRole("button", { name: "Bron vervangen" }));
      expect(onFiltersChange).toHaveBeenCalledTimes(2);
    });

    it("marks the chosen title in the poster view the way the list does", () => {
      const { rerender } = render(<QualityAuditWorkspace {...base} />);
      fireEvent.click(screen.getByRole("button", { name: "Posters" }));
      expect(screen.getByRole("button", { name: "Open bestanden" })).toHaveAttribute("aria-pressed", "false");
      rerender(<QualityAuditWorkspace {...base} filters={chosenTitle} />);
      expect(screen.getByRole("button", { name: "Open bestanden" })).toHaveAttribute("aria-pressed", "true");
    });

    it("keeps the chosen title and the way to clear it on screen when that title is not among the loaded ones", () => {
      const onFiltersChange = vi.fn();
      const elsewhere = { ...filters, collection: "0000000000000000", sort: "name" as const };
      const { unmount } = render(<QualityAuditWorkspace {...base} filters={elsewhere} onFiltersChange={onFiltersChange} />);
      const active = screen.getByRole("region", { name: "Actieve collectie" });
      // Neither the loaded titles nor the shown file belong to the chosen id: no name is guessed.
      expect(active).toHaveTextContent("Gekozen titel");
      expect(active).not.toHaveTextContent("Low");
      fireEvent.click(within(active).getByRole("button", { name: "Toon alle collecties" }));
      expect(onFiltersChange).toHaveBeenCalledTimes(1);
      expect(onFiltersChange).toHaveBeenLastCalledWith({ ...elsewhere, collection: null });
      unmount();
      // The files of the chosen title are loaded, the title itself fell off the list: name it after its file.
      render(<QualityAuditWorkspace {...base} data={{ ...data, collections: [], collectionPage: { ...data.collectionPage, returned: 0, total: 0 } }} filters={chosenTitle} />);
      expect(screen.getByRole("region", { name: "Actieve collectie" })).toHaveTextContent("Low");
      expect(within(screen.getByRole("region", { name: "Actieve collectie" })).getByRole("button", { name: "Toon alle collecties" })).toBeInTheDocument();
    });

    it("shows a failed load of the chosen title in the dossier slot with a retry, announced once", () => {
      const onRetry = vi.fn();
      const { rerender } = render(<QualityAuditWorkspace {...base} onRetry={onRetry} />);
      fireEvent.click(screen.getByRole("button", { name: /^Low/ }));
      rerender(<QualityAuditWorkspace {...base} dataMatchesFilters={false} error="HTTP 503" filters={chosenTitle} onRetry={onRetry} />);
      const side = screen.getByRole("region", { name: "Dossier" });
      expect(side).toHaveTextContent("Dossier laden mislukt: HTTP 503");
      expect(side).not.toHaveTextContent("Dossier van deze titel laden");
      expect(screen.queryByText("Dossier van deze titel laden…")).toBeNull();
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      expect(within(side).queryByRole("alert")).toBeNull();
      fireEvent.click(within(side).getByRole("button", { name: "Opnieuw" }));
      expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it("shows a failed load of the chosen title in the block on a phone too, where the page stays live", () => {
      narrow();
      const onRetry = vi.fn();
      const { rerender } = render(<QualityAuditWorkspace {...base} onRetry={onRetry} />);
      fireEvent.click(screen.getByRole("button", { name: /^Low/ }));
      rerender(<QualityAuditWorkspace {...base} dataMatchesFilters={false} error="HTTP 503" filters={chosenTitle} onRetry={onRetry} />);
      // De plank: no drawer, so the alert above the list is not inert and announces the error once.
      expect(screen.queryByRole("dialog")).toBeNull();
      const drawer = screen.getByRole("region", { name: "Dossier" });
      expect(drawer).toHaveTextContent("Dossier laden mislukt: HTTP 503");
      expect(drawer).not.toHaveTextContent("Dossier van deze titel laden");
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      fireEvent.click(within(drawer).getByRole("button", { name: "Opnieuw" }));
      expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it("announces a failed refresh once in the playback view", () => {
      render(<QualityAuditWorkspace {...base} error="HTTP 503" filters={{ ...filters, playback: "dolby-vision-only" }} />);
      expect(screen.getByRole("heading", { name: "HDR10 en HDR10+ · zonder Dolby Vision" })).toBeInTheDocument();
      expect(screen.getByText(/De eerder geladen scan blijft zichtbaar/)).toBeInTheDocument();
      expect(screen.getAllByRole("alert")).toHaveLength(1);
    });

    it("keeps the caveat of the AV1 health and the reasons of both decisions readable without opening anything", () => {
      const av1 = { ...data.items[0]!, codec: "av1", av1Health: { ...data.items[0]!.av1Health, status: "no-anomalies" as const, mode: "no-reference" as const, label: "Geen afwijkingen gevonden", summary: "Geen kwaliteitsgarantie zonder bron" } };
      render(<QualityAuditWorkspace {...base} filters={chosenTitle} data={{ ...data, items: [av1] }} />);
      const facts = document.querySelector(".kw-facts") as HTMLElement;
      // The source reason is the why of the verdict, readable there without opening anything; the facts do not repeat it.
      const why = document.querySelector(".kw-verdict__why") as HTMLElement;
      expect(why).toHaveTextContent("De bronzekerheid is laag.");
      expect(why.closest("details")).toBeNull();
      expect(why).toBeVisible();
      expect(facts).toHaveTextContent("BronbesluitBron eerst vervangenBron blokkeert verwerking");
      expect(facts).toHaveTextContent("CodecactieCodecactie geblokkeerdEerst bron vervangen");
      expect(facts).toHaveTextContent("AV1-gezondheidGeen afwijkingen gevondenGeen kwaliteitsgarantie zonder bron");
      for (const summary of ["Bron blokkeert verwerking", "Eerst bron vervangen", "Geen kwaliteitsgarantie zonder bron"]) {
        const element = within(facts).getByText(summary);
        expect(element.closest("details")).toBeNull();
        expect(element).toBeVisible();
      }
    });

    it("gives the Dolby Vision chip no number when the scan has no reason counts, and a real zero when it has", () => {
      const onFiltersChange = vi.fn();
      const { unmount } = render(<QualityAuditWorkspace {...base} />);
      expect(screen.getByRole("button", { name: "Dolby Vision zonder HDR10" })).toBeInTheDocument();
      unmount();
      render(<QualityAuditWorkspace {...base} data={{ ...data, summary: { ...data.summary, sourceReasons: [] } }} onFiltersChange={onFiltersChange} />);
      fireEvent.click(screen.getByRole("button", { name: "Dolby Vision zonder HDR10 (0)" }));
      expect(onFiltersChange).toHaveBeenLastCalledWith({ ...filters, sourceReason: "playback-dolby-vision-only", workflow: "all", decision: "all", collection: null });
    });

    it("points to the list, not to a side, when there is no file to show", () => {
      render(<QualityAuditWorkspace {...base} filters={chosenTitle} data={{ ...data, items: [], page: { ...data.page, returned: 0, total: 0 } }} />);
      expect(screen.getByText("Kies een titel of bestand in de lijst om het advies en de onderliggende signalen te bekijken.")).toBeInTheDocument();
    });

    it("does not open the drawer on a file nobody chose when the screen becomes narrow", () => {
      const resize = resizable();
      const { rerender } = render(<QualityAuditWorkspace {...base} />);
      fireEvent.click(screen.getByRole("button", { name: /^Low/ }));
      // The operator cleared the title again on the wide screen; the shown file is the unchosen first one.
      rerender(<QualityAuditWorkspace {...base} />);
      expect(document.querySelector(".kw-dossier")).toBeNull();
      resize(true);
      // No "Tik op een titel" sentence: what a row does is self-evident (Afwerking slice 3, as Bibliotheek in slice 2).
      expect(screen.queryByText(/^Tik op een/)).not.toBeInTheDocument();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(document.querySelector(".kw-dossier")).toBeNull();
    });

    it("puts the verdict, the blocking note and the guarded action above every disclosure", () => {
      render(<QualityAuditWorkspace {...base} filters={chosenTitle} />);
      const dossier = document.querySelector(".kw-dossier") as HTMLElement;
      const verdict = within(dossier).getByRole("region", { name: "Oordeel van de scan" });
      expect(verdict).toHaveClass("kw-verdict--danger");
      expect(within(dossier).getAllByRole("region", { name: "Oordeel van de scan" })).toHaveLength(1);
      expect(verdict).toHaveTextContent("Status in de laatste scan");
      // Title, one sentence of why (the concrete source reason) and the next step as one line.
      expect(verdict.querySelector(".kw-verdict__title")).toHaveTextContent(/^Bron vervangen$/);
      expect(verdict.querySelector(".kw-verdict__why")).toHaveTextContent(/^De bronzekerheid is laag\.$/);
      expect(verdict).toHaveTextContent("Volgende stap: Zoek eerst een betere bron");
      expect(verdict.closest("details")).toBeNull();
      // Each safety statement once, as a short visible tag; the long wording sits behind Uitleg.
      const safeguards = within(verdict).getByRole("list", { name: "Waarborgen" });
      expect(within(safeguards).getAllByRole("listitem").map((tag) => tag.textContent)).toEqual(["Risicosignaal, geen bewezen afspeelfout", "Verwerking geblokkeerd tot bronbeoordeling"]);
      const note = within(safeguards).getByText("Verwerking geblokkeerd tot bronbeoordeling");
      expect(note.closest("details")).toBeNull();
      const more = within(verdict).getByText("Uitleg").closest("details")!;
      expect(more).not.toHaveAttribute("open");
      expect(within(more).getByText(/De bestaande broncontrole blijft verwerking blokkeren/)).not.toBeVisible();
      expect(more).toHaveTextContent("Huidige bron is te zwak");
      // No separate note paragraph and no second box repeat the verdict.
      expect(dossier.querySelector(".quality-evidence-note")).toBeNull();
      const action = within(dossier).getByRole("button", { name: "Zoek betere bron" });
      expect(action.closest("details")).toBeNull();
      const firstDisclosure = [...dossier.querySelectorAll("details")].find((element) => !verdict.contains(element))!;
      for (const element of [verdict, note, action]) expect(element.compareDocumentPosition(firstDisclosure) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // The source and codec verdicts and the unknown playback state stay readable without opening anything.
      const facts = dossier.querySelector(".kw-facts") as HTMLElement;
      expect(facts.closest("details")).toBeNull();
      // The source reason is the verdict's why; the facts keep the decision and its summary, not the reason again.
      expect(facts).toHaveTextContent("BronbesluitBron eerst vervangenBron blokkeert verwerking");
      expect(within(dossier).getAllByText(/De bronzekerheid is laag/).filter((element) => !element.closest("details"))).toHaveLength(1);
      expect(facts).toHaveTextContent("CodecactieCodecactie geblokkeerd");
      expect(facts).toHaveTextContent("AfspelenAfspelen nog niet beoordeeld");
      expect(within(dossier).getByText("Technisch bewijs en metingen").closest("details")).not.toHaveAttribute("open");
    });

    it("shows the path of the file stopped at the decision, and no path after an analysis error", () => {
      const { unmount } = render(<QualityAuditWorkspace {...base} filters={chosenTitle} />);
      const path = screen.getByRole("list", { name: "Weg van dit bestand" });
      // A stopped file ends at its decision: no conversion steps that read as still reachable.
      expect(within(path).getAllByRole("listitem").map((step) => step.textContent)).toEqual(["Gecontroleerd klaar", "Besluit gestopt Bron vervangen"]);
      unmount();
      const broken = { ...data.items[0]!, probeError: "ffprobe kon het bestand niet lezen" };
      render(<QualityAuditWorkspace {...base} filters={chosenTitle} data={{ ...data, items: [broken] }} />);
      expect(screen.queryByRole("list", { name: "Weg van dit bestand" })).not.toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent("Analysefout: ffprobe kon het bestand niet lezen");
    });

    it("names type, source and facts in the dossier only when the scan has them", () => {
      const linked = { ...data.items[0]!, library: { mediaId: 7, posterUrl: null, sourceUpgrade: null }, path: "/media/Show/Season 02/Show.S02E05.mkv", name: "Show.S02E05.mkv", collectionTitle: "Show", collectionKind: "series-season" as const, collectionSubtitle: "Seizoen 2" };
      const { container, unmount } = render(<QualityAuditWorkspace {...base} filters={chosenTitle} data={{ ...data, items: [linked] }} />);
      const dossier = container.querySelector(".kw-dossier") as HTMLElement;
      expect(within(dossier).getByRole("heading", { level: 2 })).toHaveTextContent("Show · S02E05");
      expect(dossier.querySelector(".kw-dossier__kind")).toHaveTextContent("Seizoen · Seizoen 2 · Sonarr · Bronactie");
      expect(dossier.querySelector(".kw-dossier__facts")).toHaveTextContent("HEVC · 1920×1080 · SDR · 10-bit");
      expect(dossier.querySelector(".ds-poster")).toBeNull();
      unmount();
      render(<QualityAuditWorkspace {...base} filters={chosenTitle} />);
      expect(document.querySelector(".kw-dossier__kind")).toHaveTextContent(/^Film · Bronactie$/);
    });

    it("keeps the title list in place while only the chosen title loads, and hides it for any other filter change", () => {
      const second = { ...data.collections[0]!, id: "fedcba9876543210", title: "Other" };
      const twoTitles = { ...data, collections: [data.collections[0]!, second], collectionPage: { ...data.collectionPage, returned: 2, total: 2 } };
      let current = filters;
      const onFiltersChange = vi.fn((next: QualityReportFilters) => { current = next; });
      const { rerender } = render(<QualityAuditWorkspace {...base} data={twoTitles} onFiltersChange={onFiltersChange} />);
      fireEvent.click(screen.getByRole("button", { name: /^Other/ }));
      expect(onFiltersChange).toHaveBeenLastCalledWith({ ...filters, collection: second.id });
      rerender(<QualityAuditWorkspace {...base} data={twoTitles} dataMatchesFilters={false} filters={current} onFiltersChange={onFiltersChange} />);
      expect(screen.getByRole("button", { name: /^Other/ })).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("status")).toHaveTextContent("Dossier van deze titel laden…");
      // The dossier of the previous selection is never shown for the new one.
      expect(document.querySelector(".kw-dossier")).toBeNull();
      rerender(<QualityAuditWorkspace {...base} data={twoTitles} dataMatchesFilters={false} filters={{ ...current, codec: "av1" }} onFiltersChange={onFiltersChange} />);
      expect(screen.queryByRole("group", { name: /^Bronactie vereist/ })).not.toBeInTheDocument();
      expect(screen.getByRole("status")).toHaveTextContent("De vorige lijst blijft verborgen");
      rerender(<QualityAuditWorkspace {...base} data={twoTitles} dataMatchesFilters={false} filters={current} onFiltersChange={onFiltersChange} />);
      expect(screen.queryByRole("group", { name: /^Bronactie vereist/ })).not.toBeInTheDocument();
    });

    it("offers the files of a chosen title and selects through the existing callback", () => {
      const other = { ...data.items[0]!, id: "ffffffffffffffffffff", path: "/media/Low (alt).mkv", name: "Low (alt).mkv", codec: "h264" };
      const onSelect = vi.fn();
      const onPageChange = vi.fn();
      render(<QualityAuditWorkspace {...base} data={{ ...data, items: [data.items[0]!, other], page: { hasMore: true, limit: 2, offset: 0, returned: 2, total: 3 } }} filters={{ ...filters, collection: data.collections[0]!.id }} onPageChange={onPageChange} onSelect={onSelect} />);
      const active = screen.getByRole("region", { name: "Actieve collectie" });
      expect(active).toHaveTextContent("Low");
      expect(active).toHaveTextContent("3 bestanden in deze werkstroom");
      const picker = screen.getByRole("combobox", { name: "Bestand in deze titel (3)" });
      expect(within(picker).getAllByRole("option")).toHaveLength(2);
      fireEvent.change(picker, { target: { value: other.id } });
      expect(onSelect).toHaveBeenCalledWith(other.id);
      fireEvent.click(screen.getByRole("button", { name: "Volgende bestanden van deze titel" }));
      expect(onPageChange).toHaveBeenCalledWith(1);
    });

    it("lists files with their decision in words and opens one through the existing selection", () => {
      const onSelect = vi.fn();
      const onFiltersChange = vi.fn();
      render(<QualityAuditWorkspace {...base} onFiltersChange={onFiltersChange} onSelect={onSelect} />);
      fireEvent.click(screen.getByRole("button", { name: "Alle bestanden" }));
      const table = screen.getByRole("table", { name: "Kwaliteit per bestand" });
      const row = within(table).getByRole("button", { name: /^Low/ }).closest("tr")!;
      expect(row).toHaveTextContent("HEVC · 1920×1080 · SDR · 10-bit");
      expect(row).toHaveTextContent("Bron eerst vervangen");
      expect(row).toHaveTextContent("De bronzekerheid is laag");
      expect(row).toHaveTextContent("Codec: Codecactie geblokkeerd");
      expect(row).toHaveTextContent("Bronrisico 72/100");
      expect(row).not.toHaveTextContent("/media/Low.mkv");
      expect(screen.getByRole("region", { name: "Bestanden" })).toHaveTextContent("Pagina 1 van 1 · 100 per pagina");
      fireEvent.click(within(table).getByRole("button", { name: /^Low/ }));
      expect(onSelect).toHaveBeenCalledWith(data.items[0]!.id);
      fireEvent.click(screen.getByText("Bronpatronen op deze pagina"));
      fireEvent.click(screen.getByRole("button", { name: "Blu-ray (1)" }));
      expect(onFiltersChange).toHaveBeenLastCalledWith({ ...filters, search: "Blu-ray" });
    });

    it("says a source reason and a codec action that several files share once above the rows, and keeps the others in their row", () => {
      const shared = (id: string) => ({ ...data.items[0]!, id, path: `/media/${id}.mkv`, name: `${id}.mkv`, collectionTitle: id });
      const own = { ...shared("Odd"), sourceDisposition: { ...data.items[0]!.sourceDisposition, reasonLabel: "Bitrate te laag voor de resolutie" }, codecDisposition: { ...data.items[0]!.codecDisposition, label: "Wacht op bron" } };
      const items = [shared("Alpha"), shared("Bravo"), shared("Charlie"), own];
      render(<QualityAuditWorkspace {...base} data={{ ...data, items, page: { ...data.page, returned: 4, total: 4 } }} />);
      fireEvent.click(screen.getByRole("button", { name: "Alle bestanden" }));
      const list = screen.getByRole("region", { name: "Bestanden" });
      const table = within(list).getByRole("table", { name: "Kwaliteit per bestand" });
      const legend = list.querySelector(".kw-list__legend") as HTMLElement;
      expect(legend).toHaveTextContent("Bronreden bij 3 van de 4 getoonde bestanden: De bronzekerheid is laag");
      expect(legend).toHaveTextContent("Codecactie bij 3 van de 4 getoonde bestanden: Codecactie geblokkeerd");
      expect(within(list).getAllByText("De bronzekerheid is laag")).toHaveLength(1);
      expect(table).not.toHaveTextContent("Codec: Codecactie geblokkeerd");
      const row = (name: RegExp) => within(table).getByRole("button", { name }).closest("tr")!;
      expect(row(/^Odd/)).toHaveTextContent("Bitrate te laag voor de resolutie");
      expect(row(/^Odd/)).toHaveTextContent("Codec: Wacht op bron");
      // The decision tag and the risk score stay in every row.
      expect(row(/^Alpha/)).toHaveTextContent("Bron eerst vervangen");
      expect(row(/^Alpha/)).toHaveTextContent("Bronrisico 72/100");
      // The row button still tells what a sighted user reads in the row and above it.
      expect(within(table).getByRole("button", { name: /^Alpha/ })).toHaveAccessibleDescription(/Bron eerst vervangen.*De bronzekerheid is laag.*Codecactie geblokkeerd/);
      expect(within(table).getByRole("button", { name: /^Odd/ })).toHaveAccessibleDescription(/Bitrate te laag voor de resolutie.*Wacht op bron/);
    });

    it("folds secondary views and filters behind one Filters button with the active count", () => {
      const onFiltersChange = vi.fn();
      render(<QualityAuditWorkspace {...base} filters={{ ...filters, search: "Low", mediaKind: "movies", codec: "av1" }} onFiltersChange={onFiltersChange} />);
      const section = screen.getByRole("region", { name: "Kwaliteitsfilters" });
      // Search stays visible on a phone, so it does not count; media kind and codec do.
      const toggle = within(section).getByRole("button", { name: "Filters, 2 actief" });
      expect(toggle).toHaveTextContent(/^Filters2$/);
      expect(toggle).toHaveAttribute("aria-expanded", "false");
      expect(section).not.toHaveClass("kw-filters--open");
      const controlled = toggle.getAttribute("aria-controls")!.split(" ").map((id) => document.getElementById(id)!);
      expect(controlled.every(Boolean)).toBe(true);
      const inside = (element: HTMLElement) => controlled.some((part) => part.contains(element));
      // Nothing is lost: every group and control is still there, the secondary ones behind the button.
      for (const element of [
        within(section).getByRole("navigation", { name: "Filter op soort media" }),
        within(section).getByRole("combobox", { name: "Sorteren" }),
        within(section).getByText("Meer filters"),
        within(section).getByRole("group", { name: "Actieve kwaliteitsfilters" }),
      ]) expect(inside(element)).toBe(true);
      // The search stays in view and the advanced views sit behind Filters.
      for (const element of [
        within(section).getByRole("navigation", { name: "Kwaliteitsonderdelen" }),
        within(section).getByRole("navigation", { name: "Kies een kwaliteitsweergave" }),
        within(section).getByRole("group", { name: "Snel filteren op bronactie" }),
      ]) expect(inside(element)).toBe(true);
      expect(inside(within(section).getByRole("textbox", { name: "Zoeken" }))).toBe(false);
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute("aria-expanded", "true");
      expect(section).toHaveClass("kw-filters--open");
      fireEvent.click(within(section).getByRole("button", { name: "Films verwijderen" }));
      expect(onFiltersChange).toHaveBeenLastCalledWith(expect.objectContaining({ mediaKind: "all" }));
    });

    it("names the Filters button without a count when nothing behind it is active", () => {
      render(<QualityAuditWorkspace {...base} filters={{ ...filters, search: "Low" }} />);
      expect(screen.getByRole("button", { name: "Filters" })).toHaveTextContent(/^Filters$/);
    });

    it("shows no count on the Filters button in the AI reports, where the filters are not used", () => {
      render(<QualityAuditWorkspace {...base} filters={{ ...filters, mediaKind: "movies", codec: "av1" }} />);
      expect(screen.getByRole("button", { name: "Filters, 2 actief" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "AI-rapporten openen" }));
      const toggle = screen.getByRole("button", { name: "Filters" });
      expect(toggle).toHaveTextContent(/^Filters$/);
    });

    it("names the source tier of the file in the facts line of the dossier", () => {
      render(<QualityAuditWorkspace {...base} filters={chosenTitle} />);
      expect(document.querySelector(".kw-dossier__facts")).toHaveTextContent("HEVC · 1920×1080 · SDR · 10-bit · 1 MB · Blu-ray");
    });

    it("states each fact of the dossier once above the disclosures and keeps the shared evidence block in the evidence", () => {
      render(<QualityAuditWorkspace {...base} filters={chosenTitle} />);
      const dossier = document.querySelector(".kw-dossier") as HTMLElement;
      const shared = within(dossier).getByRole("region", { name: "Gedeeld media- en kwaliteitsdossier" });
      // Codec, HDR, resolution, source decision and playback already stand in the head and the facts.
      expect(shared.closest("details")).toBe(within(dossier).getByText("Technisch bewijs en metingen").closest("details"));
      expect(within(dossier).getByRole("button", { name: "Zoek betere bron" }).closest("details")).toBeNull();
      // The head line names codec, resolution, HDR, size and tier; no summary line or technical row repeats them.
      expect(shared.querySelector(".media-evidence-header__summary")).toBeNull();
      const technical = within(dossier).getByText("Technische signalen bekijken").closest("details")!;
      expect(technical).not.toHaveTextContent("Opgegeven bron");
      expect(technical).not.toHaveTextContent("Bestandsgrootte");
      expect(technical).toHaveTextContent("Main 10");
      expect(technical).toHaveTextContent("23,976 fps");
    });

    it("flags a proven Dolby Vision-only file in its row, also when the older source decision is positive", () => {
      const proven = { ...data.items[0]!, sourceDisposition: { code: "accepted" as const, label: "Bron aanvaard", summary: "Geen bronalarm", tone: "calm" as const }, playbackCompatibility: { status: "dolby-vision-only" as const, label: "Vervangen wegens afspelen", summary: "Geen HDR10-basislaag.", profile: 5, compatibilityId: 0, baseLayerPresent: 0 } };
      render(<QualityAuditWorkspace {...base} data={{ ...data, items: [proven, { ...data.items[0]!, id: "eeeeeeeeeeeeeeeeeeee" }] }} />);
      fireEvent.click(screen.getByRole("button", { name: "Alle bestanden" }));
      const rows = within(screen.getByRole("table", { name: "Kwaliteit per bestand" })).getAllByRole("row").slice(1);
      expect(rows[0]).toHaveTextContent("Dolby Vision zonder HDR10");
      expect(rows[1]).not.toHaveTextContent("Dolby Vision zonder HDR10");
    });

    it("opens the dossier in the block under the shelf on a narrow screen, returning focus to the spine", async () => {
      narrow();
      const onFiltersChange = vi.fn();
      const { rerender } = render(<QualityAuditWorkspace {...base} onFiltersChange={onFiltersChange} />);
      expect(document.querySelector(".kw-dossier")).toBeNull();
      expect(screen.queryByText(/^Tik op een/)).not.toBeInTheDocument();
      const row = screen.getByRole("button", { name: /^Low/ });
      expect(row).toHaveAttribute("aria-pressed", "false");
      row.focus();
      fireEvent.click(row);
      expect(onFiltersChange).toHaveBeenLastCalledWith(chosenTitle);
      // The real flow: the chosen title first loads inside the block, then its dossier appears there. The focus stays
      // on the spine: nothing covers the page, so there is nothing to move it into.
      rerender(<QualityAuditWorkspace {...base} dataMatchesFilters={false} filters={chosenTitle} onFiltersChange={onFiltersChange} />);
      expect(screen.queryByRole("dialog")).toBeNull();
      const loading = screen.getByRole("region", { name: "Dossier" });
      expect(within(loading).getByRole("status")).toHaveTextContent("Dossier van deze titel laden…");
      expect(loading.querySelector(".kw-dossier")).toBeNull();
      expect(row).toHaveFocus();
      rerender(<QualityAuditWorkspace {...base} filters={chosenTitle} onFiltersChange={onFiltersChange} />);
      const drawer = screen.getByRole("region", { name: "Dossier" });
      expect(within(drawer).getByRole("heading", { name: "Low" })).toBeInTheDocument();
      expect(within(drawer).getByRole("button", { name: "Zoek betere bron" })).toBeInTheDocument();
      expect(within(drawer).queryByText(UNCHOSEN)).toBeNull();
      expect(row).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(within(drawer).getByRole("button", { name: "Sluiten" }));
      expect(screen.getByRole("region", { name: "Dossier" }).querySelector(".kw-dossier")).toBeNull();
      await waitFor(() => expect(row).toHaveFocus());
    });

    it("opens the dossier in the block after the list on a tablet and returns focus to the row on Escape", () => {
      tablet();
      const { rerender } = render(<QualityAuditWorkspace {...base} />);
      fireEvent.click(screen.getByRole("button", { name: "Compacte lijst" }));
      expect(document.querySelector(".kw-dossier")).toBeNull();
      const row = screen.getByRole("button", { name: /^Low/ });
      row.focus();
      fireEvent.click(row);
      rerender(<QualityAuditWorkspace {...base} filters={chosenTitle} />);
      const dossier = screen.getByRole("region", { name: "Dossier" });
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
      expect(within(dossier).getByRole("heading", { name: "Low" })).toBeInTheDocument();
      expect(within(dossier).getByRole("button", { name: "Zoek betere bron" })).toBeInTheDocument();
      expect(row.closest("tr")).toHaveAttribute("aria-selected", "true");
      fireEvent.keyDown(document, { key: "Escape" });
      expect(dossier.querySelector(".kw-dossier")).toBeNull();
      expect(row).toHaveFocus();
    });

    it("fills the block at once when arriving on a narrow screen with a chosen report", () => {
      narrow();
      render(<QualityAuditWorkspace {...base} data={{ ...data, selectedItem: data.items[0]! }} selectedId={data.items[0]!.id} />);
      expect(within(screen.getByRole("region", { name: "Dossier" })).getByRole("heading", { name: "Low" })).toBeInTheDocument();
    });

    it("shows a skeleton in the final layout while the first report loads", () => {
      const { container } = render(<QualityAuditWorkspace {...base} data={null} loading />);
      expect(screen.getByRole("status")).toHaveTextContent("Kwaliteitsrapport laden…");
      expect(container.querySelector(".kw--loading")).toHaveAttribute("aria-busy", "true");
      // Audit of De plank: a quiet version of the real page, an empty shelf with a few neutral ghost spines on its
      // base line, never boxes that predict nothing.
      const ghost = container.querySelector(".ds-shelf--ghost")!;
      expect(ghost).toHaveAttribute("aria-hidden", "true");
      expect(ghost.querySelector(".ds-shelf__spines")).not.toBeNull();
      expect(ghost.querySelectorAll(".ds-spine--ghost").length).toBeGreaterThanOrEqual(5);
      expect(container.querySelector(".kw-cols")).toBeNull();
    });

    it("reports a failed first load at the block with a retry", () => {
      const onRetry = vi.fn();
      render(<QualityAuditWorkspace {...base} data={null} error="HTTP 503" onRetry={onRetry} />);
      expect(screen.getByRole("alert")).toHaveTextContent("Kwaliteitsrapport niet beschikbaarHTTP 503");
      fireEvent.click(screen.getByRole("button", { name: "Opnieuw" }));
      expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it("keeps the last scan on screen and marks it as possibly stale when a refresh fails", () => {
      const onRetry = vi.fn();
      render(<QualityAuditWorkspace {...base} error="HTTP 503" onRetry={onRetry} />);
      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent("Verversen mislukt: HTTP 503.");
      expect(alert).toHaveTextContent(/laatst geladen scan van .* en kunnen verouderd zijn/);
      expect(screen.getByRole("table", { name: "Kwaliteit per titel" })).toBeInTheDocument();
      fireEvent.click(within(alert).getByRole("button", { name: "Opnieuw" }));
      expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it("tells an empty filter apart from a scan that assessed nothing", () => {
      const empty = { ...data, items: [], collections: [], collectionPage: { ...data.collectionPage, returned: 0, total: 0 }, page: { ...data.page, returned: 0, total: 0 } };
      const { unmount } = render(<QualityAuditWorkspace {...base} data={empty} />);
      expect(screen.getByText("Geen titels voor deze filters")).toBeInTheDocument();
      expect(screen.getByText(/dit zegt niets over bestanden buiten deze selectie/)).toBeInTheDocument();
      unmount();
      render(<QualityAuditWorkspace {...base} data={{ ...empty, summary: { ...data.summary, total: 0 } }} />);
      expect(screen.getByText("De laatste scan bevat geen beoordeelde bestanden")).toBeInTheDocument();
      expect(screen.getByText(/dat is niet hetzelfde als in orde/)).toBeInTheDocument();
      expect(screen.queryByText("Geen titels voor deze filters")).not.toBeInTheDocument();
    });

    it("says that a report still being read appears by itself when no scan is available yet", () => {
      render(<QualityAuditWorkspace {...base} data={{ ...data, available: false, items: [], collections: [] }} />);
      expect(screen.getByText("Er is nog geen bibliotheekscan uitgevoerd")).toBeInTheDocument();
      expect(screen.getByText(/deze pagina vraagt het automatisch opnieuw op/)).toBeInTheDocument();
    });
  });

  describe("De plank", () => {
    const base = { data, error: null, filters, loading: false, loadingMore: false, onFiltersChange: vi.fn(), onSelect: vi.fn(), selectedId: null };
    const optional = { ...data.collections[0]!, id: "optional0000000000", title: "Optional", total: 7, sizeBytes: 7_000_000_000, decisions: [{ code: "source-upgrade-optional" as const, label: "Bronupgrade aanbevolen", tone: "warning" as const, count: 7 }] };
    const both = { ...data, collections: [optional, data.collections[0]!], collectionPage: { ...data.collectionPage, returned: 2, total: 2 } };
    afterEach(() => { vi.unstubAllGlobals(); });

    it("opens Per titel on the list by default, with the shelf and posters one click away", () => {
      const onFiltersChange = vi.fn();
      render(<QualityAuditWorkspace {...base} data={both} filters={{ ...filters, workflow: "all" }} onFiltersChange={onFiltersChange} />);
      expect(screen.getByRole("button", { name: "Compacte lijst" })).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("table", { name: "Kwaliteit per titel" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Plank" }));
      expect(screen.getByRole("button", { name: "Plank" })).toHaveAttribute("aria-pressed", "true");
      expect(screen.queryByRole("table", { name: "Kwaliteit per titel" })).toBeNull();
      const reasons = screen.getByRole("region", { name: "Wat wacht op een oordeel" });
      const buttons = within(reasons).getAllByRole("button");
      expect(buttons.map((button) => button.textContent)).toEqual(["Bronactie vereist1", "Aanbevolen verbetering1"]);
      expect(buttons[0]).toHaveAttribute("aria-pressed", "true");
      const shelf = () => screen.getByRole("group", { name: /^(Bronactie vereist|Aanbevolen verbetering)/ });
      expect(within(shelf()).getAllByRole("button").map((spine) => spine.getAttribute("aria-label"))).toEqual(["Low, 1 MB, Film, 1 bestand, te doen: Bron vervangen"]);
      fireEvent.click(buttons[1]!);
      expect(buttons[1]).toHaveAttribute("aria-pressed", "true");
      expect(within(shelf()).getAllByRole("button").map((spine) => spine.getAttribute("aria-label"))).toEqual(["Optional, 7 GB, Film, 7 bestanden, te doen: Bronupgrade aanbevolen"]);
      // Choosing a reason is no filter: nothing is asked of the server.
      expect(onFiltersChange).not.toHaveBeenCalled();
      // The list and the posters stay one click away.
      fireEvent.click(screen.getByRole("button", { name: "Compacte lijst" }));
      expect(screen.getByRole("table", { name: "Kwaliteit per titel" })).toBeInTheDocument();
    });

    it("fills the block under the shelf with the dossier of the chosen title, not a drawer, and Escape empties it", () => {
      let current = filters;
      const onFiltersChange = vi.fn((next: QualityReportFilters) => { current = next; });
      const { rerender } = render(<QualityAuditWorkspace {...base} onFiltersChange={onFiltersChange} />);
      fireEvent.click(screen.getByRole("button", { name: "Plank" }));
      const block = screen.getByRole("region", { name: "Dossier" });
      expect(block).not.toHaveClass("kw-block--open");
      expect(block.querySelector(".kw-dossier")).toBeNull();
      const spine = screen.getByRole("button", { name: "Low, 1 MB, Film, 1 bestand, te doen: Bron vervangen" });
      spine.focus();
      fireEvent.click(spine);
      expect(onFiltersChange).toHaveBeenLastCalledWith(chosenTitle);
      rerender(<QualityAuditWorkspace {...base} filters={current} onFiltersChange={onFiltersChange} />);
      const open = screen.getByRole("region", { name: "Dossier" });
      expect(open).toHaveClass("kw-block--open");
      expect(within(open).getByRole("heading", { name: "Low" })).toBeInTheDocument();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("complementary")).toBeNull();
      // The block stands under the shelf, and the reasons follow it (beside it when there is room, under it on a phone).
      const shelf = screen.getByRole("group", { name: /^Bronactie vereist/ });
      expect(shelf.compareDocumentPosition(open) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(open.compareDocumentPosition(screen.getByRole("region", { name: "Wat wacht op een oordeel" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.getByRole("button", { name: /^Low, 1 MB/ })).toHaveAttribute("aria-pressed", "true");
      fireEvent.keyDown(within(open).getByRole("button", { name: "Zoek betere bron" }), { key: "Escape" });
      expect(screen.getByRole("region", { name: "Dossier" })).not.toHaveClass("kw-block--open");
      expect(document.querySelector(".kw-dossier")).toBeNull();
      expect(screen.getByRole("button", { name: /^Low, 1 MB/ })).toHaveFocus();
      // The filter stays as it was: emptying the block asks nothing of the server, and the spine opens it again.
      expect(onFiltersChange).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole("button", { name: /^Low, 1 MB/ }));
      expect(onFiltersChange).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("region", { name: "Dossier" })).toHaveClass("kw-block--open");
    });

    it("asks for confirmation before Betere bron zoeken in the block and sends nothing without it", () => {
      const fetch = vi.spyOn(globalThis, "fetch");
      render(<QualityAuditWorkspace {...base} filters={chosenTitle} />);
      const block = screen.getByRole("region", { name: "Dossier" });
      fireEvent.click(within(block).getByRole("button", { name: "Zoek betere bron" }));
      expect(within(block).getByText(/Dit start een echte automatische zoekopdracht/)).toBeInTheDocument();
      fireEvent.click(within(block).getByRole("button", { name: "Annuleren" }));
      expect(fetch).not.toHaveBeenCalled();
      expect(within(block).getByRole("button", { name: "Zoek betere bron" })).toBeInTheDocument();
    });

    it("keeps the shelf standing when nothing waits for a decision, and leaves an unknown count unknown", () => {
      const nothing = { ...data, items: [], collections: [], collectionPage: { ...data.collectionPage, returned: 0, total: 0 }, page: { ...data.page, returned: 0, total: 0 }, summary: { ...data.summary, workflows: { ...data.summary.workflows, replace: 0 } } };
      const empty = () => document.querySelector(".kw-list .ds-empty") as HTMLElement;
      // Only a live count of zero, agreeing with the scan, may say that nothing waits.
      const { unmount } = render(<QualityAuditWorkspace {...base} data={nothing} decisionCount={0} />);
      fireEvent.click(screen.getByRole("button", { name: "Plank" }));
      expect(screen.getByRole("group", { name: "Plank" })).toHaveTextContent("De plank is leeg");
      expect(empty()).toHaveTextContent("Geen open beslissingen");
      expect(empty()).toHaveTextContent(/Alleen wat jouw keuze nodig heeft, komt op deze plank/);
      unmount();
      // An unknown live count stays unknown: the header says "—" and the shelf makes no claim either way.
      for (const decisionCount of [null, undefined]) {
        const { unmount: next } = render(<QualityAuditWorkspace {...base} data={nothing} decisionCount={decisionCount} />);
        fireEvent.click(screen.getByRole("button", { name: "Plank" }));
        expect(screen.getByText("— open beslissingen")).toBeInTheDocument();
        expect(screen.getByRole("group", { name: "Plank" })).toHaveTextContent("De plank is leeg");
        expect(screen.queryByText("Geen open beslissingen")).toBeNull();
        expect(empty()).toHaveTextContent("Niets op deze plank");
        expect(empty()).toHaveTextContent("Het live aantal open beslissingen is onbekend.");
        next();
      }
      // A narrowed selection says nothing about the rest: it never reads as "no open decisions".
      render(<QualityAuditWorkspace {...base} data={nothing} decisionCount={0} filters={{ ...filters, codec: "av1" }} />);
      fireEvent.click(screen.getByRole("button", { name: "Plank" }));
      expect(screen.getByRole("group", { name: "Plank" })).toBeInTheDocument();
      expect(empty()).toHaveTextContent("Geen titels voor deze filters");
    });

    it("puts the reason of a title chosen elsewhere on the shelf, so its spine stands chosen", () => {
      let current: QualityReportFilters = { ...filters, workflow: "all" };
      const onFiltersChange = vi.fn((next: QualityReportFilters) => { current = next; });
      const { rerender } = render(<QualityAuditWorkspace {...base} data={both} filters={current} onFiltersChange={onFiltersChange} />);
      fireEvent.click(screen.getByRole("button", { name: "Plank" }));
      // The operator chose the most urgent reason on the shelf; the optional title is then chosen from the list.
      fireEvent.click(within(screen.getByRole("region", { name: "Wat wacht op een oordeel" })).getByRole("button", { name: /^Bronactie vereist/ }));
      expect(screen.getByRole("group", { name: /^Bronactie vereist/ })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Compacte lijst" }));
      fireEvent.click(screen.getByRole("button", { name: /^Optional/ }));
      rerender(<QualityAuditWorkspace {...base} data={both} filters={current} onFiltersChange={onFiltersChange} />);
      fireEvent.click(screen.getByRole("button", { name: "Plank" }));
      const shelf = screen.getByRole("group", { name: /^Aanbevolen verbetering/ });
      const spine = within(shelf).getByRole("button", { name: /^Optional/ });
      expect(spine).toHaveAttribute("aria-pressed", "true");
      expect(within(screen.getByRole("region", { name: "Wat wacht op een oordeel" })).getByRole("button", { name: /^Aanbevolen verbetering/ })).toHaveAttribute("aria-pressed", "true");
      fireEvent.keyDown(document, { key: "Escape" });
      expect(spine).toHaveFocus();
    });

    it("never drops the focus on the page body when what opened the dossier is gone", () => {
      const { rerender } = render(<QualityAuditWorkspace {...base} />);
      fireEvent.click(screen.getByRole("button", { name: "Compacte lijst" }));
      const row = screen.getByRole("button", { name: /^Low/ });
      row.focus();
      fireEvent.click(row);
      rerender(<QualityAuditWorkspace {...base} filters={chosenTitle} />);
      // The row that opened it leaves the page with the list.
      fireEvent.click(screen.getByRole("button", { name: "Posters" }));
      expect(row.isConnected).toBe(false);
      fireEvent.keyDown(document, { key: "Escape" });
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toBe(screen.getByRole("region", { name: "Dossier" }));
    });

    it("puts the focus on the count above when the block goes away with the dossier", () => {
      // A chosen title whose list is now empty: the block only stood there for the dossier, so closing removes it.
      const nothing = { ...data, items: [], collections: [], collectionPage: { ...data.collectionPage, returned: 0, total: 0 }, page: { ...data.page, returned: 0, total: 0 } };
      render(<QualityAuditWorkspace {...base} data={nothing} decisionCount={2} filters={chosenTitle} />);
      const block = screen.getByRole("region", { name: "Dossier" });
      within(block).getByRole("button", { name: "Sluiten" }).focus();
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      expect(screen.queryByRole("region", { name: "Dossier" })).toBeNull();
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toHaveTextContent("2 open beslissingen");
    });

    it("keeps every other view and tool reachable", () => {
      render(<QualityAuditWorkspace {...base} />);
      for (const name of ["Alle bestanden", "AV1-verificatie", "Afspelen op mijn apparaten", "AI-rapporten openen", "Filters", "Compacte lijst", "Posters"]) {
        expect(screen.getByRole("button", { name })).toBeInTheDocument();
      }
      expect(screen.getByRole("textbox", { name: "Zoeken" })).toBeInTheDocument();
      expect(screen.getByText("Exacte status of reden kiezen")).toBeInTheDocument();
      expect(screen.getByText("Vervangingen opvolgen")).toBeInTheDocument();
    });

    it("keeps the shelf while a newly chosen title loads, and offers Opnieuw in the block when that fails", () => {
      const second = { ...data.collections[0]!, id: "fedcba9876543210", title: "Other" };
      const twoTitles = { ...data, collections: [data.collections[0]!, second], collectionPage: { ...data.collectionPage, returned: 2, total: 2 } };
      const onRetry = vi.fn();
      let current = filters;
      const onFiltersChange = vi.fn((next: QualityReportFilters) => { current = next; });
      const { rerender } = render(<QualityAuditWorkspace {...base} data={twoTitles} onFiltersChange={onFiltersChange} onRetry={onRetry} />);
      fireEvent.click(screen.getByRole("button", { name: "Plank" }));
      fireEvent.click(screen.getByRole("button", { name: /^Other/ }));
      rerender(<QualityAuditWorkspace {...base} data={twoTitles} dataMatchesFilters={false} filters={current} onFiltersChange={onFiltersChange} onRetry={onRetry} />);
      expect(screen.getByRole("group", { name: /^Bronactie vereist/ })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^Other/ })).toHaveAttribute("aria-pressed", "true");
      const block = screen.getByRole("region", { name: "Dossier" });
      expect(within(block).getByRole("status")).toHaveTextContent("Dossier van deze titel laden…");
      rerender(<QualityAuditWorkspace {...base} data={twoTitles} dataMatchesFilters={false} error="HTTP 503" filters={current} onFiltersChange={onFiltersChange} onRetry={onRetry} />);
      expect(screen.getByRole("group", { name: /^Bronactie vereist/ })).toBeInTheDocument();
      const failed = screen.getByRole("region", { name: "Dossier" });
      expect(failed).toHaveTextContent("Dossier laden mislukt: HTTP 503");
      fireEvent.click(within(failed).getByRole("button", { name: "Opnieuw" }));
      expect(onRetry).toHaveBeenCalledTimes(1);
      // Any other filter change hides the shelf until the new titles are loaded.
      rerender(<QualityAuditWorkspace {...base} data={twoTitles} dataMatchesFilters={false} filters={{ ...current, codec: "av1" }} onFiltersChange={onFiltersChange} />);
      expect(screen.queryByRole("group", { name: /^Bronactie vereist/ })).toBeNull();
    });
  });
});

