import type { DatabaseConnection } from "./db/connection";
import { qualitySnapshotIdentitiesAsync } from "./domain/qualitySnapshotIdentity";
import type { createQualityControlRepository } from "./repositories/qualityControlRepository";
import type { QualityReportStore } from "./services/qualityReportStore";
import { pruneQualityHistory } from "./services/qualityRetentionService";

// Imports the quality report into the database at most once at a time, only when
// the report really changed, and prunes old scan history after a new import.
// It runs after the server listens, so health probes are answered meanwhile.
export function createQualityImportController(deps: {
  database: DatabaseConnection;
  qualityReportStore: QualityReportStore;
  qualityControlRepository: ReturnType<typeof createQualityControlRepository>;
  retentionCount: number;
  startupTimings: { qualityImportMs?: number | null };
  /**
   * After the stored report was brought up to date. "confirmed": the content was unchanged and only
   * the report time (and the creation time of unlinked assessments) moved; "changed": rows were
   * written (a patch, an import or a playback backfill).
   */
  onImported: (kind: "confirmed" | "changed") => void;
  isShuttingDown: () => boolean;
  /** Runs after an import actually wrote a generation (e.g. a passive WAL checkpoint). */
  afterImportWrite?: () => void;
}) {
  let lastQualitySnapshotKey: string | null = null;
  let qualityImportInFlight: Promise<boolean> | null = null;
  let qualityImportPending = false;
  let qualityHistoryPrunePending = false;
  let qualityReportImported = false;
  const { qualityReportStore, qualityControlRepository, startupTimings } = deps;

  const importQualityReportOnce = async (): Promise<boolean> => {
    const startedAt = Date.now();
    let reportChanged: boolean;
    try {
      reportChanged = await qualityReportStore.warm();
    } catch {
      startupTimings.qualityImportMs ??= Date.now() - startedAt;
      return false;
    }
    qualityImportPending ||= reportChanged;
    if (!qualityImportPending && lastQualitySnapshotKey !== null) return false;
    const snapshot = qualityReportStore.readSnapshot();
    if (!snapshot) {
      startupTimings.qualityImportMs ??= Date.now() - startedAt;
      return false;
    }
    const { scanId: key, contentKey } = await qualitySnapshotIdentitiesAsync(snapshot.items, snapshot.generatedAt, snapshot.auditVersion);
    if (key === lastQualitySnapshotKey) {
      qualityImportPending = false;
      return false;
    }
    // The reporter rewrites an unchanged report every few minutes; only its
    // file time moves. When the latest stored scan already holds exactly what
    // a new copy would hold, it is confirmed instead of written again. That is
    // not new report work, so it never signals automation.
    const confirmStartedAt = Date.now();
    const confirmation = await qualityControlRepository.confirmUnchangedSnapshot(
      snapshot.items,
      snapshot.generatedAt,
      snapshot.auditVersion,
      contentKey,
    );
    if (confirmation.confirmed) {
      const confirmMs = Date.now() - confirmStartedAt;
      // Retention counts the confirmation as the copy it replaces.
      await pruneQualityHistory(deps.database, deps.retentionCount);
      qualityHistoryPrunePending = false;
      lastQualitySnapshotKey = key;
      qualityImportPending = false;
      qualityReportImported = true;
      startupTimings.qualityImportMs ??= Date.now() - startedAt;
      console.info(`Quality report unchanged; confirmed ${snapshot.items.length} stored assessments in ${confirmMs} ms instead of importing`);
      deps.onImported("confirmed");
      return false;
    }
    // Between two scans usually only the few files Tdarr just converted
    // differ. Those rows are written into the latest scan instead of copying
    // every assessment into a new generation; this is new report work.
    const patchStartedAt = Date.now();
    const patch = await qualityControlRepository.patchLatestSnapshot(
      snapshot.items,
      snapshot.generatedAt,
      snapshot.auditVersion,
      contentKey,
    );
    if (patch.patched) {
      const patchMs = Date.now() - patchStartedAt;
      // Retention counts the patched scan as the copy it replaces.
      await pruneQualityHistory(deps.database, deps.retentionCount);
      qualityHistoryPrunePending = false;
      lastQualitySnapshotKey = key;
      qualityImportPending = false;
      qualityReportImported = true;
      startupTimings.qualityImportMs ??= Date.now() - startedAt;
      deps.afterImportWrite?.();
      console.info(`Quality report patched in place: ${patch.changedRows} of ${snapshot.items.length} assessments changed, ${patchMs} ms`);
      deps.onImported("changed");
      return true;
    }
    const writeStartedAt = Date.now();
    const importResult = await qualityControlRepository.importSnapshotStreaming(
      snapshot.items,
      snapshot.generatedAt,
      snapshot.auditVersion,
      { scanId: key, contentKey },
    );
    const writeMs = Date.now() - writeStartedAt;
    if (importResult.imported) qualityHistoryPrunePending = true;
    const signalsNewReport = qualityHistoryPrunePending;
    let retentionMs = 0;
    if (qualityHistoryPrunePending) {
      const retentionStartedAt = Date.now();
      await pruneQualityHistory(deps.database, deps.retentionCount);
      retentionMs = Date.now() - retentionStartedAt;
      qualityHistoryPrunePending = false;
    }
    lastQualitySnapshotKey = key;
    qualityImportPending = false;
    // A validated unchanged report is enough for readiness and can contain a
    // migration-only playback backfill. The boolean return remains the signal
    // for genuinely new report work, so it cannot trigger automation.
    qualityReportImported = true;
    startupTimings.qualityImportMs ??= Date.now() - startedAt;
    if (importResult.imported) {
      deps.afterImportWrite?.();
      console.info(`Quality report import took ${Date.now() - startedAt} ms for ${snapshot.items.length} assessments (write ${writeMs} ms, retention ${retentionMs} ms)`);
    } else if (importResult.playbackRefreshed) {
      console.info(`Quality playback metadata backfill took ${writeMs} ms for ${snapshot.items.length} existing assessments`);
    }
    deps.onImported("changed");
    return signalsNewReport;
  };

  return {
    async importQualityReport(): Promise<boolean> {
      if (deps.isShuttingDown()) return false;
      if (qualityImportInFlight) {
        await qualityImportInFlight;
        return false;
      }
      const activeImport = importQualityReportOnce();
      qualityImportInFlight = activeImport;
      try {
        return await activeImport;
      } finally {
        if (qualityImportInFlight === activeImport) qualityImportInFlight = null;
      }
    },
    get imported(): boolean {
      return qualityReportImported;
    },
    // Shutdown waits for a running import instead of closing the database under it.
    get inFlight(): Promise<boolean> | null {
      return qualityImportInFlight;
    },
  };
}
