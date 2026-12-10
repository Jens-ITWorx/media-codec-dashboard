import type { DashboardItem } from "../routes/dashboard";

export type LibraryFilters = {
  resolution?: "all" | "2160p" | "1080p" | "720p" | "sd" | "other" | "unknown";
  hdr?: "all" | "sdr" | "hdr10" | "hdr10_plus" | "dolby_vision" | "hlg" | "unknown";
  workflow?: "all" | "assessment-pending" | "source-review" | "ready-to-encode" | "processing" | "av1-existing" | "qc-pending" | "verified" | "preserved" | "qc-failed" | "exception" | "unknown";
  imported?: "all" | "known" | "unknown";
  importedFrom?: string;
  importedTo?: string;
  playback?: "all" | "hdr10-base" | "dolby-vision-only" | "review" | "not-assessed" | "not-dolby-vision" | "unknown";
  sourceDecision?: "all" | "replace-source" | "source-upgrade-optional" | "ready-for-av1" | "processing" | "retained" | "av1-verified" | "verification-pending" | "manual-review" | "av1-present" | "unknown";
};
const resolutionGroups = {
  "2160p": ["2160p", "2160", "4k", "uhd", "3840x2160", "4096x2160"],
  "1080p": ["1080p", "1080i", "1080", "1920x1080"],
  "720p": ["720p", "720", "1280x720"],
  sd: ["480p", "480i", "576p", "576i", "480", "576", "sd", "dvd"],
  unknown: ["", "unknown", "onbekend", "n/a", "?"],
};
export function resolutionGroup(value?: string | null): Exclude<LibraryFilters["resolution"], "all" | undefined> {
  const normalized = value?.trim().toLowerCase() ?? "";
  return Object.entries(resolutionGroups).find(([, values]) => values.includes(normalized))?.[0] as ReturnType<typeof resolutionGroup> ?? "other";
}
export function resolutionGroupSql(): string {
  return `CASE ${Object.entries(resolutionGroups).map(([group, values]) => `WHEN LOWER(TRIM(COALESCE(resolution,''))) IN (${values.map(value => `'${value}'`).join(",")}) THEN '${group}'`).join(" ")} ELSE 'other' END`;
}
export function hdrGroup(value?: string | null): Exclude<LibraryFilters["hdr"], "all" | undefined> {
  const normalized = value?.trim().toLowerCase().replace(/[ ._-]/g, "") ?? "";
  if (normalized === "sdr") return "sdr";
  if (["hdr10+", "hdr10plus"].includes(normalized)) return "hdr10_plus";
  if (normalized === "hdr10") return "hdr10";
  if (["dolbyvision", "dovi", "dv"].includes(normalized)) return "dolby_vision";
  if (normalized === "hlg") return "hlg";
  return "unknown";
}
export function matchesQualityFilters(item: { hdrType?: string | null; workflowState?: string | null; playbackStatus?: string | null; sourceDecision?: string | null }, filters: LibraryFilters): boolean {
  return (!filters.hdr || filters.hdr === "all" || hdrGroup(item.hdrType) === filters.hdr)
    && (!filters.workflow || filters.workflow === "all" || (item.workflowState ?? "unknown") === filters.workflow)
    && (!filters.playback || filters.playback === "all" || (item.playbackStatus ?? "unknown") === filters.playback)
    && (!filters.sourceDecision || filters.sourceDecision === "all" || (item.sourceDecision ?? "unknown") === filters.sourceDecision);
}

export type DashboardFilters = LibraryFilters & {
  codec: DashboardItem["codecNormalized"] | "all";
  mediaType: DashboardItem["mediaType"] | "all";
  minSizeBytes?: number | null;
  search: string;
  source: DashboardItem["source"] | "all";
  status: DashboardItem["status"] | "all";
};

function matchesSearch(item: DashboardItem, search: string): boolean {
  if (search.length === 0) {
    return true;
  }

  const haystack = [
    item.title,
    item.secondaryTitle ?? "",
    item.path ?? "",
    item.qualityProfile ?? "",
    item.codecRaw ?? "",
  ]
    .join(" ")
    .toLowerCase();

  return haystack.includes(search);
}

export function filterItems(items: DashboardItem[], filters: DashboardFilters): DashboardItem[] {
  const search = filters.search.trim().toLowerCase();

  return items.filter((item) => {
    if (filters.resolution && filters.resolution !== "all" && resolutionGroup(item.resolution) !== filters.resolution) return false;
    if (!matchesQualityFilters(item, filters)) return false;
    const importedAt = item.lastImportedAt ? Date.parse(item.lastImportedAt) : NaN;
    if (filters.imported === "known" && !Number.isFinite(importedAt)) return false;
    if (filters.imported === "unknown" && Number.isFinite(importedAt)) return false;
    if (filters.importedFrom && (!Number.isFinite(importedAt) || importedAt < Date.parse(`${filters.importedFrom}T00:00:00Z`))) return false;
    if (filters.importedTo && (!Number.isFinite(importedAt) || importedAt >= Date.parse(`${filters.importedTo}T00:00:00Z`) + 86400000)) return false;
    if (!matchesSearch(item, search)) {
      return false;
    }

    if (filters.status !== "all" && item.status !== filters.status) {
      return false;
    }

    if (filters.source !== "all" && item.source !== filters.source) {
      return false;
    }

    if (filters.mediaType !== "all" && item.mediaType !== filters.mediaType) {
      return false;
    }

    if (filters.codec !== "all" && item.codecNormalized !== filters.codec) {
      return false;
    }

    if (filters.minSizeBytes != null && (item.sizeBytes == null || item.sizeBytes < filters.minSizeBytes)) {
      return false;
    }

    return true;
  });
}
