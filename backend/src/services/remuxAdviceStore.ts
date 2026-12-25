import { statSync, readFileSync } from "node:fs";
import { Router } from "express";
import { z } from "zod";

/**
 * The download comparison snapshot (tools/remux-advisor), read-only. The advisor runs on the host and measures;
 * this store only validates and serves what it wrote. A missing, malformed or older-version file is "not
 * available", never an error page.
 */
export const REMUX_ADVICE_STATUSES = ["replace", "better-but-larger", "keep", "differs", "higher-resolution", "adds-hdr", "not-comparable", "unmatched", "incomplete", "queued", "failed", "unreadable"] as const;
export const SOURCE_KINDS = ["remux", "bluray", "web", "hdtv", "unknown"] as const;

const nullableNumber = z.number().finite().nullable().optional();
const itemSchema = z.object({
  torrent: z.string().max(80),
  release: z.string().max(500).nullable(),
  file: z.string().max(500).nullable(),
  status: z.enum(REMUX_ADVICE_STATUSES),
  detail: z.string().max(500).nullable().optional(),
  sourceKind: z.enum(SOURCE_KINDS).optional(),
  downloadBytes: nullableNumber,
  downloadCodec: z.string().max(40).nullable().optional(),
  downloadHdr: z.string().max(40).nullable().optional(),
  downloadBitrate: nullableNumber,
  downloadResolution: z.string().max(20).nullable().optional(),
  downloadVmaf: nullableNumber,
  libraryHdr: z.string().max(40).nullable().optional(),
  libraryBitrate: nullableNumber,
  mediaId: z.number().int().positive().optional(),
  title: z.string().max(500).optional(),
  secondaryTitle: z.string().max(100).nullable().optional(),
  libraryPath: z.string().max(2000).optional(),
  libraryBytes: nullableNumber,
  libraryCodec: z.string().max(40).nullable().optional(),
  libraryVmaf: nullableNumber,
  av1Vmaf: nullableNumber,
  av1Crf: nullableNumber,
  av1PredictedBytes: nullableNumber,
  av1CopiedBytes: nullableNumber,
  offsetSeconds: z.number().finite().min(-600).max(600).nullable().optional(),
  libraryResolution: z.string().max(20).nullable().optional(),
  measuredAt: z.string().max(40).nullable().optional(),
});
const snapshotSchema = z.object({
  schemaVersion: z.literal(2),
  label: z.string().max(100),
  generatedAt: z.string().max(40),
  targetVmaf: z.number().finite(),
  items: z.array(itemSchema).max(5000),
});

export type RemuxAdviceItem = z.infer<typeof itemSchema>;
export type RemuxAdvicePayload =
  | { available: false; reason: "missing" | "invalid" }
  | { available: true; label: string; generatedAt: string; targetVmaf: number; items: RemuxAdviceItem[] };

export function createRemuxAdviceStore(path: string) {
  let cached: { mtimeMs: number; size: number; payload: RemuxAdvicePayload } | null = null;
  return {
    read(): RemuxAdvicePayload {
      let stat;
      try { stat = statSync(path); } catch { return { available: false, reason: "missing" }; }
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.payload;
      let payload: RemuxAdvicePayload;
      try {
        const snapshot = snapshotSchema.parse(JSON.parse(readFileSync(path, "utf8")));
        payload = { available: true, label: snapshot.label, generatedAt: snapshot.generatedAt, targetVmaf: snapshot.targetVmaf, items: snapshot.items };
      } catch {
        payload = { available: false, reason: "invalid" };
      }
      cached = { mtimeMs: stat.mtimeMs, size: stat.size, payload };
      return payload;
    },
  };
}

export type RemuxAdviceStore = ReturnType<typeof createRemuxAdviceStore>;

export function createRemuxAdviceRouter(store: RemuxAdviceStore): Router {
  const router = Router();
  router.get("/", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json(store.read());
  });
  return router;
}
