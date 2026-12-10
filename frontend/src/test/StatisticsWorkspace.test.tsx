import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StatisticsWorkspace } from "../components/StatisticsWorkspace";
import { parseLedgerFiltersFromSearch } from "../lib/filterQuery";
import type { StatisticsPayload } from "../lib/types";
afterEach(cleanup);

it("links each daily counter to the attempts dataset with identical UTC boundaries and outcome", () => {
  const data = {
    library: { physicalFiles: 1, logicalRecords: 1, totalBytes: 1000, av1Percent: 0, av1Files: 0, nonAv1Files: 1, sharedReferences: 0, multiEpisodeFiles: 0 },
    trend: [{ day: "2026-10-11", runs: 10, completed: 5, retained: 3, failed: 2, savedBytes: 0 }],
    recentQualityRuns: [], vmafTrend: [], sourceUpgrades: { searching: 0, detected: 0, failed: 0 },
    assessment: { assessed: 1, assessedPercent: 100, review: 0, deepAnalyzed: 0, hdr: 0, generatedAt: null },
    distributions: { codecs: [], sourceTiers: [], resolutions: [], hdr: [] },
    processing: { active: 0, savedBytes: 0, completed: 5, runs: 10, preserved: 3, verifiedConversions: 0, averageSavingPercent: null, failed: 2, preservationReasons: [] },
    quality: { calibrationState: "empty", measuredRuns: 0, averageVmaf: null, sampledRuns: 0, validatedRuns: 0, vmafDistribution: [], evidence: { currentAv1: 0, platformVerified: 0, platformManaged: 0, managedWithoutVmaf: 0, legacyUnverified: 0 } },
  } as unknown as StatisticsPayload;
  render(<StatisticsWorkspace data={data} loading={false} error={null} live={null} />);
  fireEvent.click(screen.getByText("Dagcijfers en pogingen bekijken"));
  for (const [label, outcome] of [["10 pogingen", undefined], ["5 afgerond", "completed"], ["3 behouden", "retained"], ["2 mislukt", "failed"]]) {
    const link = screen.getByRole("link", { name: label! });
    const url = new URL(link.getAttribute("href")!, "http://test");
    expect(url.pathname).toBe("/ledger");
    expect(parseLedgerFiltersFromSearch(url.search)).toMatchObject({ view: "attempts", completedFrom: "2026-10-11T00:00:00.000Z", completedBefore: "2026-10-12T00:00:00.000Z" });
    expect(url.searchParams.get("attemptOutcome")).toBe(outcome ?? null);
  }
});

const payload = (overrides: Record<string, unknown> = {}) => ({
  library: { physicalFiles: 6812, logicalRecords: 7040, totalBytes: 9_400_000_000_000, av1Percent: 42.5, av1Files: 2895, nonAv1Files: 3917, sharedReferences: 228, multiEpisodeFiles: 12 },
  trend: [{ day: "2026-10-11", runs: 10, completed: 5, retained: 3, failed: 2, savedBytes: 0 }],
  recentQualityRuns: [], vmafTrend: [], sourceUpgrades: { searching: 0, detected: 0, failed: 0 },
  assessment: { assessed: 6000, assessedPercent: 88.1, review: 16, deepAnalyzed: 40, hdr: 310, generatedAt: null },
  distributions: { codecs: [], sourceTiers: [], resolutions: [], hdr: [] },
  processing: { active: 1, savedBytes: 1_250_000_000_000, completed: 1700, runs: 2100, preserved: 300, verifiedConversions: 1661, averageSavingPercent: 47.3, failed: 90, preservationReasons: [] },
  quality: { calibrationState: "empty", measuredRuns: 0, averageVmaf: null, sampledRuns: 0, validatedRuns: 0, vmafDistribution: [], evidence: { currentAv1: 0, platformVerified: 0, platformManaged: 0, managedWithoutVmaf: 0, legacyUnverified: 0 } },
  ...overrides,
}) as unknown as StatisticsPayload;

const workflow = { needsAttention: 7, assessmentPending: 11, replaceSource: 3, upgradeRecommended: 4, manualReview: 5, ready: 120, processing: 2, verificationPending: 6, verified: 1500, optimalRetain: 410, existingAv1: 980, failed: 1 };

/** Every labelled figure on the screen: the key figures, the figures inside a section and the funnel tiles. */
const figureLabels = (container: HTMLElement) => [...container.querySelectorAll(".gs-tile dt, .stats-metric > span, .stats-quality-radar span, .stats-evidence-grid span, .stats-workflow-funnel span")].map((element) => element.textContent!.trim().toLowerCase());

it("opens with one plain statement and one row of key figures, the verified saving first", () => {
  const { container } = render(<StatisticsWorkspace data={payload()} loading={false} error={null} live={null} />);
  expect(screen.queryByText(/Van opslag naar/)).not.toBeInTheDocument();
  expect(container.querySelector(".stats-hero, .stats-orbit")).toBeNull();
  expect(container.querySelector(".gs-statement")).toHaveTextContent("Codecdekking, bronkwaliteit en het bewezen rendement van de AV1-workflow, geteld per fysiek videobestand.");
  // One row of key figures, and only one.
  expect(container.querySelectorAll(".gs-tiles")).toHaveLength(1);
  const tiles = [...container.querySelectorAll(".gs-tile")].map((tile) => [tile.querySelector("dt")!.textContent, tile.querySelector("dd")!.firstChild!.textContent, tile.querySelector(".gs-tile__note")?.textContent ?? null]);
  // A description list group holds only terms and descriptions: the note is part of the description.
  expect([...container.querySelectorAll(".gs-tiles > div > *")].filter((element) => !["DT", "DD"].includes(element.tagName))).toEqual([]);
  expect(tiles).toEqual([
    ["Geverifieerde besparing", "1,3 TB", "alleen volledig bewezen output"],
    ["Geverifieerde conversies", "1.661", "actuele, fysiek unieke bestanden"],
    ["Gemiddelde besparing", "47,3%", "gewogen over geverifieerde bronbytes"],
    ["AV1-dekking", "42,5%", null],
    ["Fysieke bestanden", "6.812", null],
    ["Bronopslag", "9,4 TB", null],
  ]);
  expect(container.querySelector(".gs-tile--lead dt")).toHaveTextContent("Geverifieerde besparing");
  // The media records left the key figures; they are said once, where physical and logical are explained.
  expect(container.querySelector(".stats-panel--identity")).toHaveTextContent("7.040 mediarecords");
  // The page heading is "Resultaten"; this tab names its own content before the section headings.
  const headings = screen.getAllByRole("heading").map((heading) => [heading.tagName, heading.textContent]);
  expect(headings[0]).toEqual(["H2", "Inzichten"]);
  expect(headings.slice(1).every(([tag]) => tag === "H3")).toBe(true);
  // The sections, their charts and their controls are still here.
  expect(screen.getByRole("heading", { name: "Codecdekking" })).toBeInTheDocument();
  expect(screen.getByText("3.917 bestanden nog niet in AV1")).toBeInTheDocument();
  expect(screen.getByRole("img", { name: "Verwerking per dag" })).toBeInTheDocument();
  expect(screen.getByRole("img", { name: "VMAF-metingen per dag" })).toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: /Periode/ })).toHaveValue("14");
});

it("shows every figure once: no label and no key-figure value repeats anywhere on Inzichten", () => {
  const { container } = render(<StatisticsWorkspace data={payload({ workflow })} loading={false} error={null} live={null} />);
  const labels = figureLabels(container);
  expect(labels.length).toBeGreaterThan(15);
  expect(labels.filter((label, index) => labels.indexOf(label) !== index)).toEqual([]);
  // The former second, third and fourth rows repeated the saving, the conversions and the average.
  const text = container.textContent!;
  for (const tile of container.querySelectorAll(".gs-tile")) {
    const value = tile.querySelector("dd")!.firstChild!.textContent!;
    expect(text.split(value).length - 1, `${tile.querySelector("dt")!.textContent} ${value}`).toBe(1);
  }
  expect(screen.queryByText(/geverifieerd bespaard/)).not.toBeInTheDocument();
  // The assessed count is said only when it differs from the physical files (live it equals them at 100%).
  expect(screen.getByText("6.000 bestanden")).toBeInTheDocument();
  cleanup();
  const all = payload({ workflow });
  const { container: complete } = render(<StatisticsWorkspace data={{ ...all, assessment: { ...all.assessment, assessed: 6812, assessedPercent: 100 } }} loading={false} error={null} live={null} />);
  expect(complete.textContent!.split("6.812").length - 1).toBe(1);
  cleanup();
  // The AV1 files of the current generation are the AV1 row of Codecdekking when they are the same number.
  // The AV1 row of Codecdekking computes the same percentage as the AV1 tile: the row shows its size, not the
  // percentage; the other rows keep theirs.
  const codecs = { ...all.distributions, codecs: [{ key: "AV1", files: 2895, percent: 42.5, bytes: 4_000_000_000_000 }, { key: "H264", files: 3917, percent: 57.5, bytes: 5_400_000_000_000 }] };
  const { container: same } = render(<StatisticsWorkspace data={{ ...all, distributions: codecs, quality: { ...all.quality, evidence: { ...all.quality.evidence, currentAv1: 2895 } } }} loading={false} error={null} live={null} />);
  const sameText = same.textContent!;
  for (const value of ["2.895", "42,5%"]) expect(sameText.split(value).length - 1, value).toBe(1);
  const rows = [...same.querySelectorAll(".stats-panel--codec .stats-distribution__row small")].map((row) => row.textContent);
  expect(rows).toEqual(["4 TB", "57,5% · 5,4 TB"]);
  // The current AV1 generation is every AV1 file: a fixed description, no second count.
  expect(screen.getByText("Alle AV1-bestanden, huidige generatie")).toBeInTheDocument();
  expect(screen.queryByText("Totale besparing")).not.toBeInTheDocument();
  // The measured runs are said once, in the quality measurements, not in two section heads.
  expect(screen.queryByText(/totale metingen/)).not.toBeInTheDocument();
  // Section headings are unique, and each section has one visible line under its heading.
  const titles = [...container.querySelectorAll(".ds-section-header :is(h3)")].map((heading) => heading.textContent);
  expect(new Set(titles).size).toBe(titles.length);
  for (const header of container.querySelectorAll(".stats-sections .ds-section-header")) expect(header.querySelectorAll(".ds-section-header__copy > p").length).toBeLessThanOrEqual(1);
  // The former status strip is merged into the source quality section.
  expect(container.querySelector(".stats-live-ribbon")).toBeNull();
});

it("shows the eight funnel stages as one grid with the outcomes under it", () => {
  const { container } = render(<StatisticsWorkspace data={payload({ workflow })} loading={false} error={null} live={null} />);
  const funnel = container.querySelector(".stats-workflow-funnel")!;
  expect(funnel.children).toHaveLength(8);
  expect([...funnel.children].map((tile) => tile.querySelector("span")!.textContent)).toEqual(["Te beoordelen", "Bron vervangen verplicht", "Bronupgrade aanbevolen", "Handmatig nakijken", "Naar AV1", "Actief", "Verifiëren", "Geverifieerd"]);
  expect(screen.getByText("7 vraagt aandacht")).toBeInTheDocument();
  expect(container.querySelector(".stats-workflow-outcomes")).toHaveTextContent("410 optimaal behouden");
  // The funnel spans both columns of the section grid.
  expect(funnel.closest(".stats-sections > *")).toHaveClass("stats-panel--workflow");
});

it("shows a dash, never zero, for an average saving the payload does not have", () => {
  const data = payload();
  const { container } = render(<StatisticsWorkspace data={{ ...data, processing: { ...data.processing, averageSavingPercent: null } }} loading={false} error={null} live={null} />);
  const average = [...container.querySelectorAll(".gs-tile")].find((tile) => tile.querySelector("dt")!.textContent === "Gemiddelde besparing")!;
  expect(average.querySelector("dd")!.firstChild!.textContent).toBe("—");
  // The average is a key figure only; no second copy can disagree with it.
  expect(container.querySelectorAll(".stats-metric")).toHaveLength(3);
});

it("shows a skeleton while loading, an error once with a retry, and keeps the last figures when a refresh fails", () => {
  const retry = vi.fn();
  const { rerender } = render(<StatisticsWorkspace data={null} loading error={null} live={null} onRetry={retry} />);
  expect(screen.getByRole("status")).toHaveTextContent("Inzichten laden…");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();

  rerender(<StatisticsWorkspace data={null} loading={false} error="Inzichten zijn niet beschikbaar" live={null} onRetry={retry} />);
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(screen.getByRole("alert")).toHaveTextContent("Inzichten zijn niet beschikbaar");
  fireEvent.click(screen.getByRole("button", { name: "Opnieuw proberen" }));
  expect(retry).toHaveBeenCalledOnce();

  rerender(<StatisticsWorkspace data={payload()} loading={false} error="Tijdelijk niet bereikbaar." live={null} onRetry={retry} />);
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(screen.getByRole("alert")).toHaveTextContent("Tijdelijk niet bereikbaar. De laatst geladen cijfers blijven zichtbaar.");
  expect(screen.getByText("Geverifieerde besparing")).toBeInTheDocument();

  // Nothing loaded yet and nothing failed: say so, without an alert.
  rerender(<StatisticsWorkspace data={null} loading={false} error={null} live={null} />);
  expect(screen.getByText("Inzichten zijn nog niet beschikbaar")).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 2, name: "Inzichten" })).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Opnieuw proberen" })).not.toBeInTheDocument();
});

it("filters the recent quality runs and opens the detail of one run as before", () => {
  const run = (id: string, title: string, extra: Record<string, unknown>) => ({ externalRunId: id, title, meanScore: 96.123, passed: true, validationPassed: true, currentGeneration: true, sourceCodec: "h264", outputCodec: "av1", completedAt: "2026-10-11T12:00:00Z", savingPercent: 40, percentile1: 91.5, evidenceScope: "full-file", sampleCount: null, sourcePath: `/media/${id}.mkv`, ...extra });
  render(<StatisticsWorkspace data={payload({ recentQualityRuns: [run("a", "Geslaagde film", {}), run("b", "Afgekeurde film", { passed: false, meanScore: 88.4 }), run("c", "Oude film", { currentGeneration: false })] })} loading={false} error={null} live={null} />);
  const filter = within(screen.getByRole("navigation", { name: "Filter kwaliteitshistoriek" }));
  expect(screen.getByText("3 zichtbaar")).toBeInTheDocument();
  fireEvent.click(filter.getByRole("button", { name: "Afwijkingen" }));
  expect(filter.getByRole("button", { name: "Afwijkingen" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("1 zichtbaar")).toBeInTheDocument();
  expect(screen.queryByText("Geslaagde film")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Afgekeurde film/ }));
  expect(screen.getByRole("button", { name: /Afgekeurde film/ })).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText("/media/b.mkv")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Sluit details" }));
  expect(screen.queryByText("/media/b.mkv")).not.toBeInTheDocument();
});

it("says the period, the comparison, the snapshot and the calibration target in the visible lines", () => {
  const days = Array.from({ length: 28 }, (_, index) => ({ day: `2026-10-${String(index + 1).padStart(2, "0")}`, runs: 4, completed: index < 14 ? 1 : 2, retained: 0, failed: 0, savedBytes: 0 }));
  const { container } = render(<StatisticsWorkspace data={payload({ trend: days, assessment: { assessed: 6000, assessedPercent: 88.1, review: 16, deepAnalyzed: 40, hdr: 310, generatedAt: "2026-11-19T06:16:00Z" } })} loading={false} error={null} live={{ audit: { status: "running", percent: 42, completed: 1, total: 2, currentFile: null } } as never} />);
  const line = (title: string) => screen.getByRole("heading", { name: title }).closest(".ds-section-header")!.querySelector(".ds-section-header__copy > p")!.textContent;
  // 14 days of 2 against 14 days of 1: +14, in the one visible line.
  expect(line("Encode-activiteit")).toContain("+14 afgerond tegenover de vorige periode");
  // Kwaliteitsmetingen sits next to a 7/14/30 period picker: it says its own window.
  expect(line("Kwaliteitsmetingen")).toContain("laatste 30 dagen");
  expect(line("Kwaliteitsmetingen")).toContain("0 van 10 metingen");
  // While the analysis runs, the last snapshot is still said.
  expect(line("Bronkwaliteit")).toMatch(/Bronanalyse actief: 42%.*laatste snapshot/);
  // A Tdarr task is not a funnel stage.
  expect(container.querySelector(".stats-metric-row")).toHaveTextContent("Actieve Tdarr-taken");
});
