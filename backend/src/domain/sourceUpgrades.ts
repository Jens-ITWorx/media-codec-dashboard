/** The file a source search was started for. */
export type SourceBaseline = { baselinePath: string; baselineSizeBytes: number | null; baselineImportedAt: string | null };
/** The file the library holds now. */
export type LibrarySource = { path: string; sizeBytes: number | null; lastImportedAt: string | null };

/** After this a search without a new source is over, and its title may be searched again; the source autopilot's setting overrides it. */
export const DEFAULT_SEARCH_COOLDOWN_DAYS = 14;

export const sourcePathKey = (path: string): string => path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();

function importedLater(now: string, before: string): boolean {
  const [current, baseline] = [Date.parse(now), Date.parse(before)];
  return Number.isNaN(current) || Number.isNaN(baseline) ? now > before : current > baseline;
}

/**
 * Whether the library holds another source than the one a search was started for: a file of another size, or a later
 * import. A file with the same size and the same import is the same source under whatever name; only while one of the two
 * is unknown does the path decide. The platform's own transcode changes all three and is still the same source.
 */
export function isNewSource(baseline: SourceBaseline, current: LibrarySource, ownTranscode: boolean): boolean {
  if (ownTranscode) return false;
  const sizesKnown = baseline.baselineSizeBytes !== null && current.sizeBytes !== null;
  const importsKnown = baseline.baselineImportedAt !== null && current.lastImportedAt !== null;
  if (sizesKnown && current.sizeBytes !== baseline.baselineSizeBytes) return true;
  if (importsKnown && importedLater(current.lastImportedAt!, baseline.baselineImportedAt!)) return true;
  return !(sizesKnown && importsKnown) && sourcePathKey(current.path) !== sourcePathKey(baseline.baselinePath);
}

/**
 * Requests per status, given newest first. A failed call that a later search of the same title followed is solved: it
 * stays in the history and no longer asks for attention.
 */
export function countSourceUpgrades(requests: Array<{ mediaId: number; status: string }>): Record<string, number> {
  const counts: Record<string, number> = {};
  const seen = new Set<number>();
  for (const { mediaId, status } of requests) {
    if (status !== "failed" || !seen.has(mediaId)) counts[status] = (counts[status] ?? 0) + 1;
    seen.add(mediaId);
  }
  return counts;
}
