import { LOSSLESS_AUDIO, resolutionClass as resolutionClassOf } from "./releaseNfo";
import type { HdrFormat, ReleaseFacts, ReleaseSourceKind } from "./releaseNfo";

/** What the library knows about the version you already have. null = not known. */
export type LibraryFacts = {
  label: string;
  codec: string | null;
  resolutionClass: number | null;
  hdr: HdrFormat[];
  hdrKnown: boolean;
  videoBitrateBps: number | null;
  totalBitrateBps: number | null;
  sizeBytes: number | null;
  durationSeconds: number | null;
  sourceTier: string | null;
  episodes: number | null;
  /** Dolby Vision without an HDR10 base (audit: dolby-vision-only): does not play on HDR10 devices. */
  dvOnly: boolean;
  fps: number | null;
  /** The cut your file name states (Extended, Director's Cut, ...), null when it states none. */
  edition: string | null;
  /** Codecs as in AUDIO_CODECS ("DTS" may be lossless: the audit cannot tell); atmos null when your file name does not say. */
  audio: { codecs: string[]; channels: number | null; atmos: boolean | null } | null;
  /** The quality audit on your version: its priority to download again, and "required"/"optional" when the platform advises a new source. */
  audit: { priority: string; reason: string | null; replace: "required" | "optional" | null } | null;
  /** Why the platform kept your original instead of converting it to AV1, null when it did not. */
  preserved: { code: string; label: string } | null;
  /**
   * When the platform converted your file and the file on disk is that output: the encoder (gpu null when it was not recorded),
   * the source it came from and the measured score against that source. share: "n van m afleveringen" for a season.
   */
  transcode: {
    encoder: string | null; gpu: boolean | null; sourceCodec: string | null; sourceSizeBytes: number | null;
    /** passed: the conversion met the platform's quality target against its source. */
    metric: { name: "VMAF" | "XPSNR"; score: number; passed: boolean } | null; share: string | null;
    /** A season's source codec weight, per episode by source size; null for a single file (its sourceCodec gives it). */
    sourceWeight: number | null;
  } | null;
  /** The audit's verdict on an AV1 file against comparable files in your library, when it found something. */
  av1Health: { status: "probable-loss" | "inspect"; reason: string | null; share: string | null } | null;
  /**
   * A season's codec weight, GPU encodes included, weighed per episode by video bitrate and by size.
   * null for a single file: its codec and transcode give the weight.
   */
  efficiency: { video: number | null; total: number | null; gpu: boolean } | null;
};

/** An estimate from stated facts, never a measurement. */
export type ReleaseVerdict = { kind: "promising" | "doubtful" | "not-better"; reasons: string[] };

/** Same weights as CODEC_EFFICIENCY in tools/library-quality-auditor/library_quality_auditor.py. */
export const CODEC_EFFICIENCY: Record<string, number> = {
  av1: 1.8, hevc: 1.5, h265: 1.5, vp9: 1.45, h264: 1.0, avc: 1.0, vc1: 0.78, mpeg4: 0.72, mpeg2: 0.58, mpeg2video: 0.58, mpeg1video: 0.45,
};
const DEFAULT_EFFICIENCY = 0.85;
/**
 * Measured on this library: on 165 sources encoded by both, SVT-AV1 needed a median 71% of the size NVENC needed
 * for the same VMAF target (encoder_passes, 2026-12-22). A GPU encode gets that share of its codec's weight.
 * Measured on kept SDR sources up to 1080p with AV1; applied to other GPU encoders, HDR and 4K as the best estimate there is.
 * (encoderPassService's SVT_SIZE_FACTOR only orders the SVT-AV1 work and keeps its own older figure.)
 */
export const GPU_ENCODE_FACTOR = 0.71;
/** A weighted bitrate at or below 0.75× is lower, at or above 1.25× higher. */
export const BITRATE_MARGIN = 0.25;

export function codecEfficiency(codec: string | null): number {
  if (!codec) return DEFAULT_EFFICIENCY;
  return CODEC_EFFICIENCY[codec.toLowerCase().replace(/[^a-z0-9]/g, "")] ?? DEFAULT_EFFICIENCY;
}

const SOURCE_LABELS: Record<ReleaseSourceKind, string> = {
  remux: "remux", "uhd-bluray": "UHD Blu-ray", bluray: "Blu-ray", web: "WEB", hdtv: "HDTV", dvd: "DVD", unknown: "onbekend",
};
const DISC_SOURCES: ReleaseSourceKind[] = ["remux", "uhd-bluray", "bluray"];
/** The audit's "zeer lage codec-genormaliseerde bitrate": below this a higher resolution gains nothing. */
export const STARVED_BPPF = 0.03;
/** A runtime differing more than this (and more than RUNTIME_SECONDS) suggests another cut. */
const RUNTIME_SHARE = 0.03;
const RUNTIME_SECONDS = 90;
const HDR10_BASES: HdrFormat[] = ["HDR10", "HDR10+"];
const WEAK_PRIORITIES = new Set(["HOOG", "ZEER HOOG", "KRITIEK"]);

function layout(channels: number): string {
  if (channels === 8) return "7.1";
  if (channels === 6) return "5.1";
  if (channels === 2) return "2.0";
  if (channels === 1) return "1.0";
  return `${channels} kanalen`;
}

function list(formats: string[]): string {
  return formats.length <= 1 ? formats.join("") : `${formats.slice(0, -1).join(", ")} en ${formats[formats.length - 1]}`;
}

function totalBitrate(sizeBytes: number | null, durationSeconds: number | null): number | null {
  return sizeBytes !== null && sizeBytes > 0 && durationSeconds !== null && durationSeconds > 0
    ? Math.round(sizeBytes * 8 / durationSeconds) : null;
}

/** The runtime the release size covers. A season pack's size is the whole season unless the NFO says "per episode". */
function releaseDuration(release: ReleaseFacts, library: LibraryFacts): number | null {
  if (library.episodes === null || release.target?.kind !== "season") return release.durationSeconds ?? library.durationSeconds;
  if (!release.perEpisode) return library.durationSeconds;
  return release.durationSeconds ?? (library.durationSeconds !== null ? library.durationSeconds / library.episodes : null);
}

function decimal(value: number, digits: number): string {
  return value.toFixed(digits).replace(".", ",");
}

/** Codec-weighted bits per pixel per frame, as the audit's equivalent_h264_bppf. null when the bitrate is unknown. */
function weightedBppf(release: ReleaseFacts, library: LibraryFacts): number | null {
  const bitrate = release.videoBitrateBps ?? release.totalBitrateBps ?? totalBitrate(release.sizeBytes, releaseDuration(release, library));
  const releaseClass = release.resolutionClass;
  if (bitrate === null || releaseClass === null) return null;
  const sameClass = release.width !== null && release.height !== null && resolutionClassOf(release.width, release.height) === releaseClass;
  const pixels = sameClass ? release.width! * release.height! : Math.round(releaseClass * 16 / 9) * releaseClass;
  const fps = release.fps ?? library.fps ?? 24;
  return (bitrate / (pixels * fps)) * codecEfficiency(release.codec) * (release.gpuEncoded ? GPU_ENCODE_FACTOR : 1);
}

/** Codec weight of a file, its GPU encode included. */
export function fileEfficiency(codec: string | null, gpu: boolean): number {
  return codecEfficiency(codec) * (gpu ? GPU_ENCODE_FACTOR : 1);
}

export function estimateRelease(release: ReleaseFacts, library: LibraryFacts | null): ReleaseVerdict | null {
  if (release.aiMarkers.length > 0) {
    return { kind: "not-better", reasons: [`AI-bewerking of upscale (${release.aiMarkers.join(", ")})`] };
  }
  if (!library) return null;
  const positives: string[] = [];
  const negatives: string[] = [];
  const neutral: string[] = [];
  /** Shown, never weighed: about your version or the release alone. */
  const context: string[] = [];
  /** Gains that alone are little over a version the audit finds fine. */
  const minor = new Set<string>();

  const releaseClass = release.resolutionClass;
  const libraryClass = library.resolutionClass;
  if (releaseClass !== null && libraryClass !== null && releaseClass !== libraryClass) {
    const text = `(${releaseClass}p tegenover ${libraryClass}p)`;
    if (releaseClass > libraryClass) {
      const bppf = weightedBppf(release, library);
      if (bppf !== null && bppf < STARVED_BPPF) neutral.push(`Hogere resolutie ${text}, maar zeer lage bitrate voor die resolutie (${decimal(bppf, 3)} bpp/f)`);
      else positives.push(`Hogere resolutie ${text}`);
    } else negatives.push(`Lagere resolutie ${text}`);
  }

  // Dolby Vision without a base layer (profile 5) does not play on HDR10 devices; discs always carry one.
  const releaseHasBase = release.hdr.some((format) => HDR10_BASES.includes(format) || format === "HLG");
  const releaseDvOnly = release.hdr.includes("DV") && !releaseHasBase && !DISC_SOURCES.includes(release.source)
    && release.dvProfile !== 7 && release.dvProfile !== 8;
  if (releaseDvOnly) {
    if (release.dvProfile === 5) negatives.push("Dolby Vision zonder HDR10-basis (profiel 5): speelt niet af op HDR10-apparaten");
    else neutral.push(`Dolby Vision zonder vermelde HDR10-basis; bij ${release.source === "web" ? "WEB" : "deze bron"} is dat vaak profiel 5`);
  }

  if (library.hdrKnown) {
    const gainsBase = library.dvOnly && release.hdr.some((format) => HDR10_BASES.includes(format));
    if (gainsBase) positives.push("Heeft een HDR10-basis; jouw versie is Dolby Vision zonder HDR10 en speelt niet af op HDR10-apparaten");
    const added = release.hdr.filter((format) => !library.hdr.includes(format)
      && !(releaseDvOnly && format === "DV") && !(gainsBase && HDR10_BASES.includes(format)));
    if (added.length > 0) positives.push(`Voegt ${list(added)} toe`);
    const missing = library.hdr.filter((format) => !release.hdr.includes(format) && !(gainsBase && format === "DV"));
    if (missing.length > 0) {
      if (release.hdrStated) negatives.push(`Mist ${list(missing)} van jouw versie`);
      else neutral.push(`De release noemt geen HDR; jouw versie heeft ${list(missing)}`);
    }
  }

  // A file that names no cut is usually the theatrical one.
  const releaseCut = release.edition === "Theatrical" ? null : release.edition;
  const libraryCut = library.edition === "Theatrical" ? null : library.edition;
  if (releaseCut !== libraryCut) {
    if (releaseCut && libraryCut) neutral.push(`Release is de ${releaseCut}-versie, jouw bestand de ${libraryCut}-versie`);
    else if (releaseCut) neutral.push(`Release is de ${releaseCut}-versie; jouw bestand noemt die versie niet`);
    else neutral.push(`Jouw bestand is de ${libraryCut}-versie; de release noemt geen versie`);
  }
  if (release.target?.kind !== "season" && release.durationSeconds !== null && library.durationSeconds !== null && library.durationSeconds > 0) {
    const difference = Math.abs(release.durationSeconds - library.durationSeconds);
    if (difference > RUNTIME_SECONDS && difference / library.durationSeconds > RUNTIME_SHARE) {
      neutral.push(`Speelduur wijkt af (${Math.round(release.durationSeconds / 60)} min tegenover ${Math.round(library.durationSeconds / 60)} min): mogelijk een andere versie`);
    }
  }

  if (DISC_SOURCES.includes(release.source) && library.sourceTier && /WEB|HDTV|DVD/i.test(library.sourceTier)) {
    positives.push(`Betere bron (${SOURCE_LABELS[release.source]} tegenover ${library.sourceTier})`);
  } else if (release.source === "remux" && library.transcode) {
    // Your "remux" was converted: a real remux is the untouched disc again.
    positives.push("Betere bron (remux tegenover jouw omgezette versie)");
  } else if (release.source === "remux" && library.sourceTier && /blu-?ray/i.test(library.sourceTier) && !/remux/i.test(library.sourceTier)) {
    // Your version is an encode of the same disc; the remux is that disc untouched.
    positives.push(`Betere bron (remux tegenover jouw ${library.sourceTier}-encode)`);
  }

  let bitrateGain: string | null = null;
  let bitrateCompared = false;
  if (releaseClass !== null && releaseClass === libraryClass) {
    let pair: { label: string; release: number; library: number } | null = null;
    if (release.videoBitrateBps !== null && library.videoBitrateBps !== null) {
      pair = { label: "Videobitrate", release: release.videoBitrateBps, library: library.videoBitrateBps };
    } else {
      const releaseTotal = release.totalBitrateBps ?? totalBitrate(release.sizeBytes, releaseDuration(release, library));
      const libraryTotal = library.totalBitrateBps ?? totalBitrate(library.sizeBytes, library.durationSeconds);
      if (releaseTotal !== null && libraryTotal !== null) pair = { label: "Totale bitrate", release: releaseTotal, library: libraryTotal };
    }
    if (pair && pair.library > 0) {
      bitrateCompared = true;
      const ourGpu = release.gpuEncoded;
      const season = library.efficiency;
      const theirGpu = season ? season.gpu : library.transcode?.gpu === true;
      const theirWeight = (pair.label === "Videobitrate" ? season?.video : season?.total) ?? fileEfficiency(library.codec, library.transcode?.gpu === true);
      const ratio = (pair.release * fileEfficiency(release.codec, ourGpu)) / (pair.library * theirWeight);
      const percent = Math.round(Math.abs(1 - ratio) * 100);
      const weighed = ourGpu || theirGpu ? "gewogen per codec en GPU-encoder" : "gewogen per codec";
      if (ratio <= 1 - BITRATE_MARGIN) negatives.push(`${pair.label} ${percent}% lager dan jouw versie (${weighed})`);
      if (ratio >= 1 + BITRATE_MARGIN) {
        const text = `${pair.label} ${percent}% hoger dan jouw versie (${weighed})`;
        positives.push(text);
        minor.add(text);
        bitrateGain = text;
      }
    }
  }

  const theirs = library.audio;
  const ours = release.audio;
  if (theirs && ours.codecs.length + (ours.channels ?? 0) > 0) {
    const gain = (text: string) => { positives.push(text); minor.add(text); };
    if (ours.channels !== null && theirs.channels !== null) {
      if (ours.channels < theirs.channels && theirs.channels >= 6) negatives.push(`Minder audiokanalen (${layout(ours.channels)} tegenover ${layout(theirs.channels)})`);
      if (ours.channels >= 6 && theirs.channels <= 2) gain(`Meer audiokanalen (${layout(ours.channels)} tegenover ${layout(theirs.channels)})`);
    }
    const ourLossless = ours.codecs.filter((codec) => LOSSLESS_AUDIO.has(codec));
    const theirLossless = theirs.codecs.filter((codec) => LOSSLESS_AUDIO.has(codec));
    if (ourLossless.length > 0 && theirLossless.length === 0 && !theirs.codecs.includes("DTS")) gain(`Voegt lossless audio toe (${ourLossless[0]})`);
    // "DTS-HD" without MA may well be lossless: no loss claimed.
    if (theirLossless.length > 0 && ours.codecs.length > 0 && ourLossless.length === 0 && !ours.codecs.includes("DTS-HD")) negatives.push(`Mist lossless audio van jouw versie (${theirLossless[0]})`);
    if (ours.atmos && theirs.atmos === false) gain("Voegt Dolby Atmos toe");
    if (theirs.atmos === true && ours.codecs.length > 0 && !ours.atmos) negatives.push("Mist Dolby Atmos van jouw versie");
  }

  // A higher resolution or added HDR is another picture than your version has.
  const newPicture = positives.some((reason) => reason.startsWith("Hogere resolutie") || reason.startsWith("Voegt ") && /DV|HDR|HLG/.test(reason) || reason.startsWith("Heeft een HDR10-basis"));

  // Your version was made from its source and measured close to it: an encode no better than that source
  // is no better than your version, whatever its bitrate over your transcode. Without a passing measurement it may have lost much.
  const source = library.transcode?.metric?.passed ? library.transcode : null;
  const sourceTotal = source?.sourceSizeBytes ? totalBitrate(source.sourceSizeBytes, library.durationSeconds) : null;
  const releaseTotal = release.totalBitrateBps ?? totalBitrate(release.sizeBytes, releaseDuration(release, library));
  if (source && sourceTotal !== null && releaseTotal !== null && releaseClass !== null && releaseClass === libraryClass) {
    const ratio = (releaseTotal * fileEfficiency(release.codec, release.gpuEncoded)) / (sourceTotal * (source.sourceWeight ?? codecEfficiency(source.sourceCodec)));
    const weighed = release.gpuEncoded ? "gewogen per codec en GPU-encoder" : "gewogen per codec";
    bitrateCompared = true;
    if (ratio < 1 + BITRATE_MARGIN && release.source !== "remux" && !newPicture) {
      const size = ratio <= 1 - BITRATE_MARGIN ? `${Math.round((1 - ratio) * 100)}% lager` : "vergelijkbaar";
      negatives.push(`Niet beter dan de bron waaruit jouw versie gemaakt is (totale bitrate ${size}, ${weighed})`);
      if (bitrateGain) positives.splice(positives.indexOf(bitrateGain), 1);
    } else if (ratio >= 1 + BITRATE_MARGIN && bitrateGain) {
      // More than your transcode says little: say how much more than the source it was made from.
      const text = `Totale bitrate ${Math.round((ratio - 1) * 100)}% hoger dan de bron van jouw versie (${weighed})`;
      positives[positives.indexOf(bitrateGain)] = text;
      minor.add(text);
    }
  }

  // A passing measurement of your conversion against its source outweighs the audit's estimate from comparable files.
  const health = library.transcode?.metric?.passed ? null : library.av1Health;
  const healthShare = health?.share ? ` (${health.share})` : "";
  const healthReason = health?.reason ? `: ${health.reason}` : "";
  if (health?.status === "probable-loss") {
    // A weakness of your version, weighed only for a release that shows something of its own.
    const text = `Jouw AV1-versie toont volgens de audit waarschijnlijk zichtbaar verlies${healthShare}${healthReason}`;
    if (bitrateCompared || positives.length > 0) positives.push(text);
    else context.push(text);
  }
  else if (health?.status === "inspect") context.push(`De audit wil jouw AV1-versie laten nakijken${healthShare}${healthReason}`);

  const audit = library.audit;
  // For an AV1 version with probable loss the health line above already says why.
  if (audit?.replace === "required") {
    if (health?.status !== "probable-loss") context.push(`Jouw versie moet volgens de audit vervangen worden${audit.reason ? `: ${audit.reason}` : ""}`);
  } else if (audit && WEAK_PRIORITIES.has(audit.priority)) {
    context.push(`Jouw versie staat in de audit op prioriteit ${audit.priority} voor opnieuw downloaden${audit.reason ? `: ${audit.reason}` : ""}`);
  }
  const fine = audit !== null && audit.priority === "GEEN" && audit.replace === null;
  if (fine && positives.length > 0 && negatives.length === 0 && positives.every((reason) => minor.has(reason))) {
    neutral.push("Jouw versie heeft volgens de audit geen technische waarschuwingen; alleen meer bitrate of betere audio is weinig winst");
  }

  // Kept because AV1 could not keep its quality at a useful size: grain and detail that an encode rarely keeps.
  // A higher resolution or added HDR is another picture, not a re-encode of the one AV1 could not shrink.
  const kept = library.preserved;
  if (kept?.code === "quality-size-tradeoff" && release.source !== "remux" && !newPicture) {
    neutral.push(`Jouw versie is bewust onaangeroerd behouden (${kept.label}); een encode is daar zelden beter`);
  } else if (kept) context.push(`Jouw versie is bewust onaangeroerd behouden (${kept.label})`);

  if (release.subtitles.dutch) context.push("Met Nederlandse ondertitels");
  else if (release.subtitles.stated) context.push("Release noemt geen Nederlandse ondertitels");

  const weighed = [...positives, ...negatives, ...neutral];
  const reasons = [...weighed, ...context];
  if (positives.length > 0 && negatives.length === 0 && neutral.length === 0) return { kind: "promising", reasons };
  if (negatives.length > 0 && positives.length === 0) return { kind: "not-better", reasons };
  return { kind: "doubtful", reasons: weighed.length > 0 ? reasons : ["Geen duidelijk verschil", ...context] };
}
