import type { DatabaseConnection } from "../db/connection";
import type { LibraryIntegrityInput, LibraryIntegrityResult } from "../services/libraryIntegrityReader";

export type LibraryIntegrityScan = {
  id: number;
  status: "running" | "paused" | "completed";
  total: number;
  checked: number;
  issues: number;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
  importedSince: string | null;
};

export type LibraryIntegrityScope = "all" | "recent";

type ScanFile = LibraryIntegrityInput & { id: number; title: string };
type Issue = {
  id: number;
  path: string;
  title: string;
  expectedBytes: number | null;
  actualBytes: number | null;
  status: Exclude<LibraryIntegrityResult["status"], "clean">;
  reason: Exclude<LibraryIntegrityResult["reason"], "ok">;
  bytesRead: number;
  firstZeroOffset: number | null;
  longestZeroRun: number;
};

export function createLibraryIntegrityRepository(db: DatabaseConnection) {
  const latest = db.prepare(`SELECT id, status, total, checked, issues, started_at AS startedAt,
    updated_at AS updatedAt, completed_at AS completedAt, imported_since AS importedSince
    FROM library_integrity_scans ORDER BY id DESC LIMIT 1`);
  const current = () => latest.get() as LibraryIntegrityScan | undefined;
  const pending = db.prepare(`SELECT id, title, source AS library, path AS sourcePath, expected_bytes AS expectedBytes
    FROM library_integrity_files WHERE scan_id = ? AND status IS NULL ORDER BY id LIMIT 1`);
  const issues = db.prepare(`SELECT id, path, title, expected_bytes AS expectedBytes, actual_bytes AS actualBytes,
    status, reason, bytes_read AS bytesRead, first_zero_offset AS firstZeroOffset, longest_zero_run AS longestZeroRun
    FROM library_integrity_files WHERE scan_id = ? AND status <> 'clean' ORDER BY id LIMIT ? OFFSET ?`);
  const pauseRunning = db.prepare("UPDATE library_integrity_scans SET status = 'paused', updated_at = ? WHERE status = 'running'");
  const activate = db.transaction((scope: LibraryIntegrityScope) => {
    const scan = current();
    const start = Date.now();
    const now = new Date(start).toISOString();
    if (scan?.status === "running") return;
    if (scan?.status === "paused") {
      db.prepare("UPDATE library_integrity_scans SET status = 'running', updated_at = ? WHERE id = ?").run(now, scan.id);
      return;
    }
    const importedSince = scope === "recent" ? new Date(start - 7 * 24 * 60 * 60 * 1000).toISOString() : null;
    const { lastInsertRowid } = db.prepare(`INSERT INTO library_integrity_scans(status, started_at, updated_at, imported_since)
      VALUES ('running', ?, ?, ?)`).run(now, now, importedSince);
    // Arr can link several episodes or instances to the same physical path.
    // Keep the most recent inventory observation and preserve case on the POSIX mount.
    const { changes } = db.prepare(`INSERT INTO library_integrity_files(scan_id, source, path, title, expected_bytes)
      SELECT @scanId, source, path, title, size_bytes FROM (
        SELECT source, path, CASE WHEN secondary_title IS NULL OR secondary_title = '' THEN title
          ELSE title || ' · ' || secondary_title END AS title, size_bytes,
          row_number() OVER (PARTITION BY path ORDER BY updated_at DESC, size_bytes IS NULL, id) AS occurrence,
          max(julianday(last_imported_at) BETWEEN julianday(@importedSince) AND julianday(@now))
            OVER (PARTITION BY path) AS recent
        FROM media_items WHERE path <> ''
      ) WHERE occurrence = 1 AND (@importedSince IS NULL OR recent = 1) ORDER BY path`)
      .run({ scanId: lastInsertRowid, importedSince, now });
    db.prepare(`UPDATE library_integrity_scans SET total = ?, status = ?, completed_at = ? WHERE id = ?`)
      .run(changes, changes ? "running" : "completed", changes ? null : now, lastInsertRowid);
  });
  const finishFile = db.prepare(`UPDATE library_integrity_files SET status = ?, reason = ?, bytes_read = ?,
    actual_bytes = ?, first_zero_offset = ?, longest_zero_run = ? WHERE scan_id = ? AND id = ? AND status IS NULL`);
  const increment = db.prepare(`UPDATE library_integrity_scans SET checked = checked + 1, issues = issues + ?,
    updated_at = ?, completed_at = CASE WHEN checked + 1 = total THEN ? END,
    status = CASE WHEN checked + 1 = total THEN 'completed' ELSE 'running' END WHERE id = ? AND status = 'running'`);
  const record = db.transaction((scanId: number, fileId: number, result: LibraryIntegrityResult) => {
    const scan = current();
    if (scan?.id !== scanId || scan.status !== "running") return;
    const now = new Date().toISOString();
    if (finishFile.run(result.status, result.reason, result.bytesRead, result.observedBytes, result.firstZeroOffset,
      result.longestZeroRun, scanId, fileId).changes) {
      increment.run(Number(result.status !== "clean"), now, now, scanId);
    }
  });
  return {
    current, activate, record,
    pause: () => pauseRunning.run(new Date().toISOString()),
    next: (scanId: number) => pending.get(scanId) as ScanFile | undefined,
    issues: (scanId: number, limit: number, offset: number) => issues.all(scanId, limit, offset) as Issue[],
  };
}
