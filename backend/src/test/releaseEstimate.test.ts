import { describe, expect, it } from "vitest";
import { codecEfficiency, estimateRelease, GPU_ENCODE_FACTOR, type LibraryFacts } from "../domain/releaseEstimate";
import type { ReleaseFacts } from "../domain/releaseNfo";

function release(overrides: Partial<ReleaseFacts> = {}): ReleaseFacts {
  return {
    name: "Example.Movie.2019.1080p.BluRay.x264-GRP", target: { kind: "movie", title: "example movie", year: 2019 },
    source: "bluray", codec: "h264", width: 1920, height: 1080, resolutionClass: 1080, fps: 23.976,
    videoBitrateBps: null, totalBitrateBps: null, sourceBitrateBps: null, crf: null, sizeBytes: null,
    durationSeconds: null, perEpisode: false, hdr: [], hdrStated: false, dvProfile: null, edition: null, aiMarkers: [],
    audio: { codecs: [], atmos: false, channels: null }, subtitles: { stated: false, dutch: false }, gpuEncoded: false, ...overrides,
  };
}

function library(overrides: Partial<LibraryFacts> = {}): LibraryFacts {
  return {
    label: "Example Movie 2019", codec: "h264", resolutionClass: 1080, hdr: [], hdrKnown: true,
    videoBitrateBps: null, totalBitrateBps: null, sizeBytes: null, durationSeconds: null, sourceTier: "Blu-ray",
    episodes: null, dvOnly: false, fps: null, edition: null, audio: null, audit: null, preserved: null, transcode: null, av1Health: null, efficiency: null, ...overrides,
  };
}

describe("release estimate", () => {
  it("weighs codecs like the source quality audit", () => {
    expect(codecEfficiency("av1")).toBe(1.8);
    expect(codecEfficiency("hevc")).toBe(1.5);
    expect(codecEfficiency("h265")).toBe(1.5);
    expect(codecEfficiency(null)).toBe(0.85);
  });

  it("calls an AI upscale not better, even without a library match", () => {
    const verdict = estimateRelease(release({ aiMarkers: ["AI"] }), null);
    expect(verdict?.kind).toBe("not-better");
    expect(verdict?.reasons[0]).toContain("AI-bewerking of upscale");
  });

  it("gives no verdict without a library match", () => {
    expect(estimateRelease(release(), null)).toBeNull();
  });

  it("finds a higher resolution with Dolby Vision promising", () => {
    const verdict = estimateRelease(release({ resolutionClass: 2160, hdr: ["DV", "HDR10"], hdrStated: true }), library());
    expect(verdict?.kind).toBe("promising");
    expect(verdict?.reasons).toEqual(["Hogere resolutie (2160p tegenover 1080p)", "Voegt DV en HDR10 toe"]);
  });

  it("weighs the bitrate per codec", () => {
    const verdict = estimateRelease(release({ videoBitrateBps: 5_000_000 }), library({ codec: "hevc", videoBitrateBps: 6_000_000 }));
    expect(verdict?.kind).toBe("not-better");
    expect(verdict?.reasons).toEqual(["Videobitrate 44% lager dan jouw versie (gewogen per codec)"]);
  });

  it("finds a remux against a WEB-DL promising", () => {
    const verdict = estimateRelease(release({ source: "remux" }), library({ sourceTier: "WEB-DL" }));
    expect(verdict).toEqual({ kind: "promising", reasons: ["Betere bron (remux tegenover WEB-DL)"] });
  });

  it("counts missing HDR against a release whose NFO states its HDR", () => {
    const verdict = estimateRelease(release({ resolutionClass: 2160, hdrStated: true }), library({ resolutionClass: 2160, hdr: ["HDR10"] }));
    expect(verdict).toEqual({ kind: "not-better", reasons: ["Mist HDR10 van jouw versie"] });
  });

  it("stays doubtful when the release says nothing about HDR", () => {
    const verdict = estimateRelease(release({ resolutionClass: 2160 }), library({ resolutionClass: 2160, hdr: ["HDR10"] }));
    expect(verdict).toEqual({ kind: "doubtful", reasons: ["De release noemt geen HDR; jouw versie heeft HDR10"] });
  });

  it("falls back to the total bitrate from the size and the library runtime", () => {
    const verdict = estimateRelease(release({ sizeBytes: 9_000_000_000 }), library({ totalBitrateBps: 6_000_000, durationSeconds: 6000 }));
    expect(verdict).toEqual({ kind: "promising", reasons: ["Totale bitrate 100% hoger dan jouw versie (gewogen per codec)"] });
  });

  it("does not compare bitrates across resolution classes", () => {
    const verdict = estimateRelease(release({ resolutionClass: 720, videoBitrateBps: 1_000_000 }), library({ videoBitrateBps: 9_000_000 }));
    expect(verdict).toEqual({ kind: "not-better", reasons: ["Lagere resolutie (720p tegenover 1080p)"] });
  });

  it("stays doubtful with mixed signals or none", () => {
    expect(estimateRelease(release({ resolutionClass: 2160, hdrStated: true }), library({ hdr: ["DV"] }))?.kind).toBe("doubtful");
    expect(estimateRelease(release(), library())).toEqual({ kind: "doubtful", reasons: ["Geen duidelijk verschil"] });
  });
});

describe("season packs", () => {
  it("divides a whole-season size by the library season runtime", () => {
    const verdict = estimateRelease(
      release({ target: { kind: "season", title: "example show", season: 2 }, sizeBytes: 48_200_000_000, durationSeconds: 2700 }),
      library({ episodes: 10, durationSeconds: 27_000, totalBitrateBps: 10_000_000 }),
    );
    expect(verdict).toEqual({ kind: "promising", reasons: ["Totale bitrate 43% hoger dan jouw versie (gewogen per codec)"] });
  });

  it("compares a per-episode size with the runtime of one episode", () => {
    const verdict = estimateRelease(
      release({ target: { kind: "season", title: "example show", season: 2 }, sizeBytes: 3_000_000_000, perEpisode: true }),
      library({ episodes: 10, durationSeconds: 24_000, totalBitrateBps: 10_000_000 }),
    );
    expect(verdict).toEqual({ kind: "doubtful", reasons: ["Geen duidelijk verschil"] });
  });
});

describe("v2 rules", () => {
  it("counts Dolby Vision without an HDR10 base against a release", () => {
    const verdict = estimateRelease(release({ source: "web", resolutionClass: 2160, hdr: ["DV"], hdrStated: true, dvProfile: 5 }), library({ resolutionClass: 2160, hdr: ["HDR10"] }));
    expect(verdict).toEqual({ kind: "not-better", reasons: ["Dolby Vision zonder HDR10-basis (profiel 5): speelt niet af op HDR10-apparaten", "Mist HDR10 van jouw versie"] });
  });

  it("flags WEB Dolby Vision without a stated base instead of counting it as a gain", () => {
    const verdict = estimateRelease(release({ source: "web", resolutionClass: 2160, hdr: ["DV"], hdrStated: true }), library({ resolutionClass: 2160 }));
    expect(verdict).toEqual({ kind: "doubtful", reasons: ["Dolby Vision zonder vermelde HDR10-basis; bij WEB is dat vaak profiel 5"] });
  });

  it("values an HDR10 base when your version is Dolby Vision only", () => {
    const verdict = estimateRelease(release({ resolutionClass: 2160, hdr: ["HDR10"], hdrStated: true }), library({ resolutionClass: 2160, hdr: ["DV"], dvOnly: true }));
    expect(verdict).toEqual({ kind: "promising", reasons: ["Heeft een HDR10-basis; jouw versie is Dolby Vision zonder HDR10 en speelt niet af op HDR10-apparaten"] });
  });

  it("does not call a starved higher resolution promising", () => {
    const verdict = estimateRelease(release({ width: 3840, height: 2160, resolutionClass: 2160, videoBitrateBps: 5_000_000, fps: 23.976 }), library());
    expect(verdict).toEqual({ kind: "doubtful", reasons: ["Hogere resolutie (2160p tegenover 1080p), maar zeer lage bitrate voor die resolutie (0,025 bpp/f)"] });
  });

  it("warns about a different runtime", () => {
    const verdict = estimateRelease(release({ durationSeconds: 7200 }), library({ durationSeconds: 6000 }));
    expect(verdict).toEqual({ kind: "doubtful", reasons: ["Speelduur wijkt af (120 min tegenover 100 min): mogelijk een andere versie"] });
  });

  it("names a different edition", () => {
    expect(estimateRelease(release({ edition: "Extended" }), library())?.reasons).toEqual(["Release is de Extended-versie; jouw bestand noemt die versie niet"]);
    expect(estimateRelease(release(), library({ edition: "Extended" }))?.reasons).toEqual(["Jouw bestand is de Extended-versie; de release noemt geen versie"]);
    expect(estimateRelease(release({ edition: "IMAX" }), library({ edition: "IMAX" }))?.reasons).toEqual(["Geen duidelijk verschil"]);
  });
});

describe("v2 review findings: theatrical", () => {
  it("treats a theatrical release as the cut an unmarked file usually is", () => {
    expect(estimateRelease(release({ edition: "Theatrical" }), library())?.reasons).toEqual(["Geen duidelijk verschil"]);
  });
});

describe("v3: audio, your own audit, kept originals and subtitles", () => {
  const audio = (codecs: string[], channels: number | null, atmos: boolean | null = false) => ({ codecs, channels, atmos });

  it("weighs audio channels against your version", () => {
    expect(estimateRelease(release({ audio: { codecs: ["AAC"], atmos: false, channels: 2 } }), library({ audio: audio(["AC3"], 6) }))?.reasons)
      .toContain("Minder audiokanalen (2.0 tegenover 5.1)");
    expect(estimateRelease(release({ audio: { codecs: ["E-AC3"], atmos: false, channels: 6 } }), library({ audio: audio(["AAC"], 2) }))?.reasons)
      .toContain("Meer audiokanalen (5.1 tegenover 2.0)");
  });

  it("weighs lossless audio, but not against a DTS track that may be lossless", () => {
    expect(estimateRelease(release({ audio: { codecs: ["TrueHD", "AC3"], atmos: false, channels: 8 } }), library({ audio: audio(["AC3"], 6) }))?.reasons)
      .toContain("Voegt lossless audio toe (TrueHD)");
    expect(estimateRelease(release({ audio: { codecs: ["E-AC3"], atmos: false, channels: 6 } }), library({ audio: audio(["TrueHD", "AC3"], 8) }))?.reasons)
      .toContain("Mist lossless audio van jouw versie (TrueHD)");
    expect(estimateRelease(release({ audio: { codecs: ["DTS-HD MA"], atmos: false, channels: 6 } }), library({ audio: audio(["DTS"], 6) }))?.reasons.join(" "))
      .not.toContain("lossless");
    expect(estimateRelease(release(), library({ audio: audio(["TrueHD"], 8) }))?.reasons.join(" ")).not.toContain("lossless");
  });

  it("weighs Atmos only when your file name says whether it has it", () => {
    expect(estimateRelease(release({ audio: { codecs: ["TrueHD"], atmos: true, channels: 8 } }), library({ audio: audio(["TrueHD"], 8, false) }))?.reasons)
      .toContain("Voegt Dolby Atmos toe");
    expect(estimateRelease(release({ audio: { codecs: ["TrueHD"], atmos: true, channels: 8 } }), library({ audio: audio(["TrueHD"], 8, null) }))?.reasons.join(" "))
      .not.toContain("Atmos");
    expect(estimateRelease(release({ audio: { codecs: ["E-AC3"], atmos: false, channels: 6 } }), library({ audio: audio(["TrueHD"], 8, true) }))?.reasons)
      .toContain("Mist Dolby Atmos van jouw versie");
  });

  it("names a weak version of yours without counting it as a gain of the release", () => {
    const weak = library({ audit: { priority: "ZEER HOOG", reason: "Lagere brontier volgens bestandsnaam: HDTV", replace: null } });
    const plain = estimateRelease(release(), weak);
    expect(plain?.kind).toBe("doubtful");
    expect(plain?.reasons).toEqual(["Geen duidelijk verschil", "Jouw versie staat in de audit op prioriteit ZEER HOOG voor opnieuw downloaden: Lagere brontier volgens bestandsnaam: HDTV"]);
    const better = estimateRelease(release({ videoBitrateBps: 12_000_000 }), library({ ...weak, videoBitrateBps: 4_000_000 }));
    expect(better?.kind).toBe("promising");
    const replace = estimateRelease(release(), library({ audit: { priority: "MIDDEL", reason: "Niet compatibel: Dolby Vision zonder HDR10-fallback", replace: "required" } }));
    expect(replace?.reasons).toContain("Jouw versie moet volgens de audit vervangen worden: Niet compatibel: Dolby Vision zonder HDR10-fallback");
    expect(estimateRelease(release(), library({ audit: { priority: "MIDDEL", reason: "x", replace: null } }))?.reasons).toEqual(["Geen duidelijk verschil"]);
  });

  it("finds only more bitrate or better audio little gain over a version the audit finds fine", () => {
    const fine = { audit: { priority: "GEEN", reason: null, replace: null } as const };
    const verdict = estimateRelease(release({ videoBitrateBps: 12_000_000, audio: { codecs: ["TrueHD"], atmos: false, channels: 8 } }),
      library({ ...fine, videoBitrateBps: 6_000_000, audio: audio(["AC3"], 6) }));
    expect(verdict?.kind).toBe("doubtful");
    expect(verdict?.reasons).toContain("Jouw versie heeft volgens de audit geen technische waarschuwingen; alleen meer bitrate of betere audio is weinig winst");
    expect(estimateRelease(release({ resolutionClass: 2160, hdr: ["HDR10"], hdrStated: true }), library(fine))?.kind).toBe("promising");
  });

  it("never calls an encode promising against an original kept for quality", () => {
    const kept = library({ preserved: { code: "quality-size-tradeoff", label: "Kwaliteits- of ruimtebesparingsgrens niet haalbaar" } });
    const encode = estimateRelease(release({ source: "web", videoBitrateBps: 20_000_000 }), library({ ...kept, videoBitrateBps: 8_000_000 }));
    expect(encode?.kind).toBe("doubtful");
    expect(encode?.reasons).toContain("Jouw versie is bewust onaangeroerd behouden (Kwaliteits- of ruimtebesparingsgrens niet haalbaar); een encode is daar zelden beter");
    const remux = estimateRelease(release({ resolutionClass: 2160, source: "remux", hdr: ["HDR10"], hdrStated: true }), kept);
    expect(remux?.kind).toBe("promising");
    expect(remux?.reasons).toContain("Jouw versie is bewust onaangeroerd behouden (Kwaliteits- of ruimtebesparingsgrens niet haalbaar)");
    const hdr = estimateRelease(release({ resolutionClass: 2160, source: "web" }), library({ preserved: { code: "dynamic-hdr-protected", label: "Dynamische HDR-metadata is beschermd" } }));
    expect(hdr?.kind).toBe("promising");
    expect(hdr?.reasons).toContain("Jouw versie is bewust onaangeroerd behouden (Dynamische HDR-metadata is beschermd)");
  });

  it("notes Dutch subtitles without weighing them", () => {
    expect(estimateRelease(release({ resolutionClass: 2160, subtitles: { stated: true, dutch: false } }), library())).toEqual({
      kind: "promising", reasons: ["Hogere resolutie (2160p tegenover 1080p)", "Release noemt geen Nederlandse ondertitels"],
    });
    expect(estimateRelease(release({ subtitles: { stated: true, dutch: true } }), library())?.reasons).toEqual(["Geen duidelijk verschil", "Met Nederlandse ondertitels"]);
    expect(estimateRelease(release(), library())?.reasons).toEqual(["Geen duidelijk verschil"]);
  });
});

describe("v3 review findings", () => {
  it("does not hold back a higher resolution or added HDR over an original kept for quality", () => {
    const kept = library({ sourceTier: "WEB-DL", preserved: { code: "quality-size-tradeoff", label: "Kwaliteits- of ruimtebesparingsgrens niet haalbaar" } });
    const upgrade = estimateRelease(release({ resolutionClass: 2160, source: "uhd-bluray", hdr: ["HDR10"], hdrStated: true }), kept);
    expect(upgrade?.kind).toBe("promising");
    expect(upgrade?.reasons).toContain("Jouw versie is bewust onaangeroerd behouden (Kwaliteits- of ruimtebesparingsgrens niet haalbaar)");
    expect(estimateRelease(release({ source: "web", videoBitrateBps: 20_000_000 }), library({ ...kept, videoBitrateBps: 8_000_000 }))?.kind).toBe("doubtful");
  });

  it("does not call DTS-HD without MA a loss of lossless audio", () => {
    const verdict = estimateRelease(release({ audio: { codecs: ["DTS-HD"], atmos: false, channels: 6 } }), library({ audio: { codecs: ["TrueHD"], channels: 6, atmos: false } }));
    expect(verdict?.reasons.join(" ")).not.toContain("lossless");
  });
});

describe("GPU transcodes", () => {
  const gpu = { encoder: "av1_nvenc", gpu: true, sourceCodec: "h264", sourceSizeBytes: 14_200_000_000, metric: { name: "VMAF" as const, score: 96.13, passed: true }, share: null, sourceWeight: null };

  it("weighs a GPU encode of yours by what NVENC needs for the same quality", () => {
    expect(GPU_ENCODE_FACTOR).toBe(0.71);
    const plain = estimateRelease(release({ codec: "h265", videoBitrateBps: 5_000_000 }), library({ codec: "av1", videoBitrateBps: 4_000_000 }));
    expect(plain?.reasons.join(" ")).not.toContain("hoger");
    const verdict = estimateRelease(release({ codec: "h265", videoBitrateBps: 5_000_000 }), library({ codec: "av1", videoBitrateBps: 4_000_000, transcode: gpu }));
    expect(verdict?.reasons).toContain("Videobitrate 47% hoger dan jouw versie (gewogen per codec en GPU-encoder)");
  });

  it("weighs a GPU-encoded release the same way", () => {
    const verdict = estimateRelease(release({ codec: "av1", videoBitrateBps: 4_000_000, gpuEncoded: true }), library({ codec: "h265", videoBitrateBps: 5_000_000 }));
    expect(verdict?.reasons).toContain("Videobitrate 32% lager dan jouw versie (gewogen per codec en GPU-encoder)");
  });

  it("leaves what your file really is to the panel's comparison line", () => {
    for (const transcode of [gpu, { ...gpu, encoder: null, gpu: null, metric: null, share: "2 van 3 afleveringen" }]) {
      const reasons = estimateRelease(release(), library({ codec: "av1", transcode }))?.reasons ?? [];
      expect(reasons.filter((reason) => /^Jouw versie is (een|door)/.test(reason))).toEqual([]);
    }
  });
});

describe("GPU transcodes: review findings", () => {
  const gpu = { encoder: "av1_nvenc", gpu: true, sourceCodec: "h264", sourceSizeBytes: 14_200_000_000, metric: null, share: null, sourceWeight: null };
  it("finds a remux a better source than your transcode", () => {
    expect(estimateRelease(release({ source: "remux" }), library({ codec: "av1", sourceTier: "REMUX", transcode: gpu }))?.reasons)
      .toContain("Betere bron (remux tegenover jouw omgezette versie)");
    expect(estimateRelease(release({ source: "bluray" }), library({ codec: "av1", sourceTier: "REMUX", transcode: gpu }))?.reasons.join(" "))
      .not.toContain("Betere bron");
  });
  it("weighs a GPU-encoded release's bitrate for its resolution too", () => {
    expect(estimateRelease(release({ resolutionClass: 2160, width: 3840, height: 2160, codec: "av1", videoBitrateBps: 4_000_000, fps: 24 }), library())?.kind).toBe("promising");
    const starved = estimateRelease(release({ resolutionClass: 2160, width: 3840, height: 2160, codec: "av1", videoBitrateBps: 4_000_000, fps: 24, gpuEncoded: true }), library());
    expect(starved?.reasons.join(" ")).toContain("zeer lage bitrate voor die resolutie");
  });
});

describe("your source as the ceiling", () => {
  const gpu = { encoder: "av1_nvenc", gpu: true, sourceCodec: "h264", sourceSizeBytes: 14_200_000_000, metric: { name: "VMAF" as const, score: 96.13, passed: true }, share: null, sourceWeight: null };
  const converted = library({ codec: "av1", videoBitrateBps: 4_000_000, durationSeconds: 6000, sizeBytes: 3_000_000_000, transcode: gpu });

  it("finds an encode no better than the source your version was made from not better, whatever it has over your transcode", () => {
    const verdict = estimateRelease(release({ sizeBytes: 8_000_000_000, videoBitrateBps: 9_000_000 }), converted);
    expect(verdict?.kind).toBe("not-better");
    expect(verdict?.reasons).toContain("Niet beter dan de bron waaruit jouw versie gemaakt is (totale bitrate 44% lager, gewogen per codec)");
    expect(verdict?.reasons.join(" ")).not.toContain("hoger dan jouw versie");
  });

  it("says comparable when the release is about the size of your source", () => {
    expect(estimateRelease(release({ sizeBytes: 13_000_000_000 }), converted)?.reasons)
      .toContain("Niet beter dan de bron waaruit jouw versie gemaakt is (totale bitrate vergelijkbaar, gewogen per codec)");
  });

  it("leaves a release above your source, a remux, another picture or an unknown size alone", () => {
    const above = estimateRelease(release({ codec: "h265", sizeBytes: 14_000_000_000 }), converted);
    expect(above?.reasons.join(" ")).not.toContain("Niet beter dan de bron");
    expect(estimateRelease(release({ source: "remux", sizeBytes: 8_000_000_000 }), converted)?.kind).toBe("promising");
    expect(estimateRelease(release({ sizeBytes: 8_000_000_000, hdr: ["HDR10"], hdrStated: true }), converted)?.reasons.join(" ")).not.toContain("Niet beter dan de bron");
    expect(estimateRelease(release({ videoBitrateBps: 9_000_000 }), converted)?.reasons.join(" ")).not.toContain("Niet beter dan de bron");
  });

  it("weighs a GPU-encoded release against your source too", () => {
    expect(estimateRelease(release({ codec: "av1", gpuEncoded: true, sizeBytes: 9_000_000_000 }), converted)?.reasons)
      .toContain("Niet beter dan de bron waaruit jouw versie gemaakt is (totale bitrate vergelijkbaar, gewogen per codec en GPU-encoder)");
  });
});

describe("AV1 health from your audit", () => {
  const loss = { status: "probable-loss" as const, reason: "Extreem lage codec-genormaliseerde bitrate (0.019 bpp/f)", share: null };

  it("counts probable visible loss in your AV1 version as a weakness", () => {
    const verdict = estimateRelease(release({ codec: "h265", videoBitrateBps: 2_400_000 }), library({ codec: "av1", videoBitrateBps: 2_000_000, av1Health: loss,
      audit: { priority: "ZEER HOOG", reason: "De deterministische broncontrole blokkeert een extra lossy encode", replace: "required" } }));
    expect(verdict?.kind).toBe("promising");
    expect(verdict?.reasons).toEqual(["Jouw AV1-versie toont volgens de audit waarschijnlijk zichtbaar verlies: Extreem lage codec-genormaliseerde bitrate (0.019 bpp/f)"]);
  });

  it("still weighs a release that is weaker itself", () => {
    expect(estimateRelease(release({ videoBitrateBps: 2_000_000 }), library({ codec: "av1", videoBitrateBps: 2_000_000, av1Health: loss }))?.kind).toBe("doubtful");
  });

  it("only mentions an AV1 version the audit wants checked, with the share of a season", () => {
    expect(estimateRelease(release(), library({ codec: "av1", av1Health: { status: "inspect", reason: "Lage codec-genormaliseerde bitrate (0.037 bpp/f)", share: null } })))
      .toEqual({ kind: "doubtful", reasons: ["Geen duidelijk verschil", "De audit wil jouw AV1-versie laten nakijken: Lage codec-genormaliseerde bitrate (0.037 bpp/f)"] });
    expect(estimateRelease(release(), library({ codec: "av1", av1Health: { ...loss, share: "2 van 3 afleveringen" } }))?.reasons)
      .toContain("Jouw AV1-versie toont volgens de audit waarschijnlijk zichtbaar verlies (2 van 3 afleveringen): Extreem lage codec-genormaliseerde bitrate (0.019 bpp/f)");
  });
});

describe("season weighed per episode", () => {
  it("uses the season's own codec and GPU weight", () => {
    const season = library({ codec: "av1", videoBitrateBps: 6_000_000, efficiency: { video: 1.1, total: null, gpu: true } });
    expect(estimateRelease(release({ videoBitrateBps: 9_000_000 }), season)?.reasons)
      .toContain("Videobitrate 36% hoger dan jouw versie (gewogen per codec en GPU-encoder)");
    expect(estimateRelease(release({ videoBitrateBps: 9_000_000 }), library({ codec: "av1", videoBitrateBps: 6_000_000 }))?.reasons.join(" ")).not.toContain("hoger");
  });
});

describe("source ceiling and AV1 health: review findings", () => {
  const gpu = { encoder: "av1_nvenc", gpu: true, sourceCodec: "h264", sourceSizeBytes: 14_200_000_000, metric: { name: "VMAF" as const, score: 96.13, passed: true }, share: null, sourceWeight: null };
  const converted = (transcode: Partial<NonNullable<LibraryFacts["transcode"]>> = {}) =>
    library({ codec: "av1", videoBitrateBps: 4_000_000, durationSeconds: 6000, transcode: { ...gpu, ...transcode } as LibraryFacts["transcode"] });

  it("only holds your source as the ceiling when your conversion measured close to it", () => {
    expect(estimateRelease(release({ sizeBytes: 8_000_000_000 }), converted({ metric: null }))?.reasons.join(" ")).not.toContain("Niet beter dan de bron");
    expect(estimateRelease(release({ sizeBytes: 8_000_000_000 }), converted({ metric: { name: "VMAF", score: 88, passed: false } }))?.reasons.join(" "))
      .not.toContain("Niet beter dan de bron");
  });

  it("weighs a season's sources per episode", () => {
    // 3 GB H.264 + 3 GB H.264 + 1.5 GB HEVC + 1.5 GB HEVC: weight (6 + 4.5) / 9.
    const season = converted({ sourceSizeBytes: 9_000_000_000, sourceCodec: "hevc", sourceWeight: 10.5 / 9 });
    expect(estimateRelease(release({ sizeBytes: 14_000_000_000 }), season)?.reasons.join(" ")).not.toContain("Niet beter dan de bron");
  });

  it("does not let probable loss in your version alone make a bare release promising", () => {
    const loss = library({ codec: "av1", videoBitrateBps: 2_000_000, av1Health: { status: "probable-loss", reason: "Sterke blocking-indicatie", share: null } });
    expect(estimateRelease(release(), loss)).toEqual({ kind: "doubtful", reasons: ["Geen duidelijk verschil", "Jouw AV1-versie toont volgens de audit waarschijnlijk zichtbaar verlies: Sterke blocking-indicatie"] });
    expect(estimateRelease(release({ resolutionClass: 720, width: 1280, height: 720, videoBitrateBps: 1_000_000 }), loss)?.kind).toBe("not-better");
  });

  it("trusts a passing measurement of your conversion over the AV1 health guess", () => {
    const verdict = estimateRelease(release({ videoBitrateBps: 2_400_000, codec: "h265" }), library({ codec: "av1", videoBitrateBps: 2_000_000, transcode: { ...gpu },
      av1Health: { status: "probable-loss", reason: "Sterke blocking-indicatie", share: null } }));
    expect(verdict?.reasons.join(" ")).not.toContain("waarschijnlijk zichtbaar verlies");
  });
});

describe("bitrate gain against your source", () => {
  const gpu = { encoder: "av1_nvenc", gpu: true, sourceCodec: "h264", sourceSizeBytes: 14_200_000_000, metric: { name: "VMAF" as const, score: 96.13, passed: true }, share: null, sourceWeight: null };
  const converted = library({ codec: "av1", videoBitrateBps: 4_000_000, durationSeconds: 6000, sizeBytes: 3_000_000_000, transcode: gpu });

  it("says how much more the release has than the source your version was made from", () => {
    const verdict = estimateRelease(release({ sizeBytes: 28_000_000_000 }), converted);
    expect(verdict?.reasons).toContain("Totale bitrate 97% hoger dan de bron van jouw versie (gewogen per codec)");
    expect(verdict?.reasons.join(" ")).not.toContain("hoger dan jouw versie");
  });

  it("keeps the comparison with your version when the source was not measured", () => {
    const unmeasured = library({ codec: "av1", videoBitrateBps: 4_000_000, durationSeconds: 6000, sizeBytes: 3_000_000_000, transcode: { ...gpu, metric: null } });
    expect(estimateRelease(release({ sizeBytes: 28_000_000_000 }), unmeasured)?.reasons.join(" ")).toContain("hoger dan jouw versie");
  });

  it("counts a remux over a Blu-ray encode of the same resolution as a better source, not over a remux", () => {
    const encode = estimateRelease(release({ source: "remux" }), library({ sourceTier: "Blu-ray" }));
    expect(encode?.reasons).toContain("Betere bron (remux tegenover jouw Blu-ray-encode)");
    expect(encode?.kind).toBe("promising");
    expect(estimateRelease(release({ source: "remux" }), library({ sourceTier: "BluRay Remux" }))?.reasons.join(" ")).not.toContain("Betere bron");
    expect(estimateRelease(release({ source: "bluray" }), library({ sourceTier: "Blu-ray" }))?.reasons.join(" ")).not.toContain("Betere bron");
  });
});
