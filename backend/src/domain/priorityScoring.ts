import type { Codec, CodecStatus } from "./media";
import type { MediaType } from "../repositories/mediaRepository";

export type PriorityBand = "low" | "medium" | "high" | "critical";

export type PriorityScoringInput = {
  codecNormalized?: Codec | null;
  mediaType?: MediaType | null;
  resolution?: string | null;
  sizeBytes?: number | null;
  status: CodecStatus;
};

export type PriorityInsight = {
  priorityBand: PriorityBand;
  priorityReasons: string[];
  priorityScore: number;
};

const GIB = 1024 ** 3;

export function codecConversionPriority(codec?: string | null): number {
  const normalized = codec?.toLowerCase() ?? "unknown";
  if (normalized === "h264" || normalized === "avc") return 0;
  if (normalized === "h265" || normalized === "hevc") return 1;
  return 2;
}

export function codecConversionYieldWeight(codec?: string | null): number {
  const priority = codecConversionPriority(codec);
  return priority === 0 ? 30 : priority === 1 ? 18 : 8;
}

function has4kResolution(resolution?: string | null): boolean {
  const normalized = resolution?.toLowerCase() ?? "";

  return normalized.includes("2160") || normalized.includes("4k") || normalized.includes("3840");
}

function has1080pResolution(resolution?: string | null): boolean {
  return resolution?.toLowerCase().includes("1080") ?? false;
}

function addReason(reasons: string[], reason: string): void {
  if (!reasons.includes(reason)) {
    reasons.push(reason);
  }
}

export function scoreMediaPriority(input: PriorityScoringInput): PriorityInsight {
  let score = 0;
  const reasons: string[] = [];

  if (input.status === "unknown") {
    score += 55;
    addReason(reasons, "Codec vraagt handmatige controle");
  } else if (input.status === "non-av1") {
    score += 35;
    addReason(reasons, "Bekende niet-AV1-codec biedt een opslagkans");
  }

  if (input.codecNormalized === "h264") {
    score += codecConversionYieldWeight(input.codecNormalized);
    addReason(reasons, "H.264/AVC krijgt voorrang voor de grootste codecwinst");
  } else if (input.codecNormalized === "h265") {
    score += codecConversionYieldWeight(input.codecNormalized);
    addReason(reasons, "HEVC/H.265 biedt een gerichte opslagkans");
  } else if (input.codecNormalized === "unknown") {
    score += 15;
    addReason(reasons, "Codec kon nog niet betrouwbaar worden herkend");
  }

  if (input.sizeBytes != null) {
    if (input.sizeBytes >= 20 * GIB) {
      score += 25;
      addReason(reasons, "Zeer groot bestand boven 20 GB");
    } else if (input.sizeBytes >= 8 * GIB) {
      score += 18;
      addReason(reasons, "Groot bestand boven 8 GB");
    } else if (input.sizeBytes >= 4 * GIB) {
      score += 10;
      addReason(reasons, "Middelgroot bestand boven 4 GB");
    }
  }

  if (has4kResolution(input.resolution)) {
    score += 15;
    addReason(reasons, "4K/UHD-bron");
  } else if (has1080pResolution(input.resolution)) {
    score += 5;
    addReason(reasons, "1080p-bron");
  }

  if (input.mediaType === "movie" && input.status !== "av1") {
    score += 5;
    addReason(reasons, "Film krijgt lichte prioriteit binnen de bibliotheek");
  }

  if (input.status === "av1") {
    score = 0;
    addReason(reasons, "Reeds AV1; geen omzetting nodig");
  }

  const priorityBand: PriorityBand =
    score >= 90 ? "critical" : score >= 70 ? "high" : score >= 40 ? "medium" : "low";

  return {
    priorityBand,
    priorityReasons: reasons,
    priorityScore: score,
  };
}

export function getPriorityScoreSql(): string {
  return `
    CASE WHEN status = 'av1' THEN 0 ELSE (
      CASE status
        WHEN 'unknown' THEN 55
        WHEN 'non-av1' THEN 35
        ELSE 0
      END +
      CASE codec_normalized
        WHEN 'h264' THEN 30
        WHEN 'h265' THEN 18
        WHEN 'unknown' THEN 15
        ELSE 0
      END +
      CASE
        WHEN size_bytes >= ${20 * GIB} THEN 25
        WHEN size_bytes >= ${8 * GIB} THEN 18
        WHEN size_bytes >= ${4 * GIB} THEN 10
        ELSE 0
      END +
      CASE
        WHEN LOWER(COALESCE(resolution, '')) LIKE '%2160%'
          OR LOWER(COALESCE(resolution, '')) LIKE '%4k%'
          OR LOWER(COALESCE(resolution, '')) LIKE '%3840%' THEN 15
        WHEN LOWER(COALESCE(resolution, '')) LIKE '%1080%' THEN 5
        ELSE 0
      END +
      CASE
        WHEN media_type = 'movie' THEN 5
        ELSE 0
      END
    )
    END
  `;
}
