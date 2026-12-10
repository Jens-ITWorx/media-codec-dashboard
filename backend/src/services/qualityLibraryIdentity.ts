import type { createMediaRepository } from "../repositories/mediaRepository";
import type { createOperationsRepository } from "../repositories/operationsRepository";
import type { QualityLibraryIdentity } from "./qualityReportStore";

const canonicalPath = (path: string) => path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();

/** Read-only identity enrichment. Ambiguous physical paths deliberately have no library match. */
export function createQualityLibraryIdentity(
  media: Pick<ReturnType<typeof createMediaRepository>, "listByCanonicalPaths">,
  operations: Pick<ReturnType<typeof createOperationsRepository>, "getLatestSourceUpgradeForMedia">,
) {
  return (paths: readonly string[]): Map<string, QualityLibraryIdentity> => {
    const requested = new Set(paths.map(canonicalPath));
    const groups = new Map<string, ReturnType<typeof media.listByCanonicalPaths>>();
    for (const item of media.listByCanonicalPaths(paths)) {
      const key = canonicalPath(item.path);
      if (requested.has(key)) groups.set(key, [...(groups.get(key) ?? []), item]);
    }
    const matches = new Map<string, QualityLibraryIdentity>();
    for (const [key, items] of groups) {
      if (items.length !== 1) continue;
      const item = items[0]!;
      const request = operations.getLatestSourceUpgradeForMedia(item.id);
      // The request belongs to an Arr identity and an original import. Never derive 'resolved' from a path match.
      const sameIdentity = request?.source === item.source && request.instanceId === item.instanceId && request.externalMediaId === item.externalMediaId;
      matches.set(key, {
        mediaId: item.id,
        posterUrl: item.posterUrl ?? null,
        sourceUpgrade: request && sameIdentity ? {
          status: request.status, requestedAt: request.requestedAt, detectedAt: request.detectedAt,
          baselinePath: request.baselinePath, baselineSizeBytes: request.baselineSizeBytes, baselineImportedAt: request.baselineImportedAt,
        } : null,
      });
    }
    return matches;
  };
}
