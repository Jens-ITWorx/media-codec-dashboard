import type { Codec, CodecStatus } from "./media";
import { scoreMediaPriority, type PriorityBand } from "./priorityScoring";
import type { MediaSource, MediaType } from "../repositories/mediaRepository";
import { escapeCsvCell } from "./csv";

type CsvMediaItem = {
  codecNormalized?: Codec | null;
  codecRaw?: string | null;
  lastImportedAt?: string | null;
  mediaType?: MediaType | null;
  path?: string | null;
  priorityBand?: PriorityBand;
  priorityReasons?: string[];
  priorityScore?: number;
  qualityProfile?: string | null;
  resolution?: string | null;
  secondaryTitle?: string | null;
  sizeBytes?: number | null;
  source?: MediaSource | null;
  status: CodecStatus;
  title: string;
  updatedAt?: string | null;
};

const CSV_HEADERS = [
  "priorityScore",
  "priorityBand",
  "priorityReasons",
  "source",
  "mediaType",
  "title",
  "secondaryTitle",
  "status",
  "codecNormalized",
  "codecRaw",
  "resolution",
  "sizeBytes",
  "sizeGiB",
  "qualityProfile",
  "path",
  "lastImportedAt",
  "updatedAt",
] as const;

function toSizeGiB(value?: number | null): string {
  if (value == null || value <= 0) {
    return "";
  }

  return (value / 1024 ** 3).toFixed(2);
}

function toPriorityFields(item: CsvMediaItem): {
  priorityBand: PriorityBand;
  priorityReasons: string[];
  priorityScore: number;
} {
  if (item.priorityScore != null && item.priorityBand && item.priorityReasons) {
    return {
      priorityBand: item.priorityBand,
      priorityReasons: item.priorityReasons,
      priorityScore: item.priorityScore,
    };
  }

  return scoreMediaPriority({
    codecNormalized: item.codecNormalized,
    mediaType: item.mediaType,
    resolution: item.resolution,
    sizeBytes: item.sizeBytes,
    status: item.status,
  });
}

export function createMediaCsv(items: CsvMediaItem[]): string {
  const rows = items.map((item) => {
    const priority = toPriorityFields(item);

    return [
      priority.priorityScore,
      priority.priorityBand,
      priority.priorityReasons.join("; "),
      item.source,
      item.mediaType,
      item.title,
      item.secondaryTitle,
      item.status,
      item.codecNormalized,
      item.codecRaw,
      item.resolution,
      item.sizeBytes,
      toSizeGiB(item.sizeBytes),
      item.qualityProfile,
      item.path,
      item.lastImportedAt,
      item.updatedAt,
    ].map(escapeCsvCell).join(",");
  });

  return `${CSV_HEADERS.join(",")}\n${rows.join("\n")}${rows.length > 0 ? "\n" : ""}`;
}

export function createMediaCsvFilename(workspace: "films" | "priorities", timestamp: Date = new Date()): string {
  const datestamp = timestamp.toISOString().slice(0, 10);

  return `media-codec-${workspace}-${datestamp}.csv`;
}
