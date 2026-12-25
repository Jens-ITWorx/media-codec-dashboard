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
  processing: { active: 1, savedBytes: 1_250_000_000_000, sourceBytes: 2_500_000_000_000, outputBytes: 1_250_000_000_000, completed: 1700, runs: 2100, preserved: 300, verifiedConversions: 1661, averageSavingPercent: 47.3, failed: 90, preservationReasons: [] },
  quality: { calibrationState: "empty", measuredRuns: 0, averageVmaf: null, sampledRuns: 0, validatedRuns: 0, vmafDistribution: [], evidence: { currentAv1: 0, platformVerified: 0, platformManaged: 0, managedWithoutVmaf: 0, legacyUnverified: 0 } },
  ...overrides,
}) as unknown as StatisticsPayload;

const workflow = { needsAttention: 7, assessmentPending: 11, replaceSource: 3, upgradeRecommended: 4, manualReview: 5, ready: 120, processing: 2, verificationPending: 6, verified: 1500, optimalRetain: 410, existingAv1: 980, failed: 1 };

/** Every labelled figure on the screen: the key figures, the figures inside a section and the funnel tiles. */
const figureLabels = (container: HTMLElement) => [...container.querySelectorAll(".gs-tile dt, .stats-metric > span, .stats-quality-radar span, .stats-evidence-grid span, .stats-workflow-funnel span")].map((element) => element.textContent!.trim().toLowerCase());

it("keeps all library figures in a single disclosure, the verified saving first", () => {
  const { container } = render(<StatisticsWorkspace data={payload()} loading={false} error={null} live={null} />);
  expect(screen.queryByText(/Van opslag naar/)).not.toBeInTheDocument();
  expect(container.querySelector(".stats-hero, .stats-orbit")).toBeNull();
  expect(container.querySelector(".stats-library")).toHaveAttribute("open");
  expect(container.querySelector(".gs-statement")).toHaveTextContent("Codecdekking, bronkwaliteit en het bewezen rendement van de AV1-workflow, geteld per fysiek videobestand.");
  // One row of key figures, and only one.
  expect(container.querySelectorAll(".gs-tiles")).toHaveLength(1);
  const tiles = [...container.querySelectorAll(".gs-tile")].map((tile) => [tile.querySelector("dt")!.textContent, tile.querySelector("dd")!.firstChild!.textContent, tile.querySelector(".gs-tile__note")?.textContent ?? null]);
  // A description list group holds only terms and descriptions: the note is part of the description.
  expect([...container.querySelectorAll(".gs-tiles > div > *")].filter((element) => !["DT", "DD"].includes(element.tagName))).toEqual([]);
  // The verified saving left the key figures: the bar above the period says it, with what was converted as its whole.
  expect(tiles).toEqual([
    ["Omgezet", "2,5 TB", "bronopslag van de geverifieerde conversies"],
    ["Geverifieerde conversies", "1.661", "actuele, fysiek unieke bestanden"],
    ["Gemiddelde besparing", "47,3%", "gewogen over geverifieerde bronbytes"],
    ["AV1-dekking", "42,5%", null],
    ["Fysieke bestanden", "6.812", null],
    ["Bronopslag", "9,4 TB", null],
  ]);
  expect(container.querySelector(".gs-tile--lead")).toBeNull();
  // The media records left the key figures; they are said once, where physical and logical are explained.
  expect(container.querySelector(".stats-panel--identity")).toHaveTextContent("7.040 mediarecords");
  // The page heading is "Resultaten"; this tab names its own content before the section headings.
  const headings = screen.getAllByRole("heading").map((heading) => [heading.tagName, heading.textContent]);
  expect(headings[0]).toEqual(["H2", "Inzichten"]);
  expect(headings.slice(1).every(([tag]) => tag === "H3")).toBe(true);
  // The sections, their charts and their controls are still here.
  expect(screen.getByRole("heading", { name: "Codecdekking" })).toBeInTheDocument();
  expect(screen.getByText("3.917 bestanden nog niet in AV1")).toBeInTheDocument();
  expect(screen.getByRole("group", { name: "Vrijgekomen per dag" })).toBeInTheDocument();
  expect(screen.getByText("Geen daggegevens beschikbaar.")).toBeInTheDocument();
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
  expect(container.querySelectorAll(".stats-metric")).toHaveLength(2);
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
  expect(screen.getByRole("img", { name: "1,3 TB vrijgekomen van 2,5 TB die is omgezet" })).toBeInTheDocument();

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
  expect(screen.queryByText("96.12")).not.toBeInTheDocument();
  expect(screen.getByText("3 zichtbaar")).toBeInTheDocument();
  fireEvent.click(filter.getByRole("button", { name: "Afwijkingen" }));
  expect(filter.getByRole("button", { name: "Afwijkingen" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("1 zichtbaar")).toBeInTheDocument();
  expect(screen.queryByText("Geslaagde film")).not.toBeInTheDocument();
  const opener = screen.getByRole("button", { name: /Afgekeurde film/ });
  fireEvent.click(opener);
  expect(opener).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText("/media/b.mkv")).toBeInTheDocument();
  // The detail opens under its own row, not in a panel beside the page.
  expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  const detail = screen.getByRole("region", { name: "Afgekeurde film" });
  expect(detail).toHaveTextContent("88,40");
  expect(opener.nextElementSibling).toBe(detail);
  expect(opener).toHaveAttribute("aria-controls", detail.id);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByText("/media/b.mkv")).not.toBeInTheDocument();
  expect(opener).toHaveFocus();
  // Sluiten does the same.
  fireEvent.click(opener);
  fireEvent.click(within(screen.getByRole("region", { name: "Afgekeurde film" })).getByRole("button", { name: "Sluiten" }));
  expect(screen.queryByRole("region", { name: "Afgekeurde film" })).not.toBeInTheDocument();
  expect(opener).toHaveFocus();
});

it("says the period, the comparison, the snapshot and the calibration target in the visible lines", () => {
  const days = Array.from({ length: 28 }, (_, index) => ({ day: `2026-10-${String(index + 1).padStart(2, "0")}`, runs: 4, completed: index < 14 ? 1 : 2, retained: 0, failed: 0, savedBytes: 0 }));
  const { container } = render(<StatisticsWorkspace data={payload({ trend: days, assessment: { assessed: 6000, assessedPercent: 88.1, review: 16, deepAnalyzed: 40, hdr: 310, generatedAt: "2026-11-19T06:16:00Z" } })} loading={false} error={null} live={{ audit: { status: "running", percent: 42, completed: 1, total: 2, currentFile: null } } as never} />);
  fireEvent.click(screen.getByText("Bibliotheek en kwaliteit"));
  fireEvent.click(screen.getByText("Dagcijfers en pogingen bekijken"));
  const line = (title: string) => screen.getByRole("heading", { name: title }).closest(".ds-section-header")!.querySelector(".ds-section-header__copy > p")!.textContent;
  // 14 days of 2 against 14 days of 1: +14, in the one visible line.
  expect(line("Encode-activiteit")).toContain("+14 afgerond tegenover de vorige periode");
  // Kwaliteitsmetingen sits next to a 7/14/30 period picker: it says its own window.
  expect(line("Kwaliteitsmetingen")).toContain("laatste 30 dagen");
  expect(line("Kwaliteitsmetingen")).toContain("0 van 10 metingen");
  // While the analysis runs, the last snapshot is still said.
  expect(line("Bronkwaliteit")).toMatch(/Bronanalyse actief: 42%.*laatste snapshot/);
  // A Tdarr task is not a funnel stage.
  // The ledger's open runs are not "nu bezig": what runs now is said in Verwerking, from Tdarr itself.
  expect(container.querySelector(".stats-metric-row")).toHaveTextContent("Zonder eindstatus");
  expect(container.querySelector(".stats-metric-row")).not.toHaveTextContent("nu bezig");
});

it("uses the plotted days for both totals and makes every day a button with its date and gain", () => {
  const trend = Array.from({ length: 14 }, (_, i) => ({
    day: `2026-10-${String(i + 1).padStart(2, "0")}`,
    runs: i === 13 ? 0 : 6, completed: i === 13 ? 0 : 4, retained: i === 13 ? 0 : 2,
    failed: 0, savedBytes: i === 13 ? 0 : 2_000_000_000,
  }));
  render(<StatisticsWorkspace data={payload({ trend })} loading={false} error={null} live={null} />);
  const totals = screen.getByLabelText("Resultaten in deze periode");
  expect(totals.querySelectorAll("dt")).toHaveLength(2);
  expect(totals).toHaveTextContent("26 GB");
  expect(totals).toHaveTextContent("52");
  fireEvent.change(screen.getByRole("combobox", { name: /Periode/ }), { target: { value: "7" } });
  expect(totals).toHaveTextContent("12 GB");
  expect(totals).toHaveTextContent("24");
  const days = within(screen.getByRole("group", { name: "Vrijgekomen per dag" })).getAllByRole("button");
  expect(days).toHaveLength(7);
  expect(days[0]).toHaveAccessibleName("8 okt: 2 GB vrijgekomen");
  // A day without any outcome was not measured: it says so and never "0 B".
  expect(days[6]).toHaveAccessibleName("14 okt: geen meting");
  expect(days[6]!.textContent).not.toMatch(/0 B/);
  // One stop in the tab order; the arrow keys walk the days.
  expect(days.filter((day) => day.tabIndex === 0)).toHaveLength(1);
  expect(days[6]).toHaveAttribute("tabindex", "0");
  fireEvent.click(days[1]!);
  expect(days[1]).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText(/^9 okt · 2 GB · 4 afgerond · 2 behouden/)).toBeInTheDocument();
  fireEvent.keyDown(days[1]!, { key: "End" });
  expect(days[6]).toHaveFocus();
  expect(days[6]).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText(/^14 okt · geen meting/)).toBeInTheDocument();
  fireEvent.keyDown(days[6]!, { key: "ArrowLeft" });
  expect(days[5]).toHaveFocus();
});

it("shows freed space as the empty part of what was converted, never as a share of the library", () => {
  const data = payload({ processing: { ...payload().processing, verifiedConversions: 900, sourceBytes: 21_000_000_000_000, outputBytes: 12_600_000_000_000, savedBytes: 8_400_000_000_000 } });
  render(<StatisticsWorkspace data={{ ...data, library: { ...data.library, totalBytes: 60_000_000_000_000 } }} loading={false} error={null} live={null} />);
  const bar = screen.getByRole("img", { name: "8,4 TB vrijgekomen van 21 TB die is omgezet" });
  // What is left is filled, what came free is the open area after it.
  expect(bar.querySelector(".stats-gain__rest")).toHaveStyle({ width: "60%" });
  expect(bar.querySelector(".stats-gain__rest")).toHaveTextContent("12,6 TB in AV1");
  expect(bar.querySelector(".stats-gain__free")).toHaveTextContent("8,4 TB vrijgekomen");
  // The library (60 TB) is not the whole of this bar.
  expect(bar.textContent).not.toContain("60 TB");
});

it("says there is no proven gain yet instead of drawing an empty bar", () => {
  const data = payload({ processing: { ...payload().processing, verifiedConversions: 0, sourceBytes: 0, outputBytes: 0, savedBytes: 0 } });
  render(<StatisticsWorkspace data={data} loading={false} error={null} live={null} />);
  expect(screen.getByText("Nog geen bewezen winst")).toBeInTheDocument();
  expect(screen.queryByRole("img", { name: /vrijgekomen/ })).not.toBeInTheDocument();
  expect(document.querySelector(".stats-gain__rest, .stats-gain__free")).toBeNull();
});

it("does not inflate a small share, fabricate scores or display a bar for an idle day", () => {
  const data = payload();
  const { container } = render(<StatisticsWorkspace data={payload({
    trend: [{ day: "2026-11-01", runs: 0, completed: 0, retained: 0, failed: 0, savedBytes: 0 }],
    distributions: { ...data.distributions, codecs: [{ key: "MPEG-2", files: 1, bytes: 42, percent: 0.1 }] },
    vmafTrend: [{ day: "2026-11-01", measured: 0, averageScore: null, minimumScore: null, failed: 0 }],
  })} loading={false} error={null} live={null} />);
  expect(screen.getByText(/Nog geen uitkomsten/)).toBeInTheDocument();
  expect(container.querySelector(".stats-distribution__track span")).toHaveStyle({ width: "0.1%" });
  expect(container.querySelectorAll(".stats-vmaf-chart rect")).toHaveLength(0);
  expect(screen.getByRole("button", { name: "1 nov: geen meting" })).toBeInTheDocument();
  expect(screen.getByRole("slider", { name: "Metingen per dag" })).toHaveAttribute("aria-valuetext", expect.stringContaining("VMAF —"));
});

it("returns to the trend on repeated requests after the data arrives", () => {
  const previous = location.href;
  history.replaceState({}, "", "/statistics#stats-trend-title");
  try {
    const props = { data: payload(), error: null, live: null, loading: false };
    const { rerender } = render(<StatisticsWorkspace {...props} data={null} loading sectionRequest={1} />);
    rerender(<StatisticsWorkspace {...props} sectionRequest={1} />);
    const heading = document.getElementById("stats-trend-title")!;
    expect(heading).toHaveFocus();
    heading.blur();
    rerender(<StatisticsWorkspace {...props} sectionRequest={2} />);
    expect(heading).toHaveFocus();
  } finally {
    history.replaceState({}, "", previous);
  }
});

it("shows the same open decisions as Overzicht and Kwaliteit instead of a separate review heuristic", () => {
  const { container } = render(<StatisticsWorkspace data={payload()} loading={false} error={null} live={null} openDecisions={6938} />);
  const radar = container.querySelector(".stats-quality-radar")!;
  expect(radar).toHaveTextContent("6.938Open beslissingen");
  expect(radar).not.toHaveTextContent("Te controleren");
});

it("keeps historical failed attempts as a quiet note under Voltooid, not as a headline figure", () => {
  const { container } = render(<StatisticsWorkspace data={payload()} loading={false} error={null} live={null} />);
  const row = container.querySelector(".stats-metric-row")!;
  const headlines = [...row.querySelectorAll("strong, dt, .stat__label, span")].map((node) => node.textContent?.trim());
  expect(headlines).not.toContain("Mislukt");
  expect(row).toHaveTextContent(/historische mislukte pogingen/);
});
