import { createHash } from "node:crypto";
import type { QualityAuditItem } from "../services/qualityReportStore";
import { normalizeVolatileProbeText } from "./volatileProbeText";

function updateQualityItemHash(hash: ReturnType<typeof createHash>, item: QualityAuditItem): void {
  hash.update(JSON.stringify([
    item.id, item.path, item.name, item.sourceFingerprint, item.sizeBytes, item.mtimeNs,
    item.codec, item.width, item.height, item.hdrType, item.sourceTier, item.sourceConfidence,
    item.redownloadPriority, item.qualityScore, item.deepAnalyzed, item.recommendation,
    normalizeVolatileProbeText(item.reasons), normalizeVolatileProbeText(item.probeError), item.decision.code, item.sourceDisposition.code,
    item.sourceDisposition.reasonCode, item.playbackCompatibility,
  ]));
}

/** Shared by the runtime guard and durable import id: metadata changes are work even at unchanged media generation. */
export function qualitySnapshotIdentity(items: QualityAuditItem[], generatedAt: string, auditVersion: string | null): string {
  const hash = createHash("sha256").update(JSON.stringify([generatedAt, auditVersion, items.length]));
  for (const item of items) updateQualityItemHash(hash, item);
  return hash.digest("hex");
}

/**
 * Version of how an audit item becomes a quality_assessments row. Raise it
 * whenever writeAssessment stores something new or differently: the content
 * identity changes with it, so an unchanged report is written once more with
 * the new rules instead of being confirmed against rows written the old way.
 *
 * 2: reasons and probe_error are stored without volatile ffmpeg pointers.
 */
export const ASSESSMENT_WRITE_VERSION = 2;

function contentHeader(items: QualityAuditItem[], auditVersion: string | null, writeVersion: number): string {
  return JSON.stringify(["content", writeVersion, auditVersion, items.length]);
}

/**
 * Identity of the report content without its generation time. The reporter
 * rewrites an unchanged report regularly and only the file time moves; two
 * reports with this same identity carry the same item fields, audit version
 * and item count.
 */
export function qualitySnapshotContentIdentity(
  items: QualityAuditItem[],
  auditVersion: string | null,
  options: { writeVersion?: number } = {},
): string {
  const hash = createHash("sha256").update(contentHeader(items, auditVersion, options.writeVersion ?? ASSESSMENT_WRITE_VERSION));
  for (const item of items) updateQualityItemHash(hash, item);
  return hash.digest("hex");
}

/** The durable scan identity and the content identity in one yielding pass. */
export async function qualitySnapshotIdentitiesAsync(
  items: QualityAuditItem[],
  generatedAt: string,
  auditVersion: string | null,
  options: { chunkSize?: number } = {},
): Promise<{ scanId: string; contentKey: string }> {
  const chunkSize = Math.max(1, options.chunkSize ?? 500);
  const scan = createHash("sha256").update(JSON.stringify([generatedAt, auditVersion, items.length]));
  const content = createHash("sha256").update(contentHeader(items, auditVersion, ASSESSMENT_WRITE_VERSION));
  for (let offset = 0; offset < items.length; offset += chunkSize) {
    for (const item of items.slice(offset, offset + chunkSize)) {
      updateQualityItemHash(scan, item);
      updateQualityItemHash(content, item);
    }
    if (offset + chunkSize < items.length) await new Promise<void>((resolve) => { setImmediate(resolve); });
  }
  return { scanId: scan.digest("hex"), contentKey: content.digest("hex") };
}

/**
 * Calculates the same durable identity while yielding between bounded chunks.
 * Production reports contain tens of thousands of records; hashing those on
 * the HTTP thread in one uninterrupted loop makes even the health route stall.
 */
export async function qualitySnapshotIdentityAsync(
  items: QualityAuditItem[],
  generatedAt: string,
  auditVersion: string | null,
  options: { chunkSize?: number; onYield?: () => void } = {},
): Promise<string> {
  const chunkSize = Math.max(1, options.chunkSize ?? 500);
  const hash = createHash("sha256").update(JSON.stringify([generatedAt, auditVersion, items.length]));
  for (let offset = 0; offset < items.length; offset += chunkSize) {
    for (const item of items.slice(offset, offset + chunkSize)) updateQualityItemHash(hash, item);
    if (offset + chunkSize < items.length) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      options.onYield?.();
    }
  }
  return hash.digest("hex");
}
