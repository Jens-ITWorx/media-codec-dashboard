import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReleaseEstimatePanel } from "../components/ReleaseEstimatePanel";
import type { ReleaseEstimateResult } from "../lib/api";
import { parseSizeInput } from "../lib/formatters";

const release: ReleaseEstimateResult["release"] = {
  name: "Example.Movie.1996.2160p.UHD.BluRay.x265-GRP", source: "uhd-bluray", codec: "h265", width: null, height: null,
  resolutionClass: 2160, fps: null, videoBitrateBps: 50_711_000, totalBitrateBps: null, sourceBitrateBps: 76_981_000,
  crf: 13.9, sizeBytes: 36_248_000_000, durationSeconds: 5700, perEpisode: false, hdr: ["DV", "HDR10"], hdrStated: true, dvProfile: null, edition: null, aiMarkers: [],
  audio: { codecs: [], atmos: false, channels: null }, subtitles: { stated: false, dutch: false }, gpuEncoded: false,
};
const library: NonNullable<ReleaseEstimateResult["library"]> = {
  label: "Example Movie 1996", codec: "hevc", resolutionClass: 1080, hdr: [], hdrKnown: true, videoBitrateBps: 8_100_000,
  totalBitrateBps: null, sizeBytes: 9_000_000_000, durationSeconds: 5700, sourceTier: "WEB-DL", episodes: null, dvOnly: false, fps: 23.976, edition: null,
  audio: null, audit: null, preserved: null, transcode: null, av1Health: null, efficiency: null,
};
const matched: ReleaseEstimateResult = {
  release, library,
  match: { status: "matched", candidates: [{ key: "media:7", label: "Example Movie 1996 · 1080p · Radarr" }], selected: "media:7", note: null },
  verdict: { kind: "promising", reasons: ["Hogere resolutie (2160p tegenover 1080p)", "Voegt DV en HDR10 toe"] },
};

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function fill(name: string, nfo = "", size = "") {
  fireEvent.change(screen.getByLabelText("Releasenaam"), { target: { value: name } });
  fireEvent.change(screen.getByLabelText("NFO-tekst"), { target: { value: nfo } });
  fireEvent.change(screen.getByLabelText("Grootte (optioneel)"), { target: { value: size } });
  fireEvent.click(screen.getByRole("button", { name: "Inschatten" }));
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); window.localStorage.clear(); });

describe("parseSizeInput", () => {
  it("reads sizes the way trackers write them", () => {
    expect(parseSizeInput("36,2 GB")).toBe(36_200_000_000);
    expect(parseSizeInput("1.03 GiB")).toBe(Math.round(1.03 * 2 ** 30));
    expect(parseSizeInput("900MB")).toBe(900_000_000);
    expect(parseSizeInput("8,734 MB")).toBe(8_734_000_000);
    expect(parseSizeInput("abc")).toBeNull();
    expect(parseSizeInput("")).toBeNull();
  });

  // The same cases as the NFO sizes in backend/src/test/releaseNfo.test.ts: both sides read a size alike.
  it.each([
    ["36,2 GB", 36_200_000_000], ["36.2 GB", 36_200_000_000], ["1.03 GiB", Math.round(1.03 * 2 ** 30)], ["900MB", 900_000_000],
    ["4.592 GiB", Math.round(4.592 * 2 ** 30)], ["4,592 GiB", Math.round(4.592 * 2 ** 30)], ["65.690 GB", 65_690_000_000], ["1.234 TB", 1_234_000_000_000],
    ["8,734 MB", 8_734_000_000], ["8.734 MB", 8_734_000_000], ["8 734 MB", 8_734_000_000], ["36.248 MB", 36_248_000_000], ["8.734,5 MB", 8_734_500_000], ["8,734.5 MB", 8_734_500_000],
    ["1.234.567 KB", 1_234_567_000], ["1,234,567 KB", 1_234_567_000], ["0.856 GB", 856_000_000], ["0,856 GB", 856_000_000], ["1 234,5 GB", 1_234_500_000_000],
    ["1.2.3 GB", null], ["1,234.5,6 GB", null], ["0 GB", null],
  ])("reads the size %j", (value, bytes) => {
    expect(parseSizeInput(value)).toBe(bytes);
  });
});

describe("ReleaseEstimatePanel", () => {
  it("sends the pasted release and shows the estimate next to your version", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(matched));
    render(<ReleaseEstimatePanel />);
    fill("Example.Movie.1996.2160p.UHD.BluRay.x265-GRP", "Video | CRF 13.9", "36,2 GB");
    expect(await screen.findByText("Kansrijk")).toBeInTheDocument();
    expect(screen.getByTestId("release-estimate-verdict")).toHaveTextContent("Kansrijk · inschatting, niet gemeten");
    expect(screen.getByText("Voegt DV en HDR10 toe")).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /^Resolutie/ })).toHaveTextContent("Resolutie2160p1080p");
    expect(screen.getByRole("row", { name: /^HDR/ })).toHaveTextContent("HDRDV + HDR10geen (SDR)");
    expect(screen.getByRole("row", { name: /^Bron/ })).toHaveTextContent("BronUHD Blu-rayWEB-DL");
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("/api/platform/release-estimate");
    expect(JSON.parse(String(init?.body))).toEqual({ releaseName: "Example.Movie.1996.2160p.UHD.BluRay.x265-GRP", nfo: "Video | CRF 13.9", sizeBytes: 36_200_000_000 });
  });

  it("says what the NFO does not give", async () => {
    const bare: ReleaseEstimateResult = { ...matched, release: { ...release, codec: null, crf: null, videoBitrateBps: null, sourceBitrateBps: null, sizeBytes: null, hdr: [], hdrStated: false } };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(bare));
    render(<ReleaseEstimatePanel />);
    fill("Example.Movie.1996.2160p.UHD.BluRay-GRP");
    expect(await screen.findByRole("row", { name: /^HDR/ })).toHaveTextContent("HDRniet in NFO");
    expect(screen.getByRole("row", { name: /^Grootte/ })).toHaveTextContent("Grootteniet in NFO");
  });

  it("asks which version you mean and sends the choice", async () => {
    const ambiguous: ReleaseEstimateResult = {
      release, library: null, verdict: null,
      match: { status: "ambiguous", selected: null, note: null, candidates: [{ key: "media:1", label: "Example Show S03E05 · 1080p · Sonarr" }, { key: "media:2", label: "Example Show S03E05 · 2160p · Sonarr 4K" }] },
    };
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply(ambiguous)).mockResolvedValueOnce(reply(matched));
    render(<ReleaseEstimatePanel />);
    fill("Example.Show.S03E05.2160p.WEB-DL-GRP");
    fireEvent.click(await screen.findByLabelText("Example Show S03E05 · 2160p · Sonarr 4K"));
    await screen.findByText("Kansrijk");
    expect(JSON.parse(String(fetch.mock.calls[1]![1]?.body))).toMatchObject({ target: "media:2" });
  });

  it("explains a release that is not in the library", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(reply({ release, library: null, verdict: null, match: { status: "not-found", candidates: [], selected: null } }));
    render(<ReleaseEstimatePanel />);
    fill("Other.Movie.2001.1080p-GRP");
    expect(await screen.findByText("Niet gevonden in je bibliotheek. Pas de releasenaam aan.")).toBeInTheDocument();
  });

  it("refuses a size it cannot read without sending anything", () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    render(<ReleaseEstimatePanel />);
    fill("Example.Movie.1996.1080p-GRP", "", "groot");
    expect(screen.getByRole("alert")).toHaveTextContent("Grootte niet herkend");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shows a server error", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(reply({ error: "Invalid request" }, 400));
    render(<ReleaseEstimatePanel />);
    fill("Example.Movie.1996.1080p-GRP");
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
  });
});

describe("ReleaseEstimatePanel v2", () => {
  it("shows the match note, the Dolby Vision profile and a different cut", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(reply({
      ...matched,
      release: { ...release, hdr: ["DV"], dvProfile: 5, edition: "Extended" },
      match: { ...matched.match, note: "Jaartal wijkt één jaar af (1996 in de release, 1995 in je bibliotheek)" },
    }));
    render(<ReleaseEstimatePanel />);
    fill("Example.Movie.1996.Extended.2160p.WEB-DL.DV.x265-GRP");
    expect(await screen.findByText("Jaartal wijkt één jaar af (1996 in de release, 1995 in je bibliotheek)")).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /^HDR/ })).toHaveTextContent("HDRDV (profiel 5)geen (SDR)");
    expect(screen.getByRole("row", { name: /^Versie/ })).toHaveTextContent("VersieExtendedniet genoemd");
  });

  it("keeps estimates of the same title side by side, without the NFO text", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply(matched))
      .mockResolvedValueOnce(reply({ ...matched, release: { ...release, name: "Example.Movie.1996.2160p.WEB-DL.x265-OTHER", source: "web", videoBitrateBps: 15_000_000 }, verdict: { kind: "doubtful", reasons: ["x"] } }));
    render(<ReleaseEstimatePanel />);
    fill("Example.Movie.1996.2160p.UHD.BluRay.x265-GRP", "secret nfo text");
    await screen.findByText("Kansrijk");
    fill("Example.Movie.1996.2160p.WEB-DL.x265-OTHER", "secret nfo text");
    const table = await screen.findByRole("table", { name: "Naast elkaar: Example Movie 1996" });
    expect(table).toHaveTextContent("Jouw versie");
    expect(table).toHaveTextContent("Example.Movie.1996.2160p.UHD.BluRay.x265-GRP");
    expect(table).toHaveTextContent("Example.Movie.1996.2160p.WEB-DL.x265-OTHER");
    expect(screen.getByRole("row", { name: /^Oordeel/ })).toHaveTextContent("Oordeel—KansrijkTwijfelachtig");
    expect(window.localStorage.getItem("mcd.releaseEstimates.v1")).not.toContain("secret nfo text");
  });

  it("restores the list after a reload and removes one or all", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply(matched))
      .mockResolvedValueOnce(reply({ ...matched, release: { ...release, name: "Example.Movie.1996.1080p.BluRay.x264-THIRD" } }));
    const first = render(<ReleaseEstimatePanel />);
    fill("Example.Movie.1996.2160p.UHD.BluRay.x265-GRP");
    await screen.findByText("Kansrijk");
    first.unmount();
    render(<ReleaseEstimatePanel />);
    expect(screen.getByRole("heading", { name: "Eerdere inschattingen" })).toBeInTheDocument();
    fill("Example.Movie.1996.1080p.BluRay.x264-THIRD");
    await screen.findByRole("table", { name: "Naast elkaar: Example Movie 1996" });
    fireEvent.click(screen.getByRole("button", { name: "Verwijder Example.Movie.1996.2160p.UHD.BluRay.x265-GRP (tegenover Example Movie 1996)" }));
    expect(screen.queryByRole("table", { name: /Naast elkaar/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Lijst wissen" }));
    expect(screen.queryByRole("heading", { name: "Eerdere inschattingen" })).not.toBeInTheDocument();
    expect(window.localStorage.getItem("mcd.releaseEstimates.v1")).toBeNull();
  });
});

describe("ReleaseEstimatePanel v2 review findings", () => {
  it("ignores a damaged stored list instead of failing", () => {
    window.localStorage.setItem("mcd.releaseEstimates.v1", JSON.stringify([{ name: "x", key: "media:1", libraryLabel: "X", verdict: null, release: { hdr: {} }, library: null }]));
    render(<ReleaseEstimatePanel />);
    expect(screen.getByRole("heading", { name: "Release inschatten" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Eerdere inschattingen" })).not.toBeInTheDocument();
  });

  it("keeps the on-screen list when the browser refuses to store it", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("QuotaExceededError"); });
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply(matched))
      .mockResolvedValueOnce(reply({ ...matched, release: { ...release, name: "Example.Movie.1996.1080p.BluRay.x264-THIRD" } }));
    render(<ReleaseEstimatePanel />);
    fill("Example.Movie.1996.2160p.UHD.BluRay.x265-GRP");
    await screen.findByText("Kansrijk");
    fill("Example.Movie.1996.1080p.BluRay.x264-THIRD");
    expect(await screen.findByRole("table", { name: "Naast elkaar: Example Movie 1996" })).toBeInTheDocument();
  });

  it("keeps keyboard focus in the list after removing an estimate", async () => {
    const names = ["Example.Movie.1996.2160p.UHD.BluRay.x265-GRP", "Example.Movie.1996.1080p.BluRay.x264-SECOND", "Example.Movie.1996.1080p.BluRay.x264-THIRD"];
    const fetch = vi.spyOn(globalThis, "fetch");
    for (const name of names) fetch.mockResolvedValueOnce(reply({ ...matched, release: { ...release, name } }));
    render(<ReleaseEstimatePanel />);
    for (const name of names) {
      fill(name);
      await screen.findByRole("button", { name: `Verwijder ${name} (tegenover Example Movie 1996)` });
    }
    const remove = (name: string) => screen.getByRole("button", { name: `Verwijder ${name} (tegenover Example Movie 1996)` });
    fireEvent.click(remove(names[1]!));
    await waitFor(() => expect(remove(names[2]!)).toHaveFocus());
    fireEvent.click(remove(names[2]!));
    await waitFor(() => expect(remove(names[0]!)).toHaveFocus());
    fireEvent.click(remove(names[0]!));
    await waitFor(() => expect(screen.getByLabelText("Releasenaam")).toHaveFocus());
  });

  it("puts keyboard focus on the release name after clearing the list", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(matched));
    render(<ReleaseEstimatePanel />);
    fill("Example.Movie.1996.2160p.UHD.BluRay.x265-GRP");
    await screen.findByText("Kansrijk");
    fireEvent.click(screen.getByRole("button", { name: "Lijst wissen" }));
    await waitFor(() => expect(screen.getByLabelText("Releasenaam")).toHaveFocus());
  });

  it("names the version in the remove button", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(matched));
    render(<ReleaseEstimatePanel />);
    fill("Example.Movie.1996.2160p.UHD.BluRay.x265-GRP");
    await screen.findByText("Kansrijk");
    expect(screen.getByRole("button", { name: "Verwijder Example.Movie.1996.2160p.UHD.BluRay.x265-GRP (tegenover Example Movie 1996)" })).toBeInTheDocument();
  });
});

describe("ReleaseEstimatePanel v3", () => {
  it("shows the audio of both versions only when one of them is known", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply({
        ...matched,
        release: { ...release, audio: { codecs: ["TrueHD", "AC3"], atmos: true, channels: 8 } },
        library: { ...library, audio: { codecs: ["AC3"], channels: 6, atmos: null } },
      }))
      .mockResolvedValueOnce(reply({ ...matched, release: { ...release, name: "Example.Movie.1996.1080p.BluRay.x264-THIRD" } }));
    render(<ReleaseEstimatePanel />);
    fill("Example.Movie.1996.2160p.UHD.BluRay.TrueHD.7.1.Atmos.x265-GRP");
    expect(await screen.findByRole("row", { name: /^Audio/ })).toHaveTextContent("AudioTrueHD Atmos, AC3 · 7.1AC3 · 5.1");
    fill("Example.Movie.1996.1080p.BluRay.x264-THIRD");
    await waitFor(() => expect(screen.getAllByRole("row", { name: /^Audio/ })).toHaveLength(1));
    expect(screen.getByRole("table", { name: "Naast elkaar: Example Movie 1996" })).toHaveTextContent("niet in NFO");
  });

  it("still shows estimates kept before audio was compared", () => {
    const rows = { resolution: "2160p", hdr: "HDR10", edition: "niet genoemd", video: "HEVC", source: "WEB", size: "10 GB" };
    window.localStorage.setItem("mcd.releaseEstimates.v1", JSON.stringify([
      { name: "Old.Release.A", key: "media:7", libraryLabel: "Example Movie 1996", verdict: "doubtful", release: rows, library: rows, savedAt: "2026-12-22T00:00:00Z" },
      { name: "Old.Release.B", key: "media:7", libraryLabel: "Example Movie 1996", verdict: "promising", release: rows, library: rows, savedAt: "2026-12-22T00:00:00Z" },
    ]));
    render(<ReleaseEstimatePanel />);
    expect(screen.getByRole("table", { name: "Naast elkaar: Example Movie 1996" })).toBeInTheDocument();
    expect(screen.queryByRole("row", { name: /^Audio/ })).not.toBeInTheDocument();
  });
});

describe("ReleaseEstimatePanel: what your file really is", () => {
  it("shows a platform transcode, its encoder and score as the source of your version", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(reply({
      ...matched,
      library: { ...library, sourceTier: "REMUX", transcode: { encoder: "av1_nvenc", gpu: true, sourceCodec: "h264", sourceSizeBytes: 14_200_000_000, metric: { name: "VMAF", score: 96.13, passed: true }, share: null, sourceWeight: null } },
    }));
    render(<ReleaseEstimatePanel />);
    fill("Example.Movie.1996.2160p.UHD.BluRay.x265-GRP");
    expect(await screen.findByRole("row", { name: /^Bron/ })).toHaveTextContent("BronUHD Blu-rayGPU-transcode (av1_nvenc) van REMUX (H.264, 14,2 GB) · VMAF 96,1");
    expect(screen.getByTestId("release-estimate-basis"))
      .toHaveTextContent("Vergeleken met de bron van jouw versie: REMUX · H.264 · 14,2 GB. Een nieuwe download wordt ook weer omgezet, dus telt welke bron beter is.");
  });

  it("compares with your version itself when its conversion was not measured, or failed the measurement", async () => {
    const transcode = { encoder: "av1_nvenc", gpu: true, sourceCodec: "h264", sourceSizeBytes: 14_200_000_000, metric: null, share: null, sourceWeight: null };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(reply({ ...matched, library: { ...library, transcode } }));
    render(<ReleaseEstimatePanel />);
    fill("Example.Movie.1996.2160p.UHD.BluRay.x265-GRP");
    expect(await screen.findByTestId("release-estimate-basis"))
      .toHaveTextContent("Vergeleken met jouw versie zelf: de omzetting is niet gemeten tegenover de bron.");
    fetchMock.mockResolvedValue(reply({ ...matched, library: { ...library, transcode: { ...transcode, metric: { name: "VMAF", score: 88.4, passed: false } } } }));
    fill("Example.Movie.1996.2160p.UHD.BluRay.x265-OTHER");
    await waitFor(() => expect(screen.getByTestId("release-estimate-basis"))
      .toHaveTextContent("Vergeleken met jouw versie zelf: de omzetting haalde de meting tegenover de bron niet."));
  });

  it("says a season is not measured as a whole", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(reply({
      ...matched,
      library: { ...library, transcode: { encoder: null, gpu: null, sourceCodec: "h264", sourceSizeBytes: null, metric: null, share: "2 van 3 afleveringen", sourceWeight: null } },
    }));
    render(<ReleaseEstimatePanel />);
    fill("Example.Movie.1996.2160p.UHD.BluRay.x265-GRP");
    expect(await screen.findByTestId("release-estimate-basis"))
      .toHaveTextContent("Vergeleken met jouw versie zelf: niet elke aflevering is omgezet en gemeten tegenover haar bron.");
  });

  it("says nothing about the comparison for a file that was never converted", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(matched));
    render(<ReleaseEstimatePanel />);
    fill("Example.Movie.1996.2160p.UHD.BluRay.x265-GRP");
    await screen.findByTestId("release-estimate-verdict");
    expect(screen.queryByTestId("release-estimate-basis")).not.toBeInTheDocument();
  });

  it("names a conversion without a recorded encoder", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(reply({
      ...matched,
      library: { ...library, transcode: { encoder: null, gpu: null, sourceCodec: null, sourceSizeBytes: null, metric: null, share: "2 van 3 afleveringen", sourceWeight: null } },
    }));
    render(<ReleaseEstimatePanel />);
    fill("Example.Movie.1996.2160p.UHD.BluRay.x265-GRP");
    expect(await screen.findByRole("row", { name: /^Bron/ })).toHaveTextContent("BronUHD Blu-rayOmgezet door het platform van WEB-DL · 2 van 3 afleveringen");
  });
});
