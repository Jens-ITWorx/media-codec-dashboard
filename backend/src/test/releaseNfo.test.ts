import { describe, expect, it } from "vitest";
import { normalizeTitle, parseReleaseTarget, readReleaseFacts, resolutionClass } from "../domain/releaseNfo";

// Synthetic NFOs in the four shapes seen on real trackers; the titles are fictional.
const MEDIAINFO_DUMP = `
Complete name                            : Example Show S03E08 The Door 1080p BluRay x264-GRP.mkv
Format                                   : Matroska
File size                                : 1.03 GiB
Duration                                 : 22 min 52 s
Overall bit rate                         : 6 434 kb/s
Frame rate                               : 23.976 FPS

Video
ID                                       : 1
Format                                   : AVC
Codec ID                                 : V_MPEG4/ISO/AVC
Duration                                 : 22 min 52 s
Bit rate                                 : 5 760 kb/s
Width                                    : 1 920 pixels
Height                                   : 1 080 pixels
Frame rate                               : 23.976 (24000/1001) FPS
Bit depth                                : 8 bits
Writing library                          : x264 core 148

Audio
Format                                   : AC-3
Bit rate                                 : 448 kb/s
`;

const MEDIAINFO_COMPACT = `
File Size       : 3.67 GB
Duration        : 21 min 42 s
Format          : Matroska
Video:
    Codec       : AVC
    Resolution  : 1 920 pixels x 1 080 pixels
    Frame Rate  : 23.976 (24000/1001) FPS
    Bitrate     : 20.6 Mb/s
    Overall Bitrate : 24.2 Mb/s
Audio:
    Codec       : DTS XLL
    Bitrate     : 3 533 kb/s
`;

const PIPE_FORM = `
We bring you:
         Example.Movie.1996.2160p.UHD.BluRay.x265-GRP
             Video     | CRF 13.9 @ 50711 kbps (source 76981 kbps)
             Audio     | English DTS-HD Master 5.1 @ 2406 kbps
             Duration  | 1 h 35 min
             Size      | 36248 MB
             HDR10     | Yes
             DV 8.1    | Yes
             HDR10+    | No
`;

const SOURCE_BITRATE_FORM = `
Example.Show.S06E05.2160p.UHD.BluRay.h265-GRP
Runtime:00:52:31
Resolution:3840x2160
Source Bitrate:56.0Mb/s
Audio://Surround 7.1 / Surround 5.1
`;

const AI_PACK = `
  Source: Blu-Ray REMUX
  Codec iNFO:  V_MPEGH / iSO / HEVC
  Bit Depth: 10 Bit
  Size: 9.11 GB approx. per episode
  Runtime: 45 minutes approx. per episode
  Resolution: 3840x2160
  Ai TAG: Ai-Enhanced REMUX Hybrid Upscale
  Overall Bit Rate: 30.0 Mb/s (avg. - vbr) per episdoe
  Audio 1: DTS 5.1 Surround (English/Main) @1536 kb/s (vbr) 48.0 kHz
`;

describe("release name", () => {
  it("reads an episode, a season pack and a movie", () => {
    expect(parseReleaseTarget("Example.Show.S05E08.1080p.BluRay.x264-GRP")).toEqual({ kind: "episode", title: "example show", season: 5, episode: 8 });
    expect(parseReleaseTarget("Example.2006.Season.4.BluRay.2160p.Ai.H265-GRP")).toEqual({ kind: "season", title: "example 2006", season: 4 });
    expect(parseReleaseTarget("Example.Show.S02.1080p.WEB-DL-GRP")).toEqual({ kind: "season", title: "example show", season: 2 });
    expect(parseReleaseTarget("Example.Movie.1996.2160p.UHD.BluRay.x265-GRP")).toEqual({ kind: "movie", title: "example movie", year: 1996 });
  });

  it("drops a tracker prefix and a group tag", () => {
    expect(parseReleaseTarget("www.Tracker.org    -    Example Show S05E08 The Door 1080p REMUX-GRP")).toEqual({ kind: "episode", title: "example show", season: 5, episode: 8 });
    expect(parseReleaseTarget("[Group] Example Movie (2019) 1080p")).toEqual({ kind: "movie", title: "example movie", year: 2019 });
  });

  it("returns null when nothing can be read", () => {
    expect(parseReleaseTarget("random-file")).toBeNull();
  });

  it("classifies resolution with cropped bars", () => {
    expect(resolutionClass(1920, 800)).toBe(1080);
    expect(resolutionClass(3840, 1600)).toBe(2160);
    expect(resolutionClass(1280, 720)).toBe(720);
  });
});

describe("NFO facts", () => {
  it("reads the video bitrate of a MediaInfo dump, not the audio bitrate", () => {
    const facts = readReleaseFacts({ releaseName: "Example Show S03E08 The Door 1080p BluRay x264-GRP", nfo: MEDIAINFO_DUMP });
    expect(facts).toMatchObject({ width: 1920, height: 1080, resolutionClass: 1080, videoBitrateBps: 5_760_000, totalBitrateBps: 6_434_000, codec: "h264", durationSeconds: 1372, source: "bluray", hdrStated: true, hdr: [] });
    expect(facts.sizeBytes).toBe(Math.round(1.03 * 2 ** 30));
  });

  it("reads a compact MediaInfo remux", () => {
    const facts = readReleaseFacts({ releaseName: "Example Show S05E08 The Door 1080p DTS-HD MA 5 1 AVC REMUX-GRP", nfo: MEDIAINFO_COMPACT });
    expect(facts).toMatchObject({ videoBitrateBps: 20_600_000, totalBitrateBps: 24_200_000, source: "remux", codec: "h264", sizeBytes: 3_670_000_000, durationSeconds: 1302 });
    expect(facts.target).toEqual({ kind: "episode", title: "example show", season: 5, episode: 8 });
  });

  it("reads the pipe form and ignores HDR10+ | No", () => {
    const facts = readReleaseFacts({ releaseName: "Example.Movie.1996.2160p.UHD.BluRay.x265-GRP", nfo: PIPE_FORM });
    expect(facts).toMatchObject({ crf: 13.9, videoBitrateBps: 50_711_000, sourceBitrateBps: 76_981_000, sizeBytes: 36_248_000_000, durationSeconds: 5700, source: "uhd-bluray", codec: "h265", resolutionClass: 2160, hdrStated: true });
    expect(facts.hdr).toEqual(["DV", "HDR10"]);
  });

  it("never reads a source bitrate as the release bitrate", () => {
    const facts = readReleaseFacts({ releaseName: "Example.Show.S06E05.2160p.UHD.BluRay.h265-GRP", nfo: SOURCE_BITRATE_FORM });
    expect(facts).toMatchObject({ videoBitrateBps: null, totalBitrateBps: null, sourceBitrateBps: 56_000_000, durationSeconds: 3151, width: 3840, height: 2160 });
  });

  it("flags an AI upscale season pack with per-episode values", () => {
    const facts = readReleaseFacts({ releaseName: "Example.2006.Season.4.BluRay.2160p.Ai.DTS.5.1.H265-GRP", nfo: AI_PACK });
    expect(facts.target).toEqual({ kind: "season", title: "example 2006", season: 4 });
    expect(facts.aiMarkers.length).toBeGreaterThan(0);
    expect(facts).toMatchObject({ perEpisode: true, totalBitrateBps: 30_000_000, videoBitrateBps: null, source: "bluray", codec: "h265", sizeBytes: 9_110_000_000, durationSeconds: 2700 });
  });

  it("does not see AI in ordinary words", () => {
    const facts = readReleaseFacts({ releaseName: "Example.Rain.Maker.2019.1080p.BluRay.x264-GRP", nfo: "Plain text, Main audio track, available in Spain" });
    expect(facts.aiMarkers).toEqual([]);
  });

  it("reads only the name when there is no NFO", () => {
    const facts = readReleaseFacts({ releaseName: "Example.Show.S01E01.1080p.WEB-DL.DV.HDR10.x265-GRP", nfo: "" });
    expect(facts).toMatchObject({ resolutionClass: 1080, codec: "h265", source: "web", videoBitrateBps: null, totalBitrateBps: null, sizeBytes: null, durationSeconds: null, hdrStated: true, width: null });
    expect(facts.hdr).toEqual(["DV", "HDR10"]);
    expect(readReleaseFacts({ releaseName: "Example.Show.S01E01.1080p.WEB-DL.x265-GRP", nfo: "" }).hdrStated).toBe(false);
  });

  it("uses the given size only when the NFO has none", () => {
    expect(readReleaseFacts({ releaseName: "Example.Movie.1996.2160p.UHD.BluRay.x265-GRP", nfo: PIPE_FORM, sizeBytes: 1 }).sizeBytes).toBe(36_248_000_000);
    expect(readReleaseFacts({ releaseName: "Example.Movie.1996.1080p.BluRay.x264-GRP", nfo: "", sizeBytes: 12_000_000_000 }).sizeBytes).toBe(12_000_000_000);
  });

  it("derives the total bitrate from size and duration", () => {
    const facts = readReleaseFacts({ releaseName: "Example.Movie.1996.1080p.BluRay.x264-GRP", nfo: "Size: 9 GB\nRuntime: 01:40:00" });
    expect(facts.totalBitrateBps).toBe(12_000_000);
  });
});

describe("review findings", () => {
  it("leaves the video section at a numbered audio section", () => {
    const nfo = "Video\nFormat : AVC\nWidth : 1 920 pixels\nHeight : 1 080 pixels\n\nAudio #1\nFormat : DTS\nBit rate : 1 509 kb/s\n";
    expect(readReleaseFacts({ releaseName: "Example.Movie.2019.1080p.BluRay.x264-GRP", nfo }).videoBitrateBps).toBeNull();
  });

  it("reads a comma before three digits as a thousands separator", () => {
    const facts = readReleaseFacts({ releaseName: "Example.Movie.2019.1080p.BluRay.x264-GRP", nfo: "VIDEO......: x264 @ 10,500 Kbps\nSize: 8,734 MB" });
    expect(facts).toMatchObject({ videoBitrateBps: 10_500_000, sizeBytes: 8_734_000_000 });
  });

  it("does not divide a season pack size by a runtime that is per episode", () => {
    expect(readReleaseFacts({ releaseName: "Example.Show.S02.1080p.BluRay.x264-GRP", nfo: "Runtime: 45 min", sizeBytes: 48_200_000_000 }).totalBitrateBps).toBeNull();
  });

  it("reads HDR only where the NFO states it", () => {
    const hdr = (nfo: string) => readReleaseFacts({ releaseName: "Example.Movie.2019.2160p.BluRay.x265-GRP", nfo }).hdr;
    expect(hdr("HDR format : Dolby Vision, Version 1.0, dvhe.05.06, BL+RPU")).toEqual(["DV"]);
    expect(hdr("HDR format : Dolby Vision, Version 1.0, dvhe.08.06, BL+RPU, HDR10 compatible / SMPTE ST 2086, HDR10 compatible")).toEqual(["DV", "HDR10"]);
    expect(hdr("Video: SDR tonemapped from the HDR source")).toEqual([]);
    expect(hdr("HDR10: Yes   HDR10+: No")).toEqual(["HDR10"]);
    expect(hdr("Notes: no DV layer")).toEqual([]);
  });

  it("does not take a denial or a title word for an AI marker", () => {
    expect(readReleaseFacts({ releaseName: "Example.Movie.2019.1080p.BluRay.x264-GRP", nfo: "Native 1080p, no upscale." }).aiMarkers).toEqual([]);
    expect(readReleaseFacts({ releaseName: "AI.Rising.2018.1080p.BluRay.x264-GRP", nfo: "" }).aiMarkers).toEqual([]);
  });

  it("matches possessive titles and titles that contain a year", () => {
    expect(normalizeTitle("Example Freddy's 2")).toBe("example freddys 2");
    expect(parseReleaseTarget("Blade.Runner.2049.2017.2160p.UHD.BluRay-GRP")).toEqual({ kind: "movie", title: "blade runner 2049", year: 2017 });
  });

  it("reads old MediaInfo minutes and keeps neighbouring numbers apart", () => {
    expect(readReleaseFacts({ releaseName: "x", nfo: "Duration : 1h 35mn" }).durationSeconds).toBe(5700);
    expect(readReleaseFacts({ releaseName: "x", nfo: "Duration : 22mn 52s" }).durationSeconds).toBe(1372);
    expect(readReleaseFacts({ releaseName: "x", nfo: ".video........ AVC 23.976 8500 kbps" }).videoBitrateBps).toBe(8_500_000);
  });
});

describe("v2: Dolby Vision profile, edition, layout and numbering", () => {
  const facts = (releaseName: string, nfo = "") => readReleaseFacts({ releaseName, nfo });

  it("reads the Dolby Vision profile and the HDR10 base it implies", () => {
    expect(facts("Example.Movie.2019.2160p.WEB-DL.DV.x265-GRP", "HDR format : Dolby Vision, Version 1.0, dvhe.05.06, BL+RPU")).toMatchObject({ dvProfile: 5, hdr: ["DV"] });
    expect(facts("Example.Movie.2019.2160p.BluRay.x265-GRP", "DV 8.1    | Yes")).toMatchObject({ dvProfile: 8, hdr: ["DV", "HDR10"] });
    expect(facts("Example.Movie.2019.2160p.BluRay.x265-GRP", "Video: Dolby Vision Profile 7 FEL")).toMatchObject({ dvProfile: 7, hdr: ["DV", "HDR10"] });
    expect(facts("Example.Movie.2019.2160p.WEB-DL.DV.x265-GRP").dvProfile).toBeNull();
  });

  it("names the edition and ignores a remaster", () => {
    expect(facts("Example.Movie.2019.Extended.Cut.1080p.BluRay.x264-GRP").edition).toBe("Extended");
    expect(facts("Example.Movie.2019.Directors.Cut.1080p.BluRay.x264-GRP").edition).toBe("Director's Cut");
    expect(facts("Example.Movie.2019.IMAX.2160p.WEB-DL-GRP").edition).toBe("IMAX");
    expect(facts("Example.Movie.2019.REMASTERED.1080p.BluRay.x264-GRP").edition).toBeNull();
  });

  it("reads several keys on one line", () => {
    expect(facts("Example.Movie.2019.2160p.BluRay-GRP", " .runtime...... 01:44:07                   .size.... 65.69 GB ")).toMatchObject({ durationSeconds: 6247, sizeBytes: 65_690_000_000 });
  });

  it("reads a Video Bitrate key outside a video section", () => {
    expect(facts("Example.Movie.2019.1080p.BluRay-GRP", "Video Bitrate: 12 500 kbps\nAudio Bitrate: 640 kbps").videoBitrateBps).toBe(12_500_000);
  });

  it("recognises absolute episode numbering", () => {
    expect(parseReleaseTarget("[Group] Example Monsters (2023) 162 (1080p HEVC 10-bit) [9F1F267C]")).toEqual({ kind: "absolute", title: "example monsters", number: 162 });
    expect(parseReleaseTarget("[Group] Example Show - 1071 [1080p]")).toEqual({ kind: "absolute", title: "example show", number: 1071 });
    expect(parseReleaseTarget("[Group] Example Movie (2019) 1080p")).toEqual({ kind: "movie", title: "example movie", year: 2019 });
  });
});

describe("v2 review findings", () => {
  const facts = (releaseName: string, nfo = "") => readReleaseFacts({ releaseName, nfo });

  it("keeps a bitrate split off a one-line video description", () => {
    expect(facts("Example.Movie.2019.1080p.BluRay-GRP", "Video : AVC   1920x1080   Frame rate: 23.976 fps   Bitrate: 9000 kbps").videoBitrateBps).toBe(9_000_000);
    expect(facts("Example.Movie.2019.1080p.BluRay-GRP", "Video : HEVC, 3840x2160, 23.976 fps   Bit rate : 15 000 kb/s").videoBitrateBps).toBe(15_000_000);
    expect(facts("Example.Movie.2019.1080p.BluRay-GRP", "Video.......: HEVC   Main 10 | 15000").videoBitrateBps).toBe(15_000_000);
  });

  it("reads fansub-style movies and episodes as such, not as absolute numbers", () => {
    expect(parseReleaseTarget("[Group] Toy Story 4 (2019) [1080p]")).toEqual({ kind: "movie", title: "toy story 4", year: 2019 });
    expect(parseReleaseTarget("[Group] Kizumonogatari Part 3 (2017) [BD 1080p]")).toEqual({ kind: "movie", title: "kizumonogatari part 3", year: 2017 });
    expect(parseReleaseTarget("[Group] Weathering With You 2019 [BD 1080p]")).toEqual({ kind: "movie", title: "weathering with you", year: 2019 });
    expect(parseReleaseTarget("[SubsPlease] Oshi no Ko S2 - 05 (1080p) [ABCD1234]")).toEqual({ kind: "episode", title: "oshi no ko", season: 2, episode: 5 });
    expect(parseReleaseTarget("[Group] Example Show - 162 [1080p]")).toEqual({ kind: "absolute", title: "example show", number: 162 });
  });

  it("reads fansub batch ranges as a batch, not as one episode or a movie", () => {
    expect(parseReleaseTarget("[SubsPlease] Example Show - 01 ~ 12 [1080p]")).toEqual({ kind: "batch", title: "example show", first: 1, last: 12 });
    expect(parseReleaseTarget("[Group] Example Show - 01 - 12 [1080p]")).toEqual({ kind: "batch", title: "example show", first: 1, last: 12 });
    expect(parseReleaseTarget("[Group] Example Show - 01-28 (1080p) [Batch]")).toEqual({ kind: "batch", title: "example show", first: 1, last: 28 });
    expect(parseReleaseTarget("[Group] Example Show - 01~12 [1080p]")).toEqual({ kind: "batch", title: "example show", first: 1, last: 12 });
    expect(parseReleaseTarget("[Group] Example Show (01-12) [1080p]")).toEqual({ kind: "batch", title: "example show", first: 1, last: 12 });
    expect(parseReleaseTarget("[Group] Example Show (2023) - 01 ~ 12 [1080p]")).toEqual({ kind: "batch", title: "example show", first: 1, last: 12 });
    expect(parseReleaseTarget("[Group] Example Show S2 - 01 ~ 12 [1080p]")).toEqual({ kind: "season", title: "example show", season: 2 });
    expect(parseReleaseTarget("[Group] Example Show 2 - 05 [1080p]")).toEqual({ kind: "absolute", title: "example show 2", number: 5 });
  });

  it("names no edition for an episode", () => {
    expect(facts("Show.S02E05.The.Final.Cut.1080p.WEB-DL-GRP").edition).toBeNull();
  });

  it("reads the Dolby Vision profile written with a colon or dots", () => {
    expect(facts("Example.Movie.2019.2160p.WEB-DL.DV-GRP", "HDR format : Dolby Vision Profile: 8.1").dvProfile).toBe(8);
    expect(facts("Example.Movie.2019.2160p.WEB-DL.DV-GRP", "DV Profile.....: 5").dvProfile).toBe(5);
    expect(facts("Example.Movie.2019.2160p.WEB-DL.DV-GRP", "Format profile : Main 10@L5.1@High\nHDR format : Dolby Vision").dvProfile).toBeNull();
  });

  it("does not give profile 8.4 an HDR10 base", () => {
    expect(facts("Example.Movie.2019.2160p.WEB-DL.DV-GRP", "HDR format : Dolby Vision, Version 1.0, Profile 8.4, dvhe.08.09, BL+RPU, HLG compatible").hdr).toEqual(["DV", "HLG"]);
  });
});

describe("v3 audio and subtitles", () => {
  const facts = (releaseName: string, nfo = "") => readReleaseFacts({ releaseName, nfo });

  it("reads audio from the release name", () => {
    expect(facts("Example.Movie.2019.2160p.UHD.BluRay.TrueHD.7.1.Atmos.x265-GRP").audio).toEqual({ codecs: ["TrueHD"], atmos: true, channels: 8 });
    expect(facts("Example.Movie.2019.1080p.WEB-DL.DDP5.1.H.264-GRP").audio).toEqual({ codecs: ["E-AC3"], atmos: false, channels: 6 });
    expect(facts("Example.Movie.2019.1080p.BluRay.DTS-HD.MA.5.1.x264-GRP").audio).toEqual({ codecs: ["DTS-HD MA"], atmos: false, channels: 6 });
    expect(facts("Example.Show.S01E02.720p.HDTV.AAC2.0.x264-GRP").audio).toEqual({ codecs: ["AAC"], atmos: false, channels: 2 });
    expect(facts("Example.Movie.2019.1080p.WEB-DL.DD5.1.H.264-GRP").audio).toEqual({ codecs: ["AC3"], atmos: false, channels: 6 });
  });

  it("states no audio when neither the name nor the NFO names it", () => {
    expect(facts("Example.Movie.2019.1080p.WEB-DL.H.264-GRP").audio).toEqual({ codecs: [], atmos: false, channels: null });
  });

  it("reads MediaInfo audio sections, every track", () => {
    const nfo = [
      "Video", "Format : HEVC",
      "Audio #1", "Format : MLP FBA 16-ch", "Commercial name : Dolby TrueHD with Dolby Atmos", "Channel(s) : 8 channels", "Language : English",
      "Audio #2", "Format : AC-3", "Channel(s) : 6 channels",
      "Audio #3", "Format : DTS XLL", "Channel(s) : 6 channels",
    ].join("\n");
    expect(facts("Example.Movie.2019.2160p.UHD.BluRay.x265-GRP", nfo).audio).toEqual({ codecs: ["TrueHD", "DTS-HD MA", "AC3"], atmos: true, channels: 8 });
  });

  it("reads scene-style audio lines", () => {
    expect(facts("Example.Movie.2019.1080p.BluRay.x264-GRP", "AUDIO......: English DTS-HD MA 5.1 @ 3456 kbps\nAUDIO 2....: English AC3 2.0 Commentary").audio)
      .toEqual({ codecs: ["DTS-HD MA", "AC3"], atmos: false, channels: 6 });
    expect(facts("Example.Movie.2019.2160p.WEB-DL.x265-GRP", "Audio : E-AC-3 JOC, 6 channels").audio).toEqual({ codecs: ["E-AC3"], atmos: true, channels: 6 });
  });

  it("does not read a codec or channels from the title or the video line", () => {
    expect(facts("Example 2.0 2019 1080p WEB-DL H.264-GRP").audio).toEqual({ codecs: [], atmos: false, channels: null });
    expect(facts("Example.Movie.2019.1080p.WEB-DL.H.264-GRP", "Video : AVC 1920x1080 23.976 fps 5.1 Mb/s").audio.channels).toBeNull();
  });

  it("reads Dutch subtitles from the NFO or the name", () => {
    expect(facts("Example.Movie.2019.1080p.BluRay.x264-GRP", "Text #1\nLanguage : English\nText #2\nLanguage : Dutch").subtitles).toEqual({ stated: true, dutch: true });
    expect(facts("Example.Movie.2019.1080p.BluRay.x264-GRP", "Subtitles...: English, French, German").subtitles).toEqual({ stated: true, dutch: false });
    expect(facts("Example.Movie.2019.1080p.BluRay.x264-GRP", "SUBS : NL, EN").subtitles).toEqual({ stated: true, dutch: true });
    expect(facts("Example.Movie.2019.1080p.BluRay.NL.Subs.x264-GRP").subtitles).toEqual({ stated: true, dutch: true });
    expect(facts("Example.Movie.2019.1080p.BluRay.x264-GRP").subtitles).toEqual({ stated: false, dutch: false });
  });
});

describe("v3 review findings", () => {
  const facts = (releaseName: string, nfo = "") => readReleaseFacts({ releaseName, nfo });
  const none = { codecs: [], atmos: false, channels: null };

  it("reads no audio from an episode title", () => {
    expect(facts("Mr.Robot.S02E01.eps2.0_unm4sk-pt1.tc.1080p.WEB-DL.x264-GRP").audio).toEqual(none);
    expect(facts("Show.S01E05.Magnum.Opus.1080p.BluRay.x264-GRP").audio).toEqual(none);
    expect(facts("Show.S01E05.Magnum.Opus.1080p.BluRay.DDP5.1.x264-GRP").audio).toEqual({ codecs: ["E-AC3"], atmos: false, channels: 6 });
  });

  it("reads a channel layout and a codec key in an audio section", () => {
    expect(facts("Example.Movie.2019.1080p.BluRay.x264-GRP", "Audio\nCodec......: DTS-HD MA\nChannels...: 5.1").audio).toEqual({ codecs: ["DTS-HD MA"], atmos: false, channels: 6 });
    expect(facts("Example.Movie.2019.1080p.BluRay.x264-GRP", "Audio Channels : 6").audio.channels).toBe(6);
  });

  it("reads lossless DTS and Atmos from an older MediaInfo format profile", () => {
    expect(facts("Example.Movie.2019.1080p.BluRay.REMUX-GRP", "Audio\nFormat : DTS\nFormat profile : MA / Core\nChannel(s) : 6 channels").audio)
      .toEqual({ codecs: ["DTS-HD MA"], atmos: false, channels: 6 });
    expect(facts("Example.Movie.2019.1080p.BluRay.REMUX-GRP", "Audio\nFormat : MLP FBA\nFormat profile : TrueHD+Atmos / TrueHD\nChannel(s) : 8 channels").audio)
      .toEqual({ codecs: ["TrueHD"], atmos: true, channels: 8 });
  });

  it("does not read a bitrate or size as channels, nor E-AC-3's description as AC3", () => {
    expect(facts("Example.Movie.2019.1080p.BluRay.x264-GRP", "Audio : English AAC @ 7.1 Mbps\nAudio Size : 5.1 GiB").audio).toEqual({ codecs: ["AAC"], atmos: false, channels: null });
    expect(facts("Example.Movie.2019.1080p.WEB-DL.x264-GRP", "Audio\nFormat : E-AC-3\nFormat/Info : Enhanced AC-3\nChannel(s) : 6 channels").audio.codecs).toEqual(["E-AC3"]);
  });

  it("keeps DTS-HD without MA apart, as it may be lossless", () => {
    expect(facts("Example.Movie.2019.1080p.BluRay.DTS-HD.5.1.x264-GRP").audio.codecs).toEqual(["DTS-HD"]);
  });

  it("reads subtitles only from the subtitle lines", () => {
    expect(facts("Example.Movie.2019.1080p.BluRay.x264-GRP", "Text #1\nLanguage : English\nGreetz : NL crew").subtitles).toEqual({ stated: true, dutch: false });
  });
});

describe("GPU-encoded releases", () => {
  it("knows a release made with a GPU encoder", () => {
    expect(readReleaseFacts({ releaseName: "Example.Movie.2019.1080p.WEB-DL.NVENC.AV1-GRP", nfo: "" }).gpuEncoded).toBe(true);
    expect(readReleaseFacts({ releaseName: "Example.Movie.2019.1080p.BluRay.x265-GRP", nfo: "Writing library : x265 3.5" }).gpuEncoded).toBe(false);
    expect(readReleaseFacts({ releaseName: "Example.Movie.2019.1080p.BluRay-GRP", nfo: "Encoder : hevc_nvenc" }).gpuEncoded).toBe(true);
  });
});

describe("GPU-encoded releases: review findings", () => {
  const gpu = (releaseName: string, nfo = "") => readReleaseFacts({ releaseName, nfo }).gpuEncoded;
  it("knows ffmpeg's GPU encoder names", () => {
    expect(gpu("Example.Movie.2019.1080p.BluRay-GRP", "Writing library : Lavc60 hevc_qsv")).toBe(true);
    expect(gpu("Example.Movie.2019.1080p.BluRay-GRP", "Encoder : h264_amf")).toBe(true);
  });
  it("does not take a release group or a remark for a GPU encoder", () => {
    expect(gpu("Example.Movie.2019.1080p.WEB.x264-AMF")).toBe(false);
    expect(gpu("Example.Movie.2019.1080p.BluRay.x265-GRP", "Writing library : x265 3.5\nNotes : we never use NVENC")).toBe(false);
  });
});

describe("numbers next to each other and European notation", () => {
  const facts = (nfo: string, releaseName = "Example.Movie.2019.BluRay-GRP") => readReleaseFacts({ releaseName, nfo });
  const size = (nfo: string) => { const { width, height, resolutionClass: shown } = facts(nfo); return { width, height, class: shown }; };
  const hd = { width: 1920, height: 1080, class: 1080 };

  it.each([
    ["Video : x264 1920x1080", hd],
    ["Video : H.264 1920 x 1080", hd],
    ["Video : AVC 23.976 1920x1080", hd],
    ["Video : AVC 1920x1080 23.976 fps", hd],
    ["Resolution : 1 920 pixels x 1 080 pixels", hd],
    ["Resolution : 1 920 x 1 080", hd],
    ["Resolution : 1\u00a0920 pixels x 1\u202f080 pixels", hd],
    ["Resolution : 1.920 x 1.080", hd],
    ["Resolution : 3 840x2 160", { width: 3840, height: 2160, class: 2160 }],
    ["Resolution : 3 840 x 960", { width: 3840, height: 960, class: 2160 }],
    ["Resolution : 1 280 x 720", { width: 1280, height: 720, class: 720 }],
    ["Video : HEVC Main 10 720x576", { width: 720, height: 576, class: 576 }],
    ["Video\nWidth : 1 920 pixels\nHeight : 1 080 pixels", hd],
    ["Video\nWidth : 1.920 pixels\nHeight : 1.080 pixels", hd],
    ["Video\nWidth : 1,920 pixels\nHeight : 1,080 pixels", hd],
    ["Video\nWidth : 720 pixels\nHeight : 576 pixels", { width: 720, height: 576, class: 576 }],
  ])("reads the picture size of %j", (nfo, expected) => {
    expect(size(nfo)).toEqual(expected);
  });

  it.each([
    ["1h42m", 102], ["1h42mn", 102], ["1h42min", 102], ["1h42", 102], ["2h15min", 135], ["1h 42mn", 102], ["1 h 42 min", 102],
    ["1hr42min", 102], ["1 hour, 42 minutes", 102], ["01:42:10", 102 + 10 / 60], ["1h42m10s", 102 + 10 / 60], ["42mn10s", 42 + 10 / 60],
    ["1 h 42 min 10 s 123 ms", 102 + 10 / 60], ["102 min", 102], ["102min", 102], ["2 h", 120], ["1.5 hours", 90], ["1,5 hours", 90], ["102,5 min", 102.5],
  ])("reads the runtime %j", (value, minutes) => {
    expect(facts(`Runtime : ${value}`).durationSeconds).toBe(Math.round(minutes * 60));
  });

  it("reads no runtime from a size or a bare number", () => {
    expect(facts("Runtime : 700 MB").durationSeconds).toBeNull();
    expect(facts("Runtime : 102").durationSeconds).toBeNull();
  });

  it.each([
    ["15.200 kb/s", 15_200_000], ["15,200 kb/s", 15_200_000], ["15 200 kb/s", 15_200_000], ["12.345,6 kb/s", 12_345_600], ["12,345.6 kb/s", 12_345_600],
    ["1.234,5 kb/s", 1_234_500], ["1 234,5 kb/s", 1_234_500], ["9500 kbps", 9_500_000], ["9500,5 kbps", 9_500_500],
    ["15.2 Mb/s", 15_200_000], ["15,2 Mb/s", 15_200_000], ["15.234 Mb/s", 15_234_000], ["15,234 Mb/s", 15_234_000], ["0.950 Mb/s", 950_000],
    ["448.000 kb/s", 448_000],
  ])("reads the video bitrate %j", (value, bps) => {
    expect(facts(`Video bitrate : ${value}`).videoBitrateBps).toBe(bps);
    expect(facts(`Overall bit rate : ${value}`).totalBitrateBps).toBe(bps);
  });

  it("does not join a codec or frame rate to the bitrate behind it", () => {
    expect(facts("Video : x264 950 kb/s").videoBitrateBps).toBe(950_000);
    expect(facts("Video : H.264 950 kb/s").videoBitrateBps).toBe(950_000);
    expect(facts("Video : AV1 950 kb/s").videoBitrateBps).toBe(950_000);
    expect(facts("Video : MPEG-2 950 kb/s").videoBitrateBps).toBe(950_000);
    expect(facts("Video : AVC 1920x1080 23.976 500 kbps").videoBitrateBps).toBe(500_000);
    expect(facts("Video : x264 9 500 kb/s").videoBitrateBps).toBe(9_500_000);
  });

  it("reads a decimal comma in the frame rate and CRF", () => {
    expect(facts("Video : AVC 1920x1080 23,976 fps")).toMatchObject({ fps: 23.976, width: 1920, height: 1080 });
    expect(facts("Video : AVC 1280x720,24 fps").fps).toBe(24);
    expect(facts("Video\nFrame rate : 23,976 FPS").fps).toBe(23.976);
    expect(facts("Video | CRF 13,9 @ 50711 kbps").crf).toBe(13.9);
  });

  // The same cases as parseSizeInput in frontend/src/test/ReleaseEstimatePanel.test.tsx: both sides read a size alike.
  it.each([
    ["36,2 GB", 36_200_000_000], ["36.2 GB", 36_200_000_000], ["1.03 GiB", Math.round(1.03 * 2 ** 30)], ["900MB", 900_000_000],
    ["4.592 GiB", Math.round(4.592 * 2 ** 30)], ["4,592 GiB", Math.round(4.592 * 2 ** 30)], ["65.690 GB", 65_690_000_000], ["1.234 TB", 1_234_000_000_000],
    ["8,734 MB", 8_734_000_000], ["8.734 MB", 8_734_000_000], ["8 734 MB", 8_734_000_000], ["36.248 MB", 36_248_000_000], ["8.734,5 MB", 8_734_500_000], ["8,734.5 MB", 8_734_500_000],
    ["1.234.567 KB", 1_234_567_000], ["1,234,567 KB", 1_234_567_000], ["0.856 GB", 856_000_000], ["0,856 GB", 856_000_000], ["1 234,5 GB", 1_234_500_000_000],
    ["1.2.3 GB", null], ["1,234.5,6 GB", null], ["0 GB", null],
  ])("reads the size %j", (value, bytes) => {
    expect(facts(`Size : ${value}`).sizeBytes).toBe(bytes);
  });
});
