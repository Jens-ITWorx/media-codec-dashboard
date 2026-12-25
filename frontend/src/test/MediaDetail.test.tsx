import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MediaDetail } from "../components/MediaDetail";
import { apiFetch } from "../lib/auth";
import type { DashboardItem } from "../lib/types";

afterEach(() => { cleanup(); vi.mocked(apiFetch).mockReset(); });

vi.mock("../lib/auth", async (original) => ({ ...await original<typeof import("../lib/auth")>(), apiFetch: vi.fn() }));

describe("MediaDetail shared evidence header", () => {
  it("keeps exact media identity and does not promote library metadata into quality evidence", () => {
    const item: DashboardItem = {
      id: 42,
      source: "sonarr",
      mediaType: "episode",
      title: "Example episode",
      path: "/media/show/episode.mkv",
      codecRaw: "HEVC",
      codecNormalized: "h265",
      status: "non-av1",
      resolution: "1080p",
      sizeBytes: 1_000_000,
      lastImportedAt: "2026-10-10T00:00:00Z",
      lifecycle: { detail: "Wacht op broncontrole", label: "Audit in behandeling", reportItemId: "report-42", stage: "audit-pending" },
    };
    render(<MediaDetail item={item} />);
    const dossier = screen.getByRole("region", { name: "Gedeeld media- en kwaliteitsdossier" });
    expect(dossier).toHaveTextContent("Example episode");
    expect(dossier).toHaveTextContent(/Media-ID\s*42/);
    expect(dossier).toHaveTextContent("HDR onbekend");
    expect(dossier).not.toHaveTextContent("Audit in behandeling");
    expect(dossier).toHaveTextContent("BronbesluitOnbekend");
    expect(dossier).toHaveTextContent("AfspeelcompatibiliteitOnbekend");
    expect(dossier).toHaveTextContent("Geen omzetting gekoppeld aan deze versie");
  });

  it("renders only exact-ID quality evidence for source, playback, decision and attempt", () => {
    const item: DashboardItem = {
      id: 77,
      source: "radarr",
      mediaType: "movie",
      title: "Evidence-backed film",
      path: "/library/film.mkv",
      codecRaw: "library-codec-must-not-win",
      codecNormalized: "h264",
      status: "non-av1",
      resolution: "720p",
      sizeBytes: 123,
      lastImportedAt: "2026-10-01T00:00:00Z",
      qualityEvidence: {
        reportItemId: "quality-report-77",
        source: { codec: "HEVC Main10", hdr: "Dolby Vision Profile 8", resolution: "2160p", tier: "UHD Remux", confidence: "high", sizeBytes: 42_000_000_000, importedAt: "2026-10-12T09:30:00Z" },
        decision: { label: "Bron behouden", reason: "Compatibele basislaag aangetroffen", evidenceLevel: "Exacte streaminspectie" },
        playbackStatus: "hdr10-base",
        attempt: { id: "run-77", current: true, state: "completed", terminalOutcome: "retained", completedAt: "2026-10-13T11:00:00Z", comparisonCount: 2, comparisonFailures: 0, streamValidationPassed: true },
      },
    };
    render(<MediaDetail item={item} />);
    const dossier = screen.getByRole("region", { name: "Gedeeld media- en kwaliteitsdossier" });
    expect(dossier).toHaveTextContent("Codec HEVC Main10");
    expect(dossier).toHaveTextContent("HDR Dolby Vision Profile 8");
    expect(dossier).toHaveTextContent("AfspeelcompatibiliteitHDR10-basislaag bevestigd");
    expect(dossier).toHaveTextContent("Bron behouden");
    expect(dossier).toHaveTextContent("Exacte streaminspectie");
    expect(dossier).toHaveTextContent("Actuele generatie · Bewust behouden");
    expect(dossier).toHaveTextContent("run-77");
    expect(dossier).not.toHaveTextContent("library-codec-must-not-win");
    expect(dossier).not.toHaveTextContent("quality-report-42");
  });

  it("does not carry library lifecycle or unlinked source proof into the history dossier", async () => {
    const evidenceBody = JSON.stringify({
      mediaId: 84,
      currentRunId: "later-ledger-run",
      attempts: [{ id: "later-ledger-run", current: true, state: "completed", terminalOutcome: "completed", createdAt: "2026-10-18T12:00:00Z", sourceSizeBytes: 500, outputSizeBytes: 300, comparisons: [], validation: null }],
      page: { offset: 0, total: 1, hasMore: false },
    });
    // Every call needs its own Response: the history tab also loads the timeline.
    vi.mocked(apiFetch).mockImplementation(async (input) => String(input).includes("/timeline")
      ? new Response(JSON.stringify({ mediaId: 84, events: [], truncated: false }), { status: 200, headers: { "Content-Type": "application/json" } })
      : new Response(evidenceBody, { status: 200, headers: { "Content-Type": "application/json" } }));
    const item: DashboardItem = {
      id: 84,
      source: "radarr",
      mediaType: "movie",
      title: "Unlinked film",
      path: "/library/unlinked.mkv",
      codecRaw: "library HEVC",
      status: "non-av1",
      resolution: "1080p",
      lifecycle: { detail: "Lifecycle fallback must not appear", label: "Lifecycle label must not appear", reportItemId: "lifecycle-report-84", stage: "audit-pending" },
      qualityEvidence: {
        reportItemId: "quality-report-84",
        source: { codec: "Quality HEVC", hdr: "HDR10", resolution: "2160p", tier: "UHD", confidence: "high", sizeBytes: 900, importedAt: "2026-10-10T00:00:00Z" },
        decision: { label: "Quality decision must not appear in history", reason: "Exact proof belongs to the report only", evidenceLevel: "Exacte inspectie" },
        playbackStatus: "dolby-vision-only",
        attempt: null,
      },
    };
    render(<MediaDetail item={item} />);
    fireEvent.click(screen.getByRole("tab", { name: "Geschiedenis" }));
    const ledger = await screen.findByRole("region", { name: "Pogingen en meetbewijs" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Meer pogingen" })).toBeDisabled());
    const dossier = within(ledger).getByRole("region", { name: "Gedeeld media- en kwaliteitsdossier" });
    expect(dossier).toHaveTextContent("Rapport-IDquality-report-84");
    expect(dossier).toHaveTextContent("Codec onbekend");
    expect(dossier).toHaveTextContent("HDR onbekend");
    expect(dossier).toHaveTextContent("BronbesluitOnbekend");
    expect(dossier).toHaveTextContent("AfspeelcompatibiliteitOnbekend");
    expect(dossier).not.toHaveTextContent("Lifecycle label must not appear");
    expect(dossier).not.toHaveTextContent("Quality HEVC");
    expect(dossier).not.toHaveTextContent("Quality decision must not appear in history");
    expect(dossier).not.toHaveTextContent("lifecycle-report-84");
  });
});

describe("MediaDetail without repeated facts (Afwerking slice 2)", () => {
  const item: DashboardItem = {
    id: 7,
    source: "radarr",
    mediaType: "movie",
    title: "Arrival",
    secondaryTitle: "2016",
    path: "/media/movies/arrival.mkv",
    codecRaw: "x265",
    codecNormalized: "h265",
    status: "non-av1",
    resolution: "2160p",
    qualityProfile: "UHD",
    sizeBytes: 21_500_000_000,
    lastImportedAt: "2026-10-10T00:00:00Z",
    priorityBand: "critical",
    priorityScore: 92,
    priorityReasons: ["Bekende niet-AV1-codec biedt een opslagkans", "HEVC/H.265 biedt een gerichte opslagkans", "Zeer groot bestand boven 20 GB", "4K/UHD-bron", "1080p-bron"],
  } as DashboardItem;
  const panel = () => screen.getByLabelText("Mediadetails");
  const count = (text: string | RegExp) => within(panel()).queryAllByText(text).length;

  it("states each fact once in the hero and the Details tab", () => {
    render(<MediaDetail item={item} />);
    // The status pill already says Niet-AV1: the reason that only restates it is left out; the others stay.
    expect(panel()).not.toHaveTextContent("Bekende niet-AV1-codec biedt een opslagkans");
    expect(count("HEVC/H.265 biedt een gerichte opslagkans")).toBe(1);
    // Resolution, size, source app, title context and priority band each appear once.
    expect(count("2160p")).toBe(1);
    expect(count("Radarr")).toBe(1);
    expect(count("2016")).toBe(1);
    expect(count("Kritiek")).toBe(1);
    expect(within(panel()).queryAllByText(/21,5 GB|20,0 GB|21\.5 GB/).length).toBe(1);
    // Unique facts stay: path, import moment, media id and the codec as the source reported it.
    const details = screen.getByRole("tabpanel");
    expect(details).toHaveTextContent("/media/movies/arrival.mkv");
    expect(details).toHaveTextContent(/Media-ID\s*7/);
    expect(details).toHaveTextContent("x265");
    expect(within(panel()).getByText("UHD")).toBeInTheDocument();
  });

  it("does not repeat the processing status or the reasons of the hero on the Besluit tab", () => {
    vi.mocked(apiFetch).mockImplementation(() => new Promise(() => undefined));
    render(<MediaDetail item={item} />);
    fireEvent.click(screen.getByRole("tab", { name: "Besluit" }));
    expect(count(/Deze codec kan mogelijk kleiner/)).toBe(1);
    // The hero shows three reasons; the tab lists only what the hero does not show.
    expect(count(/HEVC\/H\.265 biedt een gerichte opslagkans/)).toBe(1);
    expect(count(/1080p-bron/)).toBe(1);
    // Codec and path stand on Details; Besluit does not repeat them.
    const besluit = screen.getByRole("tabpanel");
    expect(besluit).not.toHaveTextContent("Huidige codec");
    expect(besluit).not.toHaveTextContent("/media/movies/arrival.mkv");
  });
});

describe("MediaDetail poster (audit of De plank)", () => {
  const item = {
    codecNormalized: "h265", id: 7, mediaType: "movie", path: "/movies/django.mkv", posterUrl: "https://image.tmdb.org/t/p/original/django.jpg",
    resolution: "2160p", sizeBytes: 60e9, source: "radarr", status: "non-av1", title: "Django Unchained",
  } as DashboardItem;

  it("loads the poster in the small card size, never the 780 px detail size, for a 116 px box", () => {
    const { container } = render(<MediaDetail item={item} />);
    const img = container.querySelector<HTMLImageElement>(".detail-poster img")!;
    expect(img.getAttribute("src")).toContain("variant=card");
    expect(img.getAttribute("src")).not.toContain("variant=detail");
  });

  it("shows the title on a neutral placeholder while the poster loads and after it fails, never an empty box", () => {
    const { container } = render(<MediaDetail item={item} />);
    const poster = container.querySelector<HTMLElement>(".detail-poster")!;
    expect(poster.querySelector(".detail-poster__title")).toHaveTextContent("Django Unchained");
    fireEvent.error(poster.querySelector("img")!);
    expect(poster.querySelector("img")).toBeNull();
    expect(poster.querySelector(".detail-poster__title")).toHaveTextContent("Django Unchained");
    // Without a poster at all the same placeholder stands there.
    cleanup();
    const bare = render(<MediaDetail item={{ ...item, posterUrl: null } as DashboardItem} />).container.querySelector(".detail-poster")!;
    expect(bare.querySelector(".detail-poster__title")).toHaveTextContent("Django Unchained");
  });
});
