import type { DatabaseConnection } from "../db/connection";
import { codecEfficiency, estimateRelease, fileEfficiency, type LibraryFacts, type ReleaseVerdict } from "../domain/releaseEstimate";
import { PRESERVATION_REASON_LABELS, type PreservationReasonCode } from "../domain/preservation";
import {
  AUDIO_CODECS, audioCodecsIn, editionOf, GPU_ENCODER, normalizeTitle, readReleaseFacts, resolutionClass, stripYear,
  type HdrFormat, type ReleaseFacts, type ReleaseTarget,
} from "../domain/releaseNfo";
import type { QualityAuditItem } from "./qualityReportStore";

export type ReleaseEstimateInput = { releaseName: string; nfo: string; sizeBytes?: number; target?: string };
export type ReleaseCandidate = { key: string; label: string };
export type ReleaseEstimateResult = {
  release: ReleaseFacts;
  match: {
    status: "matched" | "ambiguous" | "not-found" | "unparsed"; candidates: ReleaseCandidate[]; selected: string | null;
    /** Something to know about the match itself (a year off by one, absolute numbering). */
    note: string | null;
  };
  library: LibraryFacts | null;
  verdict: ReleaseVerdict | null;
};
export type ReleaseEstimateService = { estimate(input: ReleaseEstimateInput): ReleaseEstimateResult };

type Row = {
  id: number; instance_id: string; instance_label: string; media_type: "movie" | "episode"; title: string;
  secondary_title: string | null; codec_normalized: string; resolution: string | null; size_bytes: number | null;
  path: string; series_external_id: string | null;
};
type Group = { key: string; label: string; rows: Row[]; season: boolean };

const SELECT = `
  SELECT m.id, m.instance_id, COALESCE(si.label, m.instance_id) AS instance_label, m.media_type, m.title,
         m.secondary_title, m.codec_normalized, m.resolution, m.size_bytes, m.path, m.series_external_id
  FROM media_items m
  LEFT JOIN source_instances si ON si.source = m.source AND si.instance_id = m.instance_id`;

/** Same canonical form as qualityLibraryIdentity: forward slashes, no trailing slash, lower case. */
function canonicalPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}

function seriesFolder(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 1 ? parts[1]! : "";
}

function titleMatches(row: Row, title: string): boolean {
  const own = normalizeTitle(row.title);
  const names = new Set([own, stripYear(own)]);
  if (row.media_type === "episode") names.add(normalizeTitle(seriesFolder(row.path)));
  return names.has(title) || names.has(stripYear(title));
}

function pad(value: number): string { return String(value).padStart(2, "0"); }

function mostCommon<T>(values: T[]): T | null {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best: T | null = null;
  let bestCount = 0;
  for (const [value, count] of counts) if (count > bestCount) { best = value; bestCount = count; }
  return best;
}

/** HDR formats of one audited file. null = the audit could not tell. */
function hdrOf(item: QualityAuditItem): HdrFormat[] | null {
  const type = item.hdrType ?? "";
  if (/dolby/i.test(type)) return item.playbackCompatibility?.status === "hdr10-base" ? ["DV", "HDR10"] : ["DV"];
  if (/hdr10\+/i.test(type)) return ["HDR10+"];
  if (/hdr10/i.test(type)) return ["HDR10"];
  if (/hlg/i.test(type)) return ["HLG"];
  if (/^sdr$/i.test(type)) return [];
  return null;
}

function classOfLabel(resolution: string | null): number | null {
  const match = /(\d{3,4})p/i.exec(resolution ?? "");
  return match ? Number(match[1]) : null;
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** Radarr's "{edition-Extended}", else a cut named after "(year)": the title itself never counts ("Uncut Gems"). */
function libraryEdition(name: string): string | null {
  const tag = /\{edition-([^}]+)\}/i.exec(name);
  if (tag) return editionOf(tag[1]!) ?? tag[1]!.trim();
  const afterYear = name.split(/\((?:19|20)\d{2}\)/).slice(1).join(" ");
  return afterYear ? editionOf(afterYear) : null;
}

/** ffprobe codec names as the audit writes them ("ac3, truehd"). */
const PROBE_AUDIO: Record<string, string> = {
  truehd: "TrueHD", eac3: "E-AC3", ac3: "AC3", dts: "DTS", flac: "FLAC", aac: "AAC", opus: "Opus", mp3: "MP3", mp2: "MP2",
};

/** The audit cannot tell lossless DTS from lossy DTS; a Radarr/Sonarr file name ("DTS-HD MA 5.1", "TrueHD Atmos 7.1") can. */
function audioOf(item: QualityAuditItem, name: string): LibraryFacts["audio"] {
  const probed = new Set((item.audioCodecs ?? "").split(",").map((codec) => codec.trim().toLowerCase()).filter(Boolean)
    .map((codec) => (codec.startsWith("pcm") ? "PCM" : PROBE_AUDIO[codec])).filter((codec): codec is string => Boolean(codec)));
  // Only the quality part Radarr/Sonarr add after the resolution ("Bluray-1080p x264 TrueHD Atmos 7.1"), never the title.
  const quality = /\d{3,4}p\b(.*)$/i.exec(name)?.[1] ?? "";
  const named = audioCodecsIn(quality.replace(/[._]/g, " "));
  const losslessDts = named.find((codec) => codec === "DTS-HD MA" || codec === "DTS:X");
  if (losslessDts && probed.delete("DTS")) probed.add(losslessDts);
  const channels = item.maxAudioChannels > 0 ? item.maxAudioChannels : null;
  if (probed.size === 0 && channels === null) return null;
  return { codecs: AUDIO_CODECS.filter((codec) => probed.has(codec)), channels, atmos: named.length > 0 ? /\batmos\b/i.test(quality) : null };
}

/** "a (b; c); d" → "a (b; c)": the audit separates its reasons with "; " outside brackets. */
function firstReason(reasons: string): string | null {
  let depth = 0;
  let start = 0;
  const parts: string[] = [];
  for (let index = 0; index < reasons.length; index += 1) {
    const character = reasons[index];
    if (character === "(") depth += 1;
    else if (character === ")") depth = Math.max(0, depth - 1);
    else if (character === ";" && depth === 0) { parts.push(reasons.slice(start, index)); start = index + 1; }
  }
  parts.push(reasons.slice(start));
  return parts.map((part) => part.trim()).find((part) => part && !/^geen duidelijke technische waarschuwingen$/i.test(part)) ?? null;
}

function auditOf(item: QualityAuditItem): LibraryFacts["audit"] {
  if (!item.priorityLabel) return null;
  const disposition = item.sourceDisposition?.code;
  const replace = disposition === "replace-required" ? "required" : disposition === "upgrade-optional" ? "optional" : null;
  const reason = replace === "required" ? item.sourceDisposition?.reasonLabel || firstReason(item.reasons ?? "") : firstReason(item.reasons ?? "");
  return { priority: item.priorityLabel, reason: reason ?? null, replace };
}

function preservedOf(item: QualityAuditItem): LibraryFacts["preserved"] {
  const code = item.preservationReason as PreservationReasonCode | null | undefined;
  return code && PRESERVATION_REASON_LABELS[code] ? { code, label: PRESERVATION_REASON_LABELS[code] } : null;
}

/** The audit's AV1 health of the file: probable loss or worth a check against comparable files; a verified conversion is neither. */
function av1HealthOf(item: QualityAuditItem): LibraryFacts["av1Health"] {
  const status = item.codec?.toLowerCase() === "av1" ? item.av1Health?.status : null;
  if (status !== "probable-loss" && status !== "inspect") return null;
  return { status, reason: item.av1Health.reasons?.[0] ?? firstReason(item.reasons ?? "") ?? null, share: null };
}

type TranscodeRow = { encoder: string | null; source_codec: string | null; source_size_bytes: number | null; scored: string | null };

/**
 * The platform's conversion whose output is the file on disk now (same size): a later download replaces the file and ends it.
 * The queue run and the Flow run of one conversion both match; the Flow run names the encoder and carries the score.
 */
function transcodeOf(rows: TranscodeRow[]): LibraryFacts["transcode"] {
  if (rows.length === 0) return null;
  const first = <K extends keyof TranscodeRow>(key: K) => rows.map((row) => row[key]).find((value) => value !== null && value !== "") ?? null;
  const encoder = first("encoder") as string | null;
  // "vmaf|96.13|1": metric, score and pass of one comparison.
  const scored = rows.map((row) => row.scored?.split("|")).find((parts) => parts && parts.length === 3 && Number.isFinite(Number(parts[1])));
  return {
    encoder,
    gpu: encoder ? GPU_ENCODER.test(encoder) : null,
    sourceCodec: first("source_codec") as string | null,
    sourceSizeBytes: first("source_size_bytes") as number | null,
    metric: scored ? { name: scored[0] === "xpsnr" ? "XPSNR" : "VMAF", score: Number(scored[1]), passed: scored[2] === "1" } : null,
    share: null,
    sourceWeight: null,
  };
}

function factsOf(row: Row, item: QualityAuditItem | undefined, transcode: LibraryFacts["transcode"]): Omit<LibraryFacts, "label" | "episodes"> {
  const edition = row.media_type === "movie" ? libraryEdition(fileName(row.path)) : null;
  if (item) {
    const hdr = hdrOf(item);
    const size = item.sizeBytes > 0 ? item.sizeBytes : row.size_bytes;
    const duration = item.durationSeconds > 0 ? item.durationSeconds : null;
    return {
      codec: item.codec || null,
      resolutionClass: item.width > 0 && item.height > 0 ? resolutionClass(item.width, item.height) : classOfLabel(row.resolution),
      hdr: hdr ?? [],
      hdrKnown: hdr !== null,
      videoBitrateBps: item.videoBitrateBps > 0 ? item.videoBitrateBps : null,
      totalBitrateBps: size && duration ? Math.round(size * 8 / duration) : null,
      sizeBytes: size ?? null,
      durationSeconds: duration,
      sourceTier: item.sourceTier || null,
      dvOnly: item.playbackCompatibility?.status === "dolby-vision-only",
      fps: item.fps > 0 ? item.fps : null,
      edition,
      audio: audioOf(item, fileName(row.path)),
      audit: auditOf(item),
      preserved: preservedOf(item),
      transcode,
      av1Health: av1HealthOf(item),
      efficiency: null,
    };
  }
  return {
    codec: row.codec_normalized === "unknown" ? null : row.codec_normalized,
    resolutionClass: classOfLabel(row.resolution),
    hdr: [],
    hdrKnown: false,
    videoBitrateBps: null,
    totalBitrateBps: null,
    sizeBytes: row.size_bytes,
    durationSeconds: null,
    sourceTier: null,
    dvOnly: false,
    fps: null,
    edition,
    audio: null,
    audit: null,
    preserved: null,
    transcode,
    av1Health: null,
    efficiency: null,
  };
}

function sum(values: Array<number | null>): number | null {
  const known = values.filter((value): value is number => value !== null);
  return known.length > 0 ? known.reduce((total, value) => total + value, 0) : null;
}

const WEAK = new Set(["HOOG", "ZEER HOOG", "KRITIEK"]);

/** A season's audio: codecs most episodes have, the usual channel count; Atmos only when every file name says the same. */
function seasonAudio(parts: Array<Omit<LibraryFacts, "label" | "episodes">>): LibraryFacts["audio"] {
  const known = parts.map((part) => part.audio).filter((audio): audio is NonNullable<LibraryFacts["audio"]> => audio !== null);
  if (known.length === 0) return null;
  const atmos = known.map((audio) => audio.atmos);
  return {
    codecs: AUDIO_CODECS.filter((codec) => known.filter((audio) => audio.codecs.includes(codec)).length * 2 >= known.length),
    channels: mostCommon(known.map((audio) => audio.channels).filter((value): value is number => value !== null)),
    atmos: atmos.every((value) => value === true) ? true : atmos.every((value) => value === false) ? false : null,
  };
}

/**
 * Weak or kept for the season when at least half of all its episodes are; "n van m afleveringen" says how many.
 * Unknown when the audit has seen fewer than half of them.
 */
function seasonAudit(parts: Array<Omit<LibraryFacts, "label" | "episodes">>): LibraryFacts["audit"] {
  const audits = parts.map((part) => part.audit).filter((audit): audit is NonNullable<LibraryFacts["audit"]> => audit !== null);
  if (audits.length === 0 || audits.length * 2 < parts.length) return null;
  const isWeak = (audit: NonNullable<LibraryFacts["audit"]>) => audit.replace === "required" || WEAK.has(audit.priority);
  const required = audits.filter((audit) => audit.replace === "required").length;
  const weak = audits.filter(isWeak);
  if (required * 2 >= parts.length) {
    return { priority: mostCommon(weak.map((audit) => audit.priority))!, reason: `${required} van ${parts.length} afleveringen`, replace: "required" };
  }
  if (weak.length * 2 >= parts.length) {
    return { priority: mostCommon(weak.filter((audit) => WEAK.has(audit.priority)).map((audit) => audit.priority)) ?? mostCommon(weak.map((audit) => audit.priority))!, reason: `${weak.length} van ${parts.length} afleveringen`, replace: null };
  }
  const fine = audits.length === parts.length && audits.every((audit) => audit.priority === "GEEN" && audit.replace === null);
  return { priority: fine ? "GEEN" : mostCommon(audits.filter((audit) => !isWeak(audit)).map((audit) => audit.priority))!, reason: null, replace: null };
}

function seasonPreserved(parts: Array<Omit<LibraryFacts, "label" | "episodes">>): LibraryFacts["preserved"] {
  const kept = parts.map((part) => part.preserved).filter((value): value is NonNullable<LibraryFacts["preserved"]> => value !== null);
  if (kept.length === 0 || kept.length * 2 < parts.length) return null;
  const code = mostCommon(kept.map((value) => value.code))!;
  return { code, label: `${kept.find((value) => value.code === code)!.label}, ${kept.length} van ${parts.length} afleveringen` };
}

/**
 * Converted for the season when at least half its episodes are. GPU or CPU only when more than half are, and only in the
 * codec the season is counted in: otherwise the GPU weight would land on originals.
 */
function seasonTranscode(parts: Array<Omit<LibraryFacts, "label" | "episodes">>, files: Array<Omit<LibraryFacts, "label" | "episodes">>, seasonCodec: string | null): LibraryFacts["transcode"] {
  const converted = parts.map((part) => part.transcode).filter((value): value is NonNullable<LibraryFacts["transcode"]> => value !== null);
  if (converted.length === 0 || converted.length * 2 < parts.length) return null;
  // The season's source when every episode was converted from a known one and is timed: the ceiling for a season pack.
  const sources = files.map((file) => file.transcode).filter((value): value is NonNullable<LibraryFacts["transcode"]> => Boolean(value?.sourceSizeBytes));
  const whole = sources.length === files.length && files.every((file) => file.durationSeconds !== null);
  const most = (flag: boolean) => parts.filter((part) => part.transcode?.gpu === flag && part.codec === seasonCodec).length * 2 > parts.length;
  const gpu = most(true) ? true : most(false) ? false : null;
  const matching = converted.filter((value) => value.gpu === gpu);
  return {
    encoder: gpu === null ? null : mostCommon(matching.map((value) => value.encoder).filter((value): value is string => value !== null)),
    gpu,
    sourceCodec: mostCommon(converted.map((value) => value.sourceCodec).filter((value): value is string => value !== null)),
    sourceSizeBytes: whole ? sources.reduce((total, value) => total + value.sourceSizeBytes!, 0) : null,
    // Passed only when every episode's conversion measured close to its source.
    metric: whole && converted.every((value) => value.metric?.passed) ? { name: "VMAF", score: Math.min(...converted.map((value) => value.metric!.score)), passed: true } : null,
    share: `${converted.length} van ${parts.length} afleveringen`,
    sourceWeight: whole ? sources.reduce((total, value) => total + value.sourceSizeBytes! * codecEfficiency(value.sourceCodec), 0)
      / sources.reduce((total, value) => total + value.sourceSizeBytes!, 0) : null,
  };
}

/** Probable loss or a check for the season when at least half its episodes have it. */
function seasonAv1Health(parts: Array<Omit<LibraryFacts, "label" | "episodes">>): LibraryFacts["av1Health"] {
  const loss = parts.filter((part) => part.av1Health?.status === "probable-loss");
  const flagged = parts.filter((part) => part.av1Health !== null);
  const pick = loss.length * 2 >= parts.length ? loss : flagged.length * 2 >= parts.length ? flagged : null;
  if (!pick || pick.length === 0) return null;
  return {
    status: pick === loss ? "probable-loss" : "inspect",
    reason: mostCommon(pick.map((part) => part.av1Health?.reason ?? null).filter((reason): reason is string => reason !== null)),
    share: `${pick.length} van ${parts.length} afleveringen`,
  };
}

/** The season's codec weight per file, each with its own codec and GPU encode: by video bitrate and by size. */
function seasonEfficiency(files: Array<Omit<LibraryFacts, "label" | "episodes">>): LibraryFacts["efficiency"] {
  const weight = (part: Omit<LibraryFacts, "label" | "episodes">) => fileEfficiency(part.codec, part.transcode?.gpu === true);
  // Over the files the season's own bitrates count: video over those with a bitrate, total over the timed ones.
  const weighed = (value: (part: Omit<LibraryFacts, "label" | "episodes">) => number | null) => {
    const known = files.filter((file) => value(file) !== null && value(file)! > 0);
    const total = known.reduce((sum, part) => sum + value(part)!, 0);
    return total > 0 ? known.reduce((sum, part) => sum + value(part)! * weight(part), 0) / total : null;
  };
  return {
    video: weighed((part) => part.videoBitrateBps),
    total: weighed((part) => part.durationSeconds !== null ? part.sizeBytes : null),
    gpu: files.some((file) => file.transcode?.gpu === true),
  };
}

/**
 * parts: the facts per episode, for what most episodes have. files: the same facts once per file, for what adds up: a file
 * with two episodes has one size, one runtime and one bitrate.
 */
function seasonFacts(parts: Array<Omit<LibraryFacts, "label" | "episodes">>, files: Array<Omit<LibraryFacts, "label" | "episodes">>): Omit<LibraryFacts, "label" | "episodes"> {
  const bitrates = files.map((file) => file.videoBitrateBps).filter((value): value is number => value !== null);
  const timed = files.filter((file) => file.sizeBytes !== null && file.durationSeconds !== null);
  const timedSize = sum(timed.map((part) => part.sizeBytes));
  const timedDuration = sum(timed.map((part) => part.durationSeconds));
  const hdrKnown = parts.every((part) => part.hdrKnown);
  return {
    codec: mostCommon(parts.map((part) => part.codec).filter((codec): codec is string => codec !== null)),
    resolutionClass: mostCommon(parts.map((part) => part.resolutionClass).filter((value): value is number => value !== null)),
    hdr: hdrKnown ? (["DV", "HDR10+", "HDR10", "HLG"] as HdrFormat[]).filter((format) => parts.every((part) => part.hdr.includes(format))) : [],
    hdrKnown,
    videoBitrateBps: bitrates.length > 0 ? Math.round(bitrates.reduce((total, value) => total + value, 0) / bitrates.length) : null,
    totalBitrateBps: timedSize && timedDuration ? Math.round(timedSize * 8 / timedDuration) : null,
    sizeBytes: sum(files.map((file) => file.sizeBytes)),
    durationSeconds: sum(files.map((file) => file.durationSeconds)),
    sourceTier: mostCommon(parts.map((part) => part.sourceTier).filter((tier): tier is string => tier !== null)),
    dvOnly: parts.length > 0 && parts.every((part) => part.dvOnly),
    fps: mostCommon(parts.map((part) => part.fps).filter((value): value is number => value !== null)),
    edition: null,
    audio: seasonAudio(parts),
    audit: seasonAudit(parts),
    preserved: seasonPreserved(parts),
    transcode: seasonTranscode(parts, files, mostCommon(parts.map((part) => part.codec).filter((codec): codec is string => codec !== null))),
    av1Health: seasonAv1Health(parts),
    efficiency: seasonEfficiency(files),
  };
}

export function createReleaseEstimateService(deps: {
  db: DatabaseConnection;
  /** findById adds the platform's decisions (source advice, a kept original) that the raw snapshot lacks. */
  qualityReport?: { readSnapshot(): { items: QualityAuditItem[] } | null; findById?(id: string): QualityAuditItem | null };
  /** Audit path → library path (QUALITY_PATH_MAPPINGS). The report's items carry no media id, so they are found by path. */
  mapAuditPath?: (path: string) => string;
}): ReleaseEstimateService {
  const mapAuditPath = deps.mapAuditPath ?? ((path: string) => path);
  const transcodes = deps.db.prepare(`
    SELECT t.encoder, t.source_codec, t.source_size_bytes,
           (SELECT q.metric || '|' || q.mean_score || '|' || q.passed FROM quality_comparisons q WHERE q.external_run_id = t.external_run_id AND q.metric IN ('vmaf', 'xpsnr')
            ORDER BY q.created_at DESC, q.id DESC LIMIT 1) AS scored
    FROM transcode_runs t
    WHERE t.media_id = ? AND t.state = 'completed' AND t.preservation_reason IS NULL AND t.output_size_bytes IN (?, ?)
    ORDER BY t.encoder IS NULL, COALESCE(t.completed_at, t.updated_at) DESC`);
  const movies = deps.db.prepare(`${SELECT} WHERE m.media_type = 'movie' AND m.secondary_title IN (?, ?, ?) ORDER BY m.id`);
  const episodes = deps.db.prepare(`${SELECT} WHERE m.media_type = 'episode' AND UPPER(m.secondary_title) LIKE ? ORDER BY m.secondary_title, m.id`);

  function groupsFor(target: Exclude<ReleaseTarget, { kind: "absolute" | "batch" }>): Group[] {
    if (target.kind === "movie") {
      const titled = (movies.all(String(target.year), String(target.year - 1), String(target.year + 1)) as Row[])
        .filter((row) => titleMatches(row, target.title));
      // Radarr and releases differ by a year now and then; a neighbouring year only counts when the exact one is absent.
      const exact = titled.filter((row) => row.secondary_title === String(target.year));
      return (exact.length > 0 ? exact : titled).map((row) => ({
        key: `media:${row.id}`, label: `${row.title} ${row.secondary_title ?? ""} · ${row.resolution ?? "resolutie onbekend"} · ${row.instance_label}`, rows: [row], season: false,
      }));
    }
    if (target.kind === "episode") {
      const code = `S${pad(target.season)}E${pad(target.episode)}`;
      return (episodes.all(`${code}%`) as Row[]).filter((row) => titleMatches(row, target.title)).map((row) => ({
        key: `media:${row.id}`, label: `${row.title} ${code} · ${row.resolution ?? "resolutie onbekend"} · ${row.instance_label}`, rows: [row], season: false,
      }));
    }
    const rows = (episodes.all(`S${pad(target.season)}E%`) as Row[]).filter((row) => titleMatches(row, target.title));
    const groups = new Map<string, Group>();
    for (const row of rows) {
      const series = row.series_external_id ?? `f-${normalizeTitle(seriesFolder(row.path)).replace(/\s/g, "-")}`;
      const key = `season:${row.instance_id}:${series}:${target.season}`;
      const group = groups.get(key) ?? { key, label: "", rows: [], season: true };
      group.rows.push(row);
      groups.set(key, group);
    }
    return [...groups.values()].map((group) => {
      const first = group.rows[0]!;
      const resolution = mostCommon(group.rows.map((row) => row.resolution).filter((value): value is string => value !== null));
      return { ...group, label: `${first.title} seizoen ${target.season} · ${group.rows.length} afleveringen · ${resolution ?? "resolutie onbekend"} · ${first.instance_label}` };
    });
  }

  function libraryFacts(group: Group): LibraryFacts {
    const pathOf = new Map(group.rows.map((row) => [row.id, canonicalPath(row.path)]));
    /** One file per path: a file with several episodes has a media item for each. */
    const files = new Map<string, { rows: Row[]; item?: QualityAuditItem }>();
    for (const row of group.rows) {
      const file = files.get(pathOf.get(row.id)!) ?? { rows: [] };
      file.rows.push(row);
      files.set(pathOf.get(row.id)!, file);
    }
    for (const item of deps.qualityReport?.readSnapshot()?.items ?? []) {
      const file = files.get(pathOf.get(item.library?.mediaId ?? Number.NaN) ?? canonicalPath(mapAuditPath(item.path)));
      if (file) file.item ??= item;
    }
    // Only the matched files get the platform's decisions: a lookup per file, not over the whole report.
    const decided = (item: QualityAuditItem | undefined) => (item && item.id ? deps.qualityReport?.findById?.(item.id) ?? item : item);
    const facts = new Map([...files].map(([path, file]) => {
      const row = file.rows.find((candidate) => candidate.size_bytes !== null) ?? file.rows[0]!;
      const item = decided(file.item);
      // The audit may still describe the file before its conversion: the library's own size counts too.
      const sizes = [item && item.sizeBytes > 0 ? item.sizeBytes : null, row.size_bytes].filter((size): size is number => size !== null && size > 0);
      // A conversion is recorded under one of the file's episodes.
      const runs = sizes.length > 0 ? file.rows.flatMap(({ id }) => transcodes.all(id, sizes[0], sizes[sizes.length - 1]) as TranscodeRow[]) : [];
      return [path, factsOf(row, item, transcodeOf(runs))] as const;
    }));
    const parts = group.rows.map((row) => facts.get(pathOf.get(row.id)!)!);
    const label = group.label.split(" · ")[0]!;
    return group.season ? { label, ...seasonFacts(parts, [...facts.values()]), episodes: group.rows.length } : { label, ...parts[0]!, episodes: null };
  }

  return {
    estimate(input) {
      const release = readReleaseFacts(input);
      if (!release.target) {
        return { release, match: { status: "unparsed", candidates: [], selected: null, note: null }, library: null, verdict: estimateRelease(release, null) };
      }
      if (release.target.kind === "absolute") {
        const note = `Doorlopend afleveringsnummer (${release.target.number}): je bibliotheek telt per seizoen. Kies zelf de aflevering en zoek op SxxEyy.`;
        return { release, match: { status: "not-found", candidates: [], selected: null, note }, library: null, verdict: estimateRelease(release, null) };
      }
      if (release.target.kind === "batch") {
        const note = `Batch van afleveringen ${release.target.first} t/m ${release.target.last}: je bibliotheek telt per seizoen. Kies zelf één aflevering en zoek op SxxEyy.`;
        return { release, match: { status: "not-found", candidates: [], selected: null, note }, library: null, verdict: estimateRelease(release, null) };
      }
      const target = release.target;
      const groups = groupsFor(target).slice(0, 20);
      const candidates = groups.map(({ key, label }) => ({ key, label }));
      const chosen = groups.length === 1 ? groups[0]! : groups.find((group) => group.key === input.target) ?? null;
      const status = groups.length === 0 ? "not-found" : chosen ? "matched" : "ambiguous";
      const library = chosen ? libraryFacts(chosen) : null;
      const libraryYear = chosen && target.kind === "movie" ? chosen.rows[0]!.secondary_title : null;
      const note = target.kind === "movie" && libraryYear && libraryYear !== String(target.year)
        ? `Jaartal wijkt één jaar af (${target.year} in de release, ${libraryYear} in je bibliotheek)` : null;
      return { release, match: { status, candidates, selected: chosen?.key ?? null, note }, library, verdict: estimateRelease(release, library) };
    },
  };
}
