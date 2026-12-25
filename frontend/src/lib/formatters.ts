const countFormatter = new Intl.NumberFormat("nl-BE");
const byteFormatter = new Intl.NumberFormat("nl-BE", {
  maximumFractionDigits: 1,
  minimumFractionDigits: 0,
});
const percentageFormatter = new Intl.NumberFormat("nl-BE", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const timeFormatter = new Intl.DateTimeFormat("nl-BE", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const dateTimeFormatter = new Intl.DateTimeFormat("nl-BE", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export function formatCount(value: number): string {
  return countFormatter.format(value);
}

/** "1 bestand", "0 bestanden", "1.250 bestanden": Dutch uses the singular only for exactly one. */
export function countWords(value: number, singular: string, plural: string): string {
  return `${formatCount(value)} ${value === 1 ? singular : plural}`;
}

/** A size in decimal units; "Onbekend" when the size is not known, "0 B" for a real zero. */
export function formatBytes(value?: number | null): string {
  if (value == null || Number.isNaN(value)) {
    return "Onbekend";
  }
  if (value <= 0) {
    return "0 B";
  }

  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let unitIndex = 0;
  let readableValue = value;

  while (readableValue >= 1000 && unitIndex < units.length - 1) {
    readableValue /= 1000;
    unitIndex += 1;
  }

  return `${byteFormatter.format(readableValue)} ${units[unitIndex]}`;
}

/**
 * The estimated new size of a file of `bytes` that keeps `share` of its size. When it rounds to the same figure as the
 * source ("5 GB → geschat 5 GB"), the figure says nothing: then it is "ongeveer even groot".
 */
export function formatEstimate(bytes: number, share: number): string {
  const estimate = formatBytes(bytes * share);
  return estimate === formatBytes(bytes) ? "ongeveer even groot" : estimate;
}

/** Free storage as the storage gate counts it: on Unraid most free space can lie below the floor of the disks. */
export function formatFreeStorage(storage: { availableBytes: number; filesystemFreeBytes?: number | null }): string {
  return storage.filesystemFreeBytes == null
    ? `${formatBytes(storage.availableBytes)} vrij`
    : `${formatBytes(storage.availableBytes)} bruikbaar van ${formatBytes(storage.filesystemFreeBytes)} vrij`;
}

export function formatBinaryBytes(value?: number | null): string {
  if (!value || value <= 0) {
    return "0 B";
  }

  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let unitIndex = 0;
  let readableValue = value;

  while (readableValue >= 1024 && unitIndex < units.length - 1) {
    readableValue /= 1024;
    unitIndex += 1;
  }

  return `${byteFormatter.format(readableValue)} ${units[unitIndex]}`;
}

/** A percentage as the payload has it, written the Belgian way without a space before the sign; a dash when there is none. */
export function formatPercent(value: number | null | undefined, maximumFractionDigits = 1): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${value.toLocaleString("nl-BE", { maximumFractionDigits })}%`;
}

/** A quality score (VMAF, XPSNR) with a decimal comma, as every other number in the app. */
export function formatScore(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("nl-BE", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function formatPercentage(value: number): string {
  return `${percentageFormatter.format(value)}%`;
}

export function formatTimeStamp(value?: string | null): string {
  if (!value) {
    return "Wacht op eerste synchronisatie";
  }

  const parsed = new Date(value);

  if (Number.isNaN(parsed.getTime())) {
    return value;
  }

  return timeFormatter.format(parsed);
}

const BRUSSELS = "Europe/Brussels";
const freshnessTitleFormatter = new Intl.DateTimeFormat("nl-BE", { dateStyle: "long", timeStyle: "medium", hourCycle: "h23", timeZone: BRUSSELS });
const freshnessDateFormatter = new Intl.DateTimeFormat("nl-BE", { day: "numeric", month: "short", timeZone: BRUSSELS });
const brusselsDayFormatter = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: BRUSSELS });

/**
 * How fresh the shown data is: the age in words ("zojuist", "3 min geleden", "2 u geleden"), with the date when the
 * moment was not today in Brussels, and the full nl-BE date and 24-hour time for the title attribute.
 */
export function formatFreshness(value: string | null | undefined, now: Date = new Date()): { label: string; title: string | undefined } {
  if (!value) return { label: formatTimeStamp(null), title: undefined };
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return { label: `Bijgewerkt ${value}`, title: undefined };
  const minutes = Math.floor(Math.max(0, now.getTime() - parsed.getTime()) / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const age = minutes < 1 ? "zojuist"
    : minutes < 60 ? `${minutes} min geleden`
    : hours < 24 ? `${hours} u geleden`
    : `${formatCount(days)} ${days === 1 ? "dag" : "dagen"} geleden`;
  const today = brusselsDayFormatter.format(parsed) === brusselsDayFormatter.format(now);
  return {
    label: today ? `Bijgewerkt ${age}` : `Bijgewerkt ${age} · ${freshnessDateFormatter.format(parsed)}`,
    title: freshnessTitleFormatter.format(parsed),
  };
}

export function formatDateTime(value?: string | null): string {
  if (!value) {
    return "Onbekend";
  }

  const parsed = new Date(value);

  if (Number.isNaN(parsed.getTime())) {
    return value;
  }

  return dateTimeFormatter.format(parsed);
}

export function formatTitleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function toInitials(value: string): string {
  const initials = value
    .split(/[\s:.-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((segment) => segment[0]?.toUpperCase() ?? "")
    .join("");

  return initials || "MC";
}

const EPISODE_CODE = /(?:^|[^a-z0-9])s(\d{1,2})e(\d{1,3})(?![0-9])/i;

// Series titles alone are ambiguous in lists ("#LikeMe" three times); add the
// episode code from the file name when the title does not already carry it.
export function titleWithEpisode(title: string, path?: string | null): string {
  const fileName = path?.split(/[/\\]/).pop() ?? "";
  const match = EPISODE_CODE.exec(fileName);
  if (!match) return title;
  const code = `S${match[1]!.padStart(2, "0")}E${match[2]!.padStart(2, "0")}`;
  return title.toUpperCase().includes(code) ? title : `${title} · ${code}`;
}

// A detail that merely repeats its heading adds noise; keep only the new part.
export function withoutRepeatedLead(title: string, detail?: string | null): string | null {
  if (!detail) return null;
  const trimmed = detail.trim();
  const lead = title.trim();
  const next = trimmed.charAt(lead.length);
  if (!trimmed.toLowerCase().startsWith(lead.toLowerCase()) || (next !== "" && !/[\s;:,.–-]/.test(next))) return trimmed;
  const rest = trimmed.slice(lead.length).replace(/^[\s;:,.–-]+/, "");
  return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : null;
}

const CODEC_LABELS: Record<string, string> = {
  av1: "AV1", h264: "H.264", avc: "H.264", x264: "H.264", h265: "HEVC", hevc: "HEVC", x265: "HEVC",
  vp9: "VP9", mpeg2video: "MPEG-2", mpeg4: "MPEG-4", vc1: "VC-1",
};

/** One display name per codec, whether the source reports h265, hevc or x265. */
export function formatCodec(value: string): string;
export function formatCodec(value: string | null | undefined): string | undefined;
export function formatCodec(value: string | null | undefined): string | undefined {
  if (value == null) return undefined;
  return CODEC_LABELS[value.trim().toLowerCase()] ?? value.toUpperCase();
}

/** Where the quality part of a file name starts (Sonarr/Radarr naming): it is not part of the title. */
const QUALITY_TAIL = /(?:\s+-)?\s+(?:\[.*|(?:Bluray|Blu-ray|WEBDL|WEB-DL|WEBRip|HDTV|DVD|SDTV|Remux|Raw-HD|BR-DISK)(?:[-\s].*)?)$/i;
const FILE_EPISODE = /^(.*?)[\s.-]+(S\d{1,3}E\d{1,3}(?:-?E\d{1,3})*)\b[\s.-]*(.*)$/i;

/**
 * A short title from a media file name, for when no library title is linked: "Black Lightning · S03E08" with the
 * episode title apart, or "Dune (2021)". The quality part (Bluray-1080p, Remux, …) and the extension are left out;
 * an unknown name stays readable as it is, without its extension.
 */
export function parseMediaFileName(fileName: string): { episodeTitle: string | null; title: string } {
  let base = fileName.replace(/\.[a-z0-9]{2,4}$/i, "").trim();
  if (!/\s/.test(base)) base = base.replace(/[._]+/g, " ").trim();
  const episode = FILE_EPISODE.exec(base);
  if (episode && episode[1]!.trim()) {
    const rest = episode[3]!.replace(QUALITY_TAIL, "").replace(/[\s-]+$/, "").trim();
    return { episodeTitle: rest || null, title: `${episode[1]!.trim()} · ${episode[2]!.toUpperCase()}` };
  }
  const film = base.replace(QUALITY_TAIL, "").trim();
  return { episodeTitle: null, title: film || base || fileName };
}

const SIZE_INPUT_UNITS: Record<string, number> = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4 };

/** Above this a reading is not a real release: a season pack of a terabyte. */
const MAX_SIZE_BYTES = 1e12;

/**
 * A size as trackers write it ("36,2 GB", "1.03 GiB", "8.734 MB", "900MB") in bytes; null when it is not a size.
 * Reads separators as amountFrom in backend/src/domain/releaseNfo.ts does, where the rule is explained.
 */
export function parseSizeInput(text: string): number | null {
  const match = /^\s*(\d[\d\s.,]*?)\s*(TiB|GiB|MiB|KiB|TB|GB|MB|KB|B)\s*$/i.exec(text);
  if (!match) return null;
  const raw = match[1]!.replace(/\s/g, "");
  const unit = SIZE_INPUT_UNITS[match[2]!.toLowerCase()]!;
  if (/^[1-9]\d{0,2}([.,])\d{3}(?:\1\d{3})*$/.test(raw)) {
    const thousands = Number(raw.replace(/[.,]/g, "")) * unit;
    const repeated = raw.replace(/\d/g, "").length > 1;
    if (repeated || thousands < MAX_SIZE_BYTES) return thousands;
  }
  const parts = /^(\d+|\d{1,3}(?:\.\d{3})+(?=,)|\d{1,3}(?:,\d{3})+(?=\.))(?:[.,](\d+))?$/.exec(raw);
  const bytes = parts ? Math.round(Number(`${parts[1]!.replace(/[.,]/g, "")}.${parts[2] ?? 0}`) * unit) : 0;
  return bytes > 0 ? bytes : null;
}
