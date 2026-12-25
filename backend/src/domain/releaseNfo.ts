/**
 * Reads what a release name and its NFO say about a release, before anything is downloaded.
 * Only stated facts: a value the text does not give stays null. A source bitrate is never read as the
 * release's own bitrate, and an audio bitrate is never read as the video bitrate.
 */

export type ReleaseSourceKind = "remux" | "uhd-bluray" | "bluray" | "web" | "hdtv" | "dvd" | "unknown";
export type ReleaseCodec = "av1" | "h265" | "h264" | "vc1" | "mpeg2" | "vp9";
export type HdrFormat = "DV" | "HDR10+" | "HDR10" | "HLG";
export type ReleaseTarget =
  | { kind: "movie"; title: string; year: number }
  | { kind: "episode"; title: string; season: number; episode: number }
  | { kind: "season"; title: string; season: number }
  /** Fansub-style "[Group] Title - 162": an absolute episode number, which the library (SxxEyy) cannot resolve. */
  | { kind: "absolute"; title: string; number: number }
  /** Fansub batch "[Group] Title - 01 ~ 12": a range of episodes, not one the library (SxxEyy) can resolve. */
  | { kind: "batch"; title: string; first: number; last: number };
export type ReleaseFacts = {
  name: string;
  target: ReleaseTarget | null;
  source: ReleaseSourceKind;
  codec: ReleaseCodec | null;
  width: number | null;
  height: number | null;
  resolutionClass: number | null;
  fps: number | null;
  videoBitrateBps: number | null;
  totalBitrateBps: number | null;
  sourceBitrateBps: number | null;
  crf: number | null;
  sizeBytes: number | null;
  durationSeconds: number | null;
  perEpisode: boolean;
  hdr: HdrFormat[];
  hdrStated: boolean;
  /** Dolby Vision profile when the NFO names it (5 has no HDR10 base; 7 and 8 have one). */
  dvProfile: number | null;
  /** A different cut named in the release (Extended, Director's Cut, IMAX, ...). A remaster is not a cut. */
  edition: string | null;
  aiMarkers: string[];
  /** Every audio codec the name or NFO names, best first; channels of the widest track (5.1 = 6). */
  audio: ReleaseAudio;
  /** stated: the NFO or name says which subtitles there are; dutch: one of them is Dutch. */
  subtitles: { stated: boolean; dutch: boolean };
  /** Made with a GPU encoder (NVENC, Quick Sync, VAAPI, AMF): it needs more bits for the same quality. */
  gpuEncoded: boolean;
};
export type ReleaseAudio = { codecs: string[]; atmos: boolean; channels: number | null };

/** Best first; the first five are lossless. */
/** "DTS-HD" without MA or HRA may be either lossless or lossy. */
export const AUDIO_CODECS = ["TrueHD", "DTS:X", "DTS-HD MA", "FLAC", "PCM", "DTS-HD", "E-AC3", "DTS", "AC3", "AAC", "Opus", "MP3", "MP2"] as const;
export const LOSSLESS_AUDIO = new Set<string>(["TrueHD", "DTS:X", "DTS-HD MA", "FLAC", "PCM"]);
const DTS_X = /\bdts[ :-]?x\b|\bdts xll x\b/i;
const DTS_HD_MA = /\bdts[ -]?hd[ -]?(?:ma|master)\b|\bdts xll\b(?! x\b)/i;
const DTS_HD = /\bdts[ -]?hd\b(?![ -]?(?:ma|master|hra|hr)\b)/i;
const AUDIO_PATTERNS: Array<[string, RegExp]> = [
  ["TrueHD", /true[ -]?hd|\bmlp\b/i],
  ["DTS:X", DTS_X],
  ["DTS-HD MA", DTS_HD_MA],
  ["FLAC", /\bflac\b/i],
  ["PCM", /\bl?pcm\b/i],
  ["DTS-HD", DTS_HD],
  ["E-AC3", /\be-?ac-?3\b|\bddp(?=\d|\b)|\bdd\+|dolby digital plus/i],
  ["AC3", /(?<!e-?)\bac-?3\b|\bdd(?=\d)|\bdd\b(?!\+)|dolby digital(?! plus)/i],
  ["AAC", /\baac/i],
  ["Opus", /\bopus\b/i],
  ["MP3", /\bmp3\b/i],
  ["MP2", /\bmp2\b/i],
];
/** ffmpeg's hevc_qsv/h264_amf too ("_" is a word character, so no \b). */
export const GPU_ENCODER = /nvenc|(?<![a-z0-9])(?:qsv|amf)(?![a-z0-9])|quick ?sync|vaapi|videotoolbox/i;
/** NFO lines that name the encoder, not remarks about it. */
const ENCODER_LINE = /^\s*\.?(?:writing library|encoder|encoded (?:library|with)|encoding settings|video(?: codec)?|codec(?: id)?|format)\b[ .]*[:|]/i;
const ATMOS = /\batmos\b|\bjoc\b/i;
/** In a release name a layout counts only right after an audio codec ("DDP5.1", "TrueHD.7.1", "DTS-HD.MA.5.1"): "eps2.0" is a title. */
const NAME_LAYOUT = /(?:\bddp?a?|dd\+|e-?ac-?3|\bac-?3|\baac(?:lc)?|\bdts(?:[ -]?hd)?(?:[ -]?ma)?|\bdts[ :-]?x|true[ -]?hd|\bflac|\bl?pcm|\bopus|\batmos)[ ]?([1-7])\.([01])(?!\d)/gi;
/** Where the technical part of a release name begins: the resolution or the source. Before it, an episode title. */
const TECHNICAL_TOKEN = /^(?:\d{3,4}[pi]|4k|uhd|blu-?ray|bdrip|brrip|bd(?:25|50)|remux|web(?:-?dl|-?rip)?|hdtv|pdtv|dvd(?:rip)?|hdrip)$/i;
/** "@ 7.1 Mbps", "5.1 GiB", "48.0 kHz": numbers with a unit are never a channel layout. */
const WITH_UNIT = /\d+(?:[.,]\d+)?\s*(?:[kmg]i?b(?:ps|\/s|it\/s)?|kbps|mbps|khz|hz|fps)\b/gi;
/** "5.1", "7.1", "2.0": the digit before is never part of a larger number ("48.0 kHz", "23.976"). */
const CHANNEL_LAYOUT = /(?<!\d)([1-7])\.([01])(?!\d)/g;
const DUTCH = /\b(?:dutch|nederlands|nl|nld|dut|flemish|vlaams)\b/i;
const DUTCH_SUBS_NAME = /\b(?:nl|dutch|nederlands|flemish|vlaams)[ -]?subs?\b|\bnlsubs?\b|\bsubs?[ -]nl\b/i;

/** Audio codecs named in a piece of text. Plain DTS only when no lossless DTS is named. */
export function audioCodecsIn(text: string): string[] {
  const found = new Set<string>();
  for (const [codec, pattern] of AUDIO_PATTERNS) if (pattern.test(text)) found.add(codec);
  // What is left after the lossless DTS names ("DTS", "DTS-HD HRA") is lossy DTS.
  const rest = text.replace(new RegExp(DTS_X.source, "gi"), " ").replace(new RegExp(DTS_HD_MA.source, "gi"), " ").replace(new RegExp(DTS_HD.source, "gi"), " ");
  if (/\bdts\b/i.test(rest)) found.add("DTS");
  return AUDIO_CODECS.filter((codec) => found.has(codec));
}

const HDR_ORDER: HdrFormat[] = ["DV", "HDR10+", "HDR10", "HLG"];

export function normalizeTitle(value: string): string {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/['\u2019`]/g, "").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

export function stripYear(normalized: string): string {
  return normalized.replace(/\s(19|20)\d{2}$/, "");
}

/** The resolution class, so a cropped 1920x800 and a letterboxed 1920x1080 are both 1080. */
export function resolutionClass(width: number, height: number): number {
  const effective = Math.max(height, width / (16 / 9));
  if (effective >= 1800) return 2160;
  if (effective >= 1300) return 1440;
  if (effective >= 900) return 1080;
  if (effective >= 650) return 720;
  if (effective >= 540) return 576;
  return 480;
}

function cleanName(name: string): string {
  return name.trim()
    .replace(/^www\.\S+\s*-\s*/i, "")
    .replace(/^\[[^\]]*\]\s*/, "")
    .replace(/\.(mkv|mp4|m2ts|ts|avi)$/i, "");
}

const EPISODE = /^(.*?)[ ._\-[(]+S(\d{1,2})E(\d{1,3})/i;
const SEASON = /^(.*?)[ ._\-[(]+(?:S(\d{1,2})|Season[ ._-]?(\d{1,2}))(?=[ ._\-\])]|$)/i;
/** "[Group] Title - 162 [1080p]" or "[Group] Title (2023) 162 (1080p)"; "[Group] Toy Story 4 (2019)" is a movie. */
const ABSOLUTE = /^(.*?)(?:\s*\((?:19|20)\d{2}\)\s+-?\s*|\s+-\s+)(\d{1,4})(?:v\d)?\s*(?:[[(]|$)/;
/** "[Group] Title - 01 ~ 12", "Title (01-12)", "Title (2023) - 01-12": a batch of episodes. */
const BATCH = /^(.*?)(?:\s*\((?:19|20)\d{2}\)\s+(?:-\s+)?|\s+-\s+|\s*\()(\d{1,4})\s*[~-]\s*(\d{1,4})\)?(?:v\d)?\s*(?:[[(]|$)/;
/** Fansub season episodes: "[Group] Title S2 - 05 (1080p)". */
const FANSUB_EPISODE = /^(.*?)[ ._]+S(\d{1,2})\s+-\s+(\d{1,3})(?:v\d)?\s*(?:[[(]|$)/i;
/** Greedy, so the last year is the release year: "Blade.Runner.2049.2017" is from 2017. */
const MOVIE = /^(.*)[ ._\-[(]+((?:19|20)\d{2})(?=[ ._\-\])]|$)/;

export function parseReleaseTarget(name: string): ReleaseTarget | null {
  const clean = cleanName(name);
  const episode = EPISODE.exec(clean);
  if (episode && normalizeTitle(episode[1]!)) {
    return { kind: "episode", title: normalizeTitle(episode[1]!), season: Number(episode[2]), episode: Number(episode[3]) };
  }
  const fansub = FANSUB_EPISODE.exec(clean);
  if (fansub && normalizeTitle(fansub[1]!)) {
    return { kind: "episode", title: normalizeTitle(fansub[1]!), season: Number(fansub[2]), episode: Number(fansub[3]) };
  }
  const season = SEASON.exec(clean);
  if (season && normalizeTitle(season[1]!)) {
    return { kind: "season", title: normalizeTitle(season[1]!), season: Number(season[2] ?? season[3]) };
  }
  const batch = name.trim().startsWith("[") ? BATCH.exec(clean) : null;
  if (batch && normalizeTitle(batch[1]!) && Number(batch[3]) > Number(batch[2])) {
    return { kind: "batch", title: normalizeTitle(batch[1]!), first: Number(batch[2]), last: Number(batch[3]) };
  }
  const absolute = name.trim().startsWith("[") ? ABSOLUTE.exec(clean) : null;
  if (absolute && normalizeTitle(absolute[1]!)) {
    return { kind: "absolute", title: normalizeTitle(absolute[1]!), number: Number(absolute[2]) };
  }
  const movie = MOVIE.exec(clean);
  if (movie && normalizeTitle(movie[1]!)) {
    return { kind: "movie", title: normalizeTitle(movie[1]!), year: Number(movie[2]) };
  }
  return null;
}

function sourceKindOf(text: string): ReleaseSourceKind {
  if (/\b(bd)?remux\b/i.test(text)) return "remux";
  if (/\buhd[ ._-]?blu[ ._-]?ray\b/i.test(text)) return "uhd-bluray";
  if (/\b(blu[ ._-]?ray|bdrip|brrip|bd25|bd50)\b/i.test(text)) return "bluray";
  if (/\bweb([ ._-]?(dl|rip))?\b/i.test(text)) return "web";
  if (/\b(hdtv|pdtv)\b/i.test(text)) return "hdtv";
  if (/\bdvd(rip)?\b/i.test(text)) return "dvd";
  return "unknown";
}

function codecOf(text: string): ReleaseCodec | null {
  if (/\bav1\b/i.test(text)) return "av1";
  if (/\b(x265|h[ .]?265|hevc|mpegh)\b/i.test(text) || /V_MPEGH/i.test(text)) return "h265";
  if (/\b(x264|h[ .]?264|avc)\b/i.test(text) || /V_MPEG4\/ISO\/AVC/i.test(text)) return "h264";
  if (/\bvc[ .-]?1\b/i.test(text)) return "vc1";
  if (/\bmpeg[ .-]?2\b/i.test(text)) return "mpeg2";
  if (/\bvp9\b/i.test(text)) return "vp9";
  return null;
}

/** Above these a reading is not a real release: more than a UHD disc's bitrate, a season pack of a terabyte. */
const MAX_BITRATE_BPS = 150e6;
const MAX_SIZE_BYTES = 1e12;

/**
 * "6 434", "20.6", "3,5", "1.234,5" and "1,234.5" as an amount of the given unit; NaN when it is not a number.
 * With both separators the last one is the decimal sign, and a repeated one ("1.234.567") groups thousands. One separator
 * before exactly three digits is ambiguous (15.200 kb/s, 4.592 GiB): it groups thousands when the amount then stays below
 * the maximum, otherwise it is a decimal sign. parseSizeInput in frontend/src/lib/formatters.ts reads a size the same way.
 */
function amountFrom(raw: string, unit: number, maximum: number): number {
  const compact = raw.replace(/[\s\u00a0\u2009\u202f]/g, "");
  if (/^[1-9]\d{0,2}([.,])\d{3}(?:\1\d{3})*$/.test(compact)) {
    const thousands = Number(compact.replace(/[.,]/g, "")) * unit;
    const repeated = compact.replace(/\d/g, "").length > 1;
    if (repeated || thousands < maximum) return thousands;
  }
  const parts = /^(\d+|\d{1,3}(?:\.\d{3})+(?=,)|\d{1,3}(?:,\d{3})+(?=\.))(?:[.,](\d+))?$/.exec(compact);
  return parts ? Number(`${parts[1]!.replace(/[.,]/g, "")}.${parts[2] ?? 0}`) * unit : Number.NaN;
}

/**
 * "6 309", "10,500", "20.6": spaces only between groups of three digits, so "23.976 8500" stays two numbers. A group never
 * starts inside another word or number: "AV1 950 kb/s" is 950.
 */
const NUMBER = "((?<![A-Za-z]-?|\\d|\\d[.,])\\d{1,3}(?:[ \\u00a0\\u2009\\u202f]\\d{3})+(?:[.,]\\d+)?|\\d+(?:[.,]\\d+)*)";
const BITRATE = new RegExp(`${NUMBER}\\s*(kb\\/s|kbps|kbit\\/?s?|mb\\/s|mbps|mbit\\/?s?)`, "i");
const SIZE = new RegExp(`${NUMBER}\\s*(TiB|GiB|MiB|KiB|TB|GB|MB|KB)\\b`, "i");
const SIZE_UNITS: Record<string, number> = { kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4 };

function bitrateFrom(text: string): number | null {
  const match = BITRATE.exec(text);
  if (!match) return null;
  const unit = match[2]!.toLowerCase().startsWith("m") ? 1e6 : 1e3;
  const firstGroup = /^\d+[ \u00a0\u2009\u202f]/;
  let number = match[1]!;
  let value = amountFrom(number, unit, MAX_BITRATE_BPS);
  // "H.264 950 kb/s": a first group that makes the bitrate impossible is a number of its own.
  while (value >= MAX_BITRATE_BPS && firstGroup.test(number)) {
    number = number.replace(firstGroup, "");
    value = amountFrom(number, unit, MAX_BITRATE_BPS);
  }
  return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

function sizeFrom(text: string): number | null {
  const match = SIZE.exec(text);
  if (!match) return null;
  const value = amountFrom(match[1]!, SIZE_UNITS[match[2]!.toLowerCase()]!, MAX_SIZE_BYTES);
  return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

/** "23.976" or "23,976", the first number of a text. */
function decimalFrom(text: string | undefined): number | null {
  const match = /\d+(?:[.,]\d+)?/.exec(text ?? "");
  return match ? Number(match[0].replace(",", ".")) : null;
}

/** "01:42:10", "1 h 42 min 10 s", "1h42m", "1h42", "102 min": the next number may follow a unit directly. */
function durationFrom(text: string): number | null {
  const clock = /(\d{1,2}):(\d{2}):(\d{2})/.exec(text);
  if (clock) return Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  const amount = (units: string) => decimalFrom(new RegExp(`(?<!\\d|\\d:)\\d+(?:[.,]\\d+)?(?=\\s*(?:${units})(?![a-z]))`, "i").exec(text)?.[0]);
  const hours = amount("hours?|hrs?|h");
  const minutes = amount("minutes?|mins?|mn|m") ?? decimalFrom(/\d\s*h\s*([0-5]?\d)(?![\d.,:]|\s*s(?:ec|\b))/i.exec(text)?.[1]);
  const seconds = amount("seconds?|secs?|s");
  if (hours === null && minutes === null && seconds === null) return null;
  return Math.round((hours ?? 0) * 3600 + (minutes ?? 0) * 60 + (seconds ?? 0));
}

/** One picture dimension: "1920", or grouped as MediaInfo ("1 920") and European NFOs ("1.920") write it. */
const GROUPED_PIXELS = "(?<!\\d)\\d{1,2}[ \\u00a0\\u2009\\u202f.,]\\d{3}(?!\\d)";
const PLAIN_PIXELS = "\\d{3,5}";
const PIXELS = new RegExp(`${GROUPED_PIXELS}|${PLAIN_PIXELS}`);
const sizePattern = (width: string) => new RegExp(`(${width})\\s*(?:pixels)?\\s*[x×*]\\s*(${GROUPED_PIXELS}|${PLAIN_PIXELS})`, "i");
const GROUPED_SIZE = sizePattern(GROUPED_PIXELS);
const PLAIN_SIZE = sizePattern(PLAIN_PIXELS);

function pixelsFrom(text: string): number | null {
  const match = PIXELS.exec(text);
  return match ? Number(match[0].replace(/\D/g, "")) : null;
}

/** Digits are joined only as one grouped number: "x264 1920x1080" is 1920 wide, "1 920 pixels x 1 080 pixels" too. */
function dimensionsFrom(text: string): { width: number; height: number } | null {
  const read = (pattern: RegExp) => {
    const match = pattern.exec(text);
    return match ? { width: pixelsFrom(match[1]!)!, height: pixelsFrom(match[2]!)! } : null;
  };
  const grouped = read(GROUPED_SIZE);
  const plain = read(PLAIN_SIZE);
  // "Main 10 720x576": wider than any film, while the picture without the number before it is an ordinary one.
  return grouped && plain && grouped.width / grouped.height > 2.8 && plain.width >= plain.height ? plain : grouped ?? plain;
}

const HDR_WORDS = /dolby[ ._-]?vision|\bdovi\b|\bDV\b|HDR10\+|SMPTE ST ?2094|HDR10(?!\+)|SMPTE ST ?2086|\bHDR\b|\bHLG\b/gi;

function hdrFormatOf(word: string): HdrFormat {
  const upper = word.toUpperCase();
  if (upper.startsWith("DOLBY") || upper === "DOVI" || upper === "DV") return "DV";
  if (upper === "HDR10+" || upper.includes("2094")) return "HDR10+";
  if (upper === "HLG") return "HLG";
  return "HDR10";
}

const AI_PATTERNS: RegExp[] = [/\bai[- ]?enhanced\b/i, /\bupscal\w*/i, /\bregraded?\b/i, /\btopaz\b/i];
const SECTION_HEADER = /^(video|audio|text|subtitles?|menu|general|chapters?)(?:\s*#\s*\d+)?\s*:?\s*$/i;
/** Splits " .runtime... 01:44:07     .size.... 65.69 GB" into one part per key. */
const KEY_SPLIT = /\s{3,}(?=\.?[A-Za-z][A-Za-z0-9 /+()-]{0,30}?(?:\.{2,}|\s*:))/;
const EDITIONS: Array<[RegExp, string]> = [
  [/\bextended\b/i, "Extended"], [/\bdirector'?s[ ._-]?cut\b/i, "Director's Cut"], [/\b(?:ultimate)[ ._-]cut\b/i, "Ultimate Cut"],
  [/\bfinal[ ._-]cut\b/i, "Final Cut"], [/\bimax\b/i, "IMAX"], [/\btheatrical\b/i, "Theatrical"], [/\buncut\b/i, "Uncut"], [/\bunrated\b/i, "Unrated"],
];
const DV_PROFILE: RegExp[] = [
  /dvhe\.0?(\d)/i, /\bdv\s*(\d)(?:\.\d)?\s*(?:\||:)/i, /(?:dolby[ ._-]?vision|\bdv\b)[^\n]{0,24}?profile[\s.:]*(\d)/i, /\bprofile[\s.:]*(\d)\b[^\n]{0,24}?dolby/i,
];
const KEY_VALUE = /^\s*\.?([A-Za-z][A-Za-z0-9 /+.()-]*?)\s*(?:\.{2,}\s*:?|:|\|)\s*(.*)$/;

/** The cut a release or file name states (Radarr's "{edition-Extended}" too), null when none. */
export function editionOf(text: string): string | null {
  return EDITIONS.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

export function readReleaseFacts(input: { releaseName: string; nfo: string; sizeBytes?: number }): ReleaseFacts {
  const name = input.releaseName.trim();
  let section = "";
  const audioCodecs = new Set<string>();
  let atmos = false;
  let channels: number | null = null;
  let subtitlesStated = false;
  let dutchSubtitles = false;
  const noteChannels = (count: number) => { if (count > 0 && count <= 16) channels = Math.max(channels ?? 0, count); };
  const noteAudio = (text: string, layouts: RegExp | null) => {
    for (const codec of audioCodecsIn(text)) audioCodecs.add(codec);
    if (ATMOS.test(text)) atmos = true;
    const bare = text.replace(WITH_UNIT, " ");
    const counted = /(\d{1,2})\s*(?:channels?|ch)\b/i.exec(bare);
    if (counted) noteChannels(Number(counted[1]));
    if (layouts) for (const layout of bare.matchAll(layouts)) noteChannels(Number(layout[1]) + Number(layout[2]));
  };
  /** "5.1" or "6 channels" in a channel field. */
  const noteChannelField = (value: string) => {
    const layout = /(?<!\d)([1-7])\.([01])(?!\d)/.exec(value);
    if (layout) { noteChannels(Number(layout[1]) + Number(layout[2])); return; }
    const count = /(\d{1,2})/.exec(value);
    if (count) noteChannels(Number(count[1]));
  };
  /** One MediaInfo audio track: Format and Format profile together ("DTS" + "MA / Core" is DTS-HD MA). */
  let track = "";
  const closeTrack = () => {
    if (!track) return;
    const profile = /\bprofile:([^\n]*)/i.exec(track)?.[1] ?? "";
    let text = track;
    // The core is part of the lossless track, not a lossy track of its own.
    if (/\bdts\b/i.test(track) && /\bX\b/.test(profile)) text = `${track.replace(/\bdts\b/gi, " ")} DTS:X`;
    else if (/\bdts\b/i.test(track) && /\bMA\b/.test(profile)) text = `${track.replace(/\bdts\b/gi, " ")} DTS-HD MA`;
    noteAudio(text, null);
    track = "";
  };
  let videoBitrate: number | null = null;
  let totalBitrate: number | null = null;
  let sourceBitrate: number | null = null;
  let crf: number | null = null;
  let size: number | null = null;
  let duration: number | null = null;
  let width: number | null = null;
  let height: number | null = null;
  let fps: number | null = null;
  let nfoCodec: ReleaseCodec | null = null;
  let nfoSource = "";
  let hdrStated = false;
  const hdrPresent = new Set<HdrFormat>();

  /** Each part of a line on its own ("HDR10: Yes   HDR10+: No"); a denial or tone mapping states HDR without adding it. */
  const noteHdr = (line: string) => {
    for (const segment of line.split(/\s{2,}(?=[A-Za-z][\w+.\- ]{0,20}?\s*[:|])|\s\/\s|;/)) {
      const text = segment.replace(/^\s*hdr ?format\b/i, "");
      const words = text.match(HDR_WORDS);
      if (!words) continue;
      hdrStated = true;
      if (/(?:\||:)\s*no\b|\b(no|not|without|removed|stripped)\b|tone ?mapp?(ed|ing)?|\bsdr\b/i.test(text)) continue;
      for (const word of words) hdrPresent.add(hdrFormatOf(word));
    }
  };

  for (const raw of input.nfo.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const header = SECTION_HEADER.exec(line);
    if (header) {
      closeTrack();
      section = header[1]!.toLowerCase();
      if (/^(text|subtitles?)$/.test(section)) subtitlesStated = true;
      continue;
    }
    noteHdr(line);
    let lineKey = "";
    for (const part of raw.split(KEY_SPLIT)) {
      const pair = KEY_VALUE.exec(part);
      if (!pair) continue;
      const key = pair[1]!.trim().toLowerCase().replace(/\s+/g, " ");
      lineKey ||= key;
      const value = pair[2]!.trim();
      if (!value) continue;
      // "Video : AVC   1920x1080   Bitrate: 9000 kbps" describes the video stream on one line.
      const inVideo = section === "video" || (lineKey === "video" && key !== "video");

      if (key === "video") {
        const at = /@\s*(.+)$/.exec(value);
        const stated = bitrateFrom(at ? at[1]! : value.replace(/\(source[^)]*\)/i, ""));
        if (stated !== null && videoBitrate === null) videoBitrate = stated;
        if (stated === null && videoBitrate === null) {
          const bare = /\|\s*(\d{3,6})\s*$/.exec(value);
          if (bare) videoBitrate = Number(bare[1]) * 1000;
        }
        crf ??= decimalFrom(/\bcrf\s*(\d+(?:[.,]\d+)?)/i.exec(value)?.[1]);
        const source = /\(source\s+([^)]*)\)/i.exec(value);
        if (source && sourceBitrate === null) sourceBitrate = bitrateFrom(source[1]!);
        const dims = dimensionsFrom(value);
        if (dims && width === null) { width = dims.width; height = dims.height; }
        fps ??= decimalFrom(/(?<!\d)(1?\d{2}(?:[.,]\d+)?)\s*fps/i.exec(value)?.[1]);
        nfoCodec ??= codecOf(value);
        continue;
      }
      // MediaInfo audio sections: the codec and the channel count, never the stream size or sampling rate.
      if (section === "audio" && /^(format|commercial name|codec id|codec|title)$/.test(key)) { track += `\n${value}`; continue; }
      if (section === "audio" && key === "format profile") { track += `\nprofile:${value}`; continue; }
      if ((section === "audio" && /^channel/.test(key)) || /^audio ?channels?$/.test(key)) { noteChannelField(value); continue; }
      if (/^audio\b/.test(key) && !/bit ?rate|language|size/.test(key)) { noteAudio(value, CHANNEL_LAYOUT); continue; }
      const subtitleKey = /^(subtitles?|subs?|subtitle\(s\))$/.test(key);
      if (subtitleKey || (/^(text|subtitles?)$/.test(section) && /^(language|title)$/.test(key))) {
        subtitlesStated = true;
        if (DUTCH.test(value)) dutchSubtitles = true;
        if (subtitleKey) continue;
      }
      if (/^overall bit ?rate$/.test(key)) { totalBitrate ??= bitrateFrom(value); continue; }
      if (/^source bit ?rate$/.test(key)) { sourceBitrate ??= bitrateFrom(value); continue; }
      if (/^bit ?rate$/.test(key)) { if (inVideo && videoBitrate === null) videoBitrate = bitrateFrom(value); continue; }
      if (/^video bit ?rate$/.test(key)) { videoBitrate ??= bitrateFrom(value); continue; }
      if (/^(file )?size$/.test(key)) { size ??= sizeFrom(value); continue; }
      if (/^(duration|runtime|run time|length)$/.test(key)) { duration ??= durationFrom(value); continue; }
      if (key === "resolution") {
        const dims = dimensionsFrom(value);
        if (dims && width === null) { width = dims.width; height = dims.height; }
        continue;
      }
      if (key === "width") { width ??= pixelsFrom(value); continue; }
      if (key === "height") { height ??= pixelsFrom(value); continue; }
      if (/^frame ?rate$/.test(key)) { fps ??= decimalFrom(value); continue; }
      if (/^bit ?depth$/.test(key) && inVideo) { hdrStated = true; continue; }
      if (key === "source") { nfoSource ||= value; continue; }
      if ((inVideo && /^(format|codec|codec id)$/.test(key)) || /^(codec info|video codec)$/.test(key)) {
        nfoCodec ??= codecOf(value);
      }
    }
  }

  closeTrack();

  const nameTokens = cleanName(name).split(/[ ._\-[\]()]+/).filter(Boolean);
  for (const token of nameTokens) {
    const upper = token.toUpperCase();
    if (upper === "DV" || upper === "DOVI") { hdrPresent.add("DV"); hdrStated = true; }
    if (upper === "HDR10+" || upper === "HDR10PLUS") { hdrPresent.add("HDR10+"); hdrStated = true; }
    if (upper === "HDR10" || upper === "HDR") { hdrPresent.add("HDR10"); hdrStated = true; }
    if (upper === "HLG") { hdrPresent.add("HLG"); hdrStated = true; }
  }

  const aiMarkers = new Set<string>();
  // Only after the year or episode code: before it, "AI" is part of the title.
  const anchor = nameTokens.findIndex((token) => /^(19|20)\d{2}$|^S\d{1,2}(E\d{1,3})?$|^season$/i.test(token));
  if (nameTokens.slice(anchor + 1).some((token) => token.toLowerCase() === "ai")) aiMarkers.add("AI");
  for (const pattern of AI_PATTERNS) {
    for (const text of [name, input.nfo]) {
      const hit = new RegExp(pattern.source, "gi");
      for (let match = hit.exec(text); match; match = hit.exec(text)) {
        if (!/\b(no|not|non|without)[\s-]+$/i.test(text.slice(Math.max(0, match.index - 12), match.index))) aiMarkers.add(match[0]);
      }
    }
  }

  let dvProfile: number | null = null;
  for (const pattern of DV_PROFILE) {
    const hit = pattern.exec(input.nfo);
    if (hit) { dvProfile = Number(hit[1]); break; }
  }
  if (!hdrPresent.has("DV")) dvProfile = null;
  // Profiles 7 and 8 carry an HDR10 base layer: they play as HDR10 where Dolby Vision is not supported.
  // Profile 8.4 has an HLG base, not HDR10.
  const hlgBase = hdrPresent.has("HLG") || /(?:profile|\bdv)[\s.:]*8\.4\b/i.test(input.nfo);
  if (dvProfile === 7 || (dvProfile === 8 && !hlgBase)) hdrPresent.add("HDR10");
  const afterTitle = nameTokens.slice(anchor + 1).join(" ");
  // Audio in the name only from the resolution or source on: before it are the title and an episode title ("Magnum.Opus").
  const technical = nameTokens.findIndex((token, index) => index > anchor && TECHNICAL_TOKEN.test(token));
  const tokenStarts = [...cleanName(name).matchAll(/[^ ._\-[\]()]+/g)].map((match) => match.index);
  const nameTail = technical >= 0 ? cleanName(name).slice(tokenStarts[technical]) : "";
  const spaced = nameTail.replace(/[._]/g, (separator, at: number, text: string) => /\d/.test(text[at - 1] ?? "") && /\d/.test(text[at + 1] ?? "") ? separator : " ");
  noteAudio(spaced, NAME_LAYOUT);
  if (DUTCH_SUBS_NAME.test(nameTail.replace(/[._]/g, " "))) { subtitlesStated = true; dutchSubtitles = true; }
  const target = parseReleaseTarget(name);
  // An edition is a movie's cut; after an episode code it is the episode title ("S02E05.The.Final.Cut").
  const edition = target?.kind === "movie" ? editionOf(afterTitle) : null;

  const nameSource = sourceKindOf(name);
  const nameClass = /\b(2160|1440|1080|720|576|480)[pi]\b/i.exec(name);
  const finalSize = size ?? (input.sizeBytes && input.sizeBytes > 0 ? Math.round(input.sizeBytes) : null);
  const perEpisode = /per\s+epis\w*/i.test(input.nfo);
  // A season pack's size is the whole season, its NFO runtime usually one episode: they do not divide.
  const sizeMatchesDuration = target?.kind !== "season" || perEpisode;
  const total = totalBitrate ?? (finalSize !== null && duration && sizeMatchesDuration ? Math.round(finalSize * 8 / duration) : null);

  return {
    name,
    target,
    source: nameSource !== "unknown" ? nameSource : sourceKindOf(nfoSource),
    codec: nfoCodec ?? codecOf(name),
    width,
    height,
    resolutionClass: width !== null && height !== null ? resolutionClass(width, height)
      : nameClass ? Number(nameClass[1]) : /\b4k\b/i.test(name) ? 2160 : null,
    fps,
    videoBitrateBps: videoBitrate,
    totalBitrateBps: total,
    sourceBitrateBps: sourceBitrate,
    crf,
    sizeBytes: finalSize,
    durationSeconds: duration,
    perEpisode,
    hdr: HDR_ORDER.filter((format) => hdrPresent.has(format)),
    hdrStated,
    dvProfile,
    edition,
    aiMarkers: [...aiMarkers],
    audio: { codecs: AUDIO_CODECS.filter((codec) => audioCodecs.has(codec)), atmos, channels },
    subtitles: { stated: subtitlesStated, dutch: dutchSubtitles },
    // The name without its group ("x264-AMF") and only the NFO lines that name the encoder.
    gpuEncoded: GPU_ENCODER.test(cleanName(name).replace(/-[^-.\s]+$/, ""))
      || input.nfo.split(/\r?\n/).some((line) => ENCODER_LINE.test(line) && GPU_ENCODER.test(line)),
  };
}
