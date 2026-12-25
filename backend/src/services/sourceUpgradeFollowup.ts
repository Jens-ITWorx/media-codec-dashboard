import { createHash } from "node:crypto";
import { isNewSource, sourcePathKey as pathKey } from "../domain/sourceUpgrades";
import type { MediaRecord, createMediaRepository } from "../repositories/mediaRepository";
import type { createOperationsRepository, SourceUpgradeWithBaseline } from "../repositories/operationsRepository";
import type { QualityReportStore } from "./qualityReportStore";
import type { SourceUpgradeAssessment, SourceUpgradeRequest } from "../repositories/operationsRepository";
import type { QualityAuditItem } from "./qualityReportStore";

export type SourceUpgradeFollowup = {
  state: "following" | "new-source" | "checked" | "blocked" | "resolved" | "unknown";
  label: string;
  reason: string;
  checkedAt: string | null;
  reportItemId: string | null;
};
type Request = SourceUpgradeRequest & { baselinePath: string; baselineSizeBytes: number | null; baselineImportedAt: string | null };

/** A projection over durable requests and scanner evidence; never advances stored workflow state. */
export function projectSourceUpgradeFollowup(input: {
  request: Request; media: MediaRecord | null; audit: QualityAuditItem | null;
  assessment: SourceUpgradeAssessment | null; currentFingerprint: string | null;
  /** The current file is the platform's own transcode of the file the search was started for. */
  ownTranscode?: boolean;
}): SourceUpgradeFollowup {
  const { request, media, audit, assessment } = input;
  const result = (state: SourceUpgradeFollowup["state"], label: string, reason: string, checked = false): SourceUpgradeFollowup => ({ state, label, reason, checkedAt: checked ? assessment?.completedAt ?? null : null, reportItemId: checked ? audit?.id ?? null : null });
  if (request.status === "failed") return result("blocked", "Zoekopdracht mislukt", "De opgeslagen zoekopdracht vraagt opvolging; er is geen geslaagde vervanging vastgesteld.");
  if (request.status === "cancelled") return result("blocked", "Geen nieuwe bron gevonden", request.detail ?? "De zoekopdracht is beëindigd zonder nieuwe bron; opnieuw zoeken kan.");
  if (!media || request.source !== media.source || request.instanceId !== media.instanceId || request.externalMediaId !== media.externalMediaId) return result("unknown", "Bronidentiteit onbekend", "De oorspronkelijke aanvraag kan niet eenduidig aan de huidige bibliotheekidentiteit worden gekoppeld.");
  if (!isNewSource(request, media, input.ownTranscode ?? false)) return request.status === "detected"
    ? result("unknown", "Bronwijziging niet meer bevestigd", "De bibliotheek toont geen andere bron dan die van de aanvraag. Een eerdere importmelding is geen bewijs voor de huidige versie.")
    : result("following", "In opvolging", "De zoekopdracht bestaat; er is nog geen nieuwe bronidentiteit aangetoond.");
  const generationMatches = audit && assessment && assessment.completedAt
    && assessment.reportItemId === audit.id && pathKey(assessment.path) === pathKey(media.path)
    && media.sizeBytes != null && media.sizeBytes > 0 && assessment.sizeBytes === media.sizeBytes && audit.sizeBytes === media.sizeBytes
    && media.lastImportedAt != null && assessment.importedAt === media.lastImportedAt
    && /^[a-f0-9]{64}$/.test(audit.sourceFingerprint ?? "") && assessment.fingerprint === audit.sourceFingerprint
    && audit.sourceFingerprint === createHash("sha256").update(`${audit.sizeBytes}:${audit.mtimeNs}`).digest("hex")
    && /^\d+$/.test(audit.mtimeNs ?? "") && assessment.mtimeNs === audit.mtimeNs;
  if (!generationMatches) return result("new-source", "Nieuwe bron ontvangen", "Een nieuwe bronidentiteit is aanwezig. Een afgeronde audit met dezelfde fingerprint, grootte en importidentiteit ontbreekt nog.");
  if (audit.probeError || audit.playbackCompatibility?.status === "dolby-vision-only") return result("blocked", "Hercontrole vraagt actie", audit.probeError ? "De nieuwe bron kon niet foutloos geanalyseerd worden." : "De opnieuw beoordeelde versie blijft Dolby Vision zonder HDR10-fallback.", true);
  const hdrSupported = audit.playbackCompatibility?.status === "hdr10-base"
    || (audit.playbackCompatibility?.status === "not-dolby-vision" && audit.bitDepth >= 10 && ["HDR10", "HDR10+"].includes(audit.hdrType));
  if (!hdrSupported) return result("checked", "Hercontrole beschikbaar", "De huidige geregistreerde import is opnieuw beoordeeld; HDR10/HDR10+-geschiktheid is nog niet bewezen.", true);
  if (input.currentFingerprint !== audit.sourceFingerprint) return result("checked", "Hercontrole beschikbaar", "HDR10-fallback is gemeten, maar de fingerprint van het huidige fysieke bestand is nog niet bevestigd.", true);
  if (audit.sourceDisposition.code !== "accepted") return result("checked", "HDR geschikt; bronadvies opvolgen", "HDR10/HDR10+ is bevestigd voor de huidige bestandsversie. Het afzonderlijke bronadvies vereist nog aandacht.", true);
  return result("resolved", "Opgelost voor HDR10-apparaten", "Nieuwe bronidentiteit, actuele fysieke fingerprint en de afgeronde HDR10/HDR10+-hercontrole komen overeen. Dit bewijst geen ondersteuning voor andere audio-, ondertitel- of containerbeperkingen.", true);
}

export type SourceUpgradeFollowupPage = {
  items: Array<SourceUpgradeWithBaseline & { followup: SourceUpgradeFollowup }>;
  page: { offset: number; limit: number; total: number; hasMore: boolean };
};

export function createSourceUpgradeFollowupService(deps: {
  operationsRepository: Pick<ReturnType<typeof createOperationsRepository>, "listSourceUpgradeFollowupPage" | "getSourceUpgradeAssessment" | "isOwnTranscode">;
  mediaRepository: Pick<ReturnType<typeof createMediaRepository>, "getById" | "listByCanonicalPaths">;
  reportStore: Pick<QualityReportStore, "readSnapshot">;
  mapAuditPath?: (path: string) => string;
  readCurrentFingerprint: (canonicalPath: string) => Promise<string | null>;
}) {
  return {
    async list(query: { limit: number; offset: number }): Promise<SourceUpgradeFollowupPage> {
      const limit = Math.max(1, Math.min(25, Math.trunc(query.limit)));
      const offset = Math.max(0, Math.trunc(query.offset));
      const { requests, total } = deps.operationsRepository.listSourceUpgradeFollowupPage(limit, offset);
      const mediaById = new Map(requests.map((request) => [request.mediaId, deps.mediaRepository.getById(request.mediaId)]));
      const paths = [...mediaById.values()].flatMap((media) => media ? [media.path] : []);
      const requestedPaths = new Set(paths.map(pathKey));
      const pathMatches = new Map<string, MediaRecord[]>();
      for (const media of deps.mediaRepository.listByCanonicalPaths(paths)) {
        const key = pathKey(media.path);
        pathMatches.set(key, [...(pathMatches.get(key) ?? []), media]);
      }
      const audits = new Map<string, QualityAuditItem[]>();
      for (const item of deps.reportStore.readSnapshot()?.items ?? []) {
        const key = pathKey(deps.mapAuditPath?.(item.path) ?? item.path);
        if (requestedPaths.has(key)) audits.set(key, [...(audits.get(key) ?? []), item]);
      }
      const items: SourceUpgradeFollowupPage["items"] = [];
      // Sequential async stats keep filesystem work bounded and the HTTP event loop available.
      for (const request of requests) {
        const media = mediaById.get(request.mediaId) ?? null;
        const matches = media ? pathMatches.get(pathKey(media.path)) ?? [] : [];
        const uniqueMedia = matches.length === 1 && matches[0]?.id === media?.id ? media : null;
        const candidates = uniqueMedia ? audits.get(pathKey(uniqueMedia.path)) ?? [] : [];
        const audit = candidates.length === 1 ? candidates[0]! : null;
        const assessment = uniqueMedia ? deps.operationsRepository.getSourceUpgradeAssessment(uniqueMedia.id) : null;
        const project = (current: MediaRecord | null, currentFingerprint: string | null) => projectSourceUpgradeFollowup({
          request, media: current, audit, assessment, currentFingerprint,
          ownTranscode: current !== null && deps.operationsRepository.isOwnTranscode(request, current),
        });
        const initial = project(uniqueMedia, null);
        let followup = initial;
        if (initial.state === "checked" && uniqueMedia) {
          let currentFingerprint: string | null = null;
          try { currentFingerprint = await deps.readCurrentFingerprint(uniqueMedia.path); } catch { /* Missing physical evidence remains unconfirmed. */ }
          const latestMedia = deps.mediaRepository.getById(uniqueMedia.id);
          // A sync may add another physical-path identity while the filesystem
          // read is pending. Revalidate uniqueness along with the generation.
          const latestMatches = latestMedia ? deps.mediaRepository.listByCanonicalPaths([latestMedia.path]) : [];
          const latestUniqueMedia = latestMatches.length === 1 && latestMatches[0]?.id === latestMedia?.id ? latestMedia : null;
          followup = project(latestUniqueMedia, currentFingerprint);
        }
        items.push({ ...request, followup });
      }
      return { items, page: { offset, limit, total, hasMore: offset + items.length < total } };
    },
  };
}
