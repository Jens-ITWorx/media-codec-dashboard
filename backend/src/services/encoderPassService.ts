import { randomUUID } from "node:crypto";
import type { DatabaseConnection } from "../db/connection";
import { normalizeMediaPath } from "../domain/pathMappings";
import { parsePreservationEvidence } from "../domain/preservation";
import type { createOperationsRepository } from "../repositories/operationsRepository";
import type { QualityControlRepository } from "../repositories/qualityControlRepository";

// Second passes for sources kept because no GPU setting reached the quality
// target below the source size. gpu-measure repeats the GPU search without the
// size cap (only for runs whose search stopped before the target), svt-av1
// searches and encodes with SVT-AV1 on the CPU when the GPU came within
// max_gpu_percent. SDR only, one pass in flight, SVT-AV1 only in the night window.
export type EncoderPassKind = "gpu-measure" | "svt-av1";
export type EncoderPassSettings = { enabled: boolean; maxGpuPercent: number; nightStartHour: number; nightEndHour: number };
export type EncoderPass = {
  external_run_id: string; kind: EncoderPassKind; media_id: number | null; source_path: string;
  source_size_bytes: number; source_imported_at: string | null; basis_run_id: string; gpu_percent: number | null;
  status: string; result_run_id: string | null; outcome: string | null; created_at: string; updated_at: string; revision: number;
  requeued_at: string | null;
};
export type EncoderPassPlan = { attempt: 1; parentRunId: null; cq: null; mode: EncoderPassKind };
type EncoderPassCandidate = { external_run_id: string; media_id: number; source_path: string; encoderPass: EncoderPassKind; priority: boolean; handoffKey: string };

const ACTIVE = ["dispatching", "submitted", "indeterminate"];
const PLAN_INTERVAL_MS = 15 * 60_000;
const NO_RESULT_MS = 48 * 60 * 60_000;
const ABANDONED_MS = 7 * 24 * 60 * 60_000;
// The dashboard's own queue run ("tdarr:<batch>:<media>") closes without output size or
// metric; the Flow's quality, preservation or failure run carries the actual result.
const QUEUE_RUN_GRACE_MS = 30 * 60_000;
// Measured on the library: SVT-AV1 preset 6 needs about 65% of the size NVENC
// needs for the same VMAF. Only used to order the SVT-AV1 work by expected savings.
const SVT_SIZE_FACTOR = 0.65;
const VMAF_SAMPLE_MARGIN = 1;
// Revision 2 of the SVT-AV1 pass searches from CRF 1 (Flow 2026.32); revision 1 stopped at CRF 10.
const SVT_REVISION = 2;

type MediaGeneration = { id: number; size_bytes: number; last_imported_at: string | null; status: string; resolution: string | null };
type KeptRun = { external_run_id: string; media_id: number | null; source_path: string; source_size_bytes: number | null;
  source_imported_at: string | null; preservation_evidence_json: string | null; resolution: string | null };

// SVT-AV1 on four threads needs several hours per hour of 4K video: far beyond the
// night window, while it holds the only Tdarr slot. 4K keeps the GPU result.
export const isUhd = (resolution: string | null | undefined) => /2160|4k|3840/i.test(String(resolution ?? ""));

/**
 * The size (percent of the source) the GPU needed for the quality target: the
 * smallest predicted size that reached it in the search, or the actual output
 * size of a full encode that met the target but ended larger than the source.
 */
export function gpuPercentAtTarget(evidenceJson: string | null): { percent: number | null; encoder: string | null; metric: string | null } {
  const evidence = parsePreservationEvidence(evidenceJson) as (ReturnType<typeof parsePreservationEvidence> & {
    encoder?: string; decision?: string; outputSourcePercent?: number | null; observations?: Array<{ score: number; predictedSourcePercent: number }>;
  }) | null;
  if (evidence?.decision === "actual-output-size-limit") {
    const actual = Number(evidence.outputSourcePercent);
    return { percent: Number.isFinite(actual) ? actual : null, encoder: evidence.encoder ?? null, metric: "vmaf-or-unknown" };
  }
  const metric = evidence?.metric ?? null;
  const target = (evidence?.threshold ?? 95) + VMAF_SAMPLE_MARGIN;
  const reached = (evidence?.observations ?? []).filter(item => Number.isFinite(item.score) && item.score >= target && Number.isFinite(item.predictedSourcePercent));
  return { percent: reached.length ? Math.min(...reached.map(item => item.predictedSourcePercent)) : null, encoder: evidence?.encoder ?? null, metric };
}

export function inNightWindow(settings: Pick<EncoderPassSettings, "nightStartHour" | "nightEndHour">, at: Date, timeZone = "Europe/Brussels"): boolean {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone }).format(at));
  const { nightStartHour: start, nightEndHour: end } = settings;
  return start === end ? false : start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

export function createEncoderPassService(db: DatabaseConnection, quality: Pick<QualityControlRepository, "getOperatorReassessmentEligibility" | "getOperatorRecoveryEligibility">, options: {
  getUnresolvedTargets: ReturnType<typeof createOperationsRepository>["getUnresolvedConversionTargets"];
  now?: () => Date;
}) {
  const now = options.now ?? (() => new Date());
  db.prepare("UPDATE encoder_passes SET status='indeterminate', updated_at=? WHERE status='dispatching'").run(now().toISOString());
  let plannedAt = 0;
  // Passes are only offered while every required Flow carries the pass branch.
  let flowSupportsPasses = false;

  const settings = (): EncoderPassSettings => {
    const row = db.prepare("SELECT enabled, max_gpu_percent, night_start_hour, night_end_hour FROM encoder_pass_settings WHERE id=1").get() as
      { enabled: number; max_gpu_percent: number; night_start_hour: number; night_end_hour: number };
    return { enabled: row.enabled === 1, maxGpuPercent: row.max_gpu_percent, nightStartHour: row.night_start_hour, nightEndHour: row.night_end_hour };
  };
  const current = (path: string) => db.prepare("SELECT id, size_bytes, last_imported_at, status, resolution FROM media_items WHERE path=? COLLATE NOCASE ORDER BY updated_at DESC, id DESC LIMIT 1").get(path) as MediaGeneration | undefined;
  const sameGeneration = (pass: Pick<EncoderPass, "media_id" | "source_size_bytes" | "source_imported_at">, media: MediaGeneration | undefined) =>
    Boolean(media && media.id === pass.media_id && media.size_bytes === pass.source_size_bytes && media.last_imported_at === pass.source_imported_at);
  const exists = (path: string, kind: EncoderPassKind, size: number, importedAt: string | null) => Boolean(db.prepare(
    "SELECT 1 FROM encoder_passes WHERE source_path=? COLLATE NOCASE AND kind=? AND source_size_bytes=? AND COALESCE(source_imported_at,'')=COALESCE(?, '')",
  ).get(path, kind, size, importedAt));

  // Kept runs that are still the latest result of the current, unconverted source generation.
  const keptRuns = db.prepare(`
    SELECT t.external_run_id, t.media_id, t.source_path, t.source_size_bytes, t.source_imported_at, t.preservation_evidence_json, m.resolution
    FROM transcode_runs t
    JOIN media_items m ON m.id = t.media_id AND m.status = 'non-av1'
      AND m.size_bytes = t.source_size_bytes AND COALESCE(m.last_imported_at, '') = COALESCE(t.source_imported_at, '')
    WHERE t.state = 'failed' AND t.preservation_reason = 'quality-size-tradeoff'
      AND NOT EXISTS (SELECT 1 FROM transcode_runs n WHERE n.source_path = t.source_path COLLATE NOCASE
        AND (n.created_at > t.created_at OR (n.created_at = t.created_at AND n.external_run_id > t.external_run_id)))
  `);

  // The latest completed quality scan decides SDR for runs without a recorded metric.
  const isSdr = (mediaId: number) => {
    const row = db.prepare(`SELECT qa.hdr_type FROM media_items m JOIN quality_assessments qa ON qa.path = m.path COLLATE NOCASE
      JOIN quality_scan_runs s ON s.id = qa.scan_run_id AND s.completed_at IS NOT NULL
      WHERE m.id = ? ORDER BY s.generated_at DESC, s.imported_at DESC LIMIT 1`).get(mediaId) as { hdr_type: string | null } | undefined;
    return row?.hdr_type === "SDR";
  };

  function plan(): { created: number } {
    const config = settings();
    const at = now().toISOString();
    let created = 0;
    const insert = db.prepare(`INSERT OR IGNORE INTO encoder_passes (external_run_id, kind, media_id, source_path, source_size_bytes, source_imported_at,
      basis_run_id, gpu_percent, status, created_at, updated_at, revision) VALUES (?,?,?,?,?,?,?,?,'pending',?,?,?)`);
    db.transaction(() => {
      for (const run of keptRuns.all() as KeptRun[]) {
        if (run.media_id == null || run.source_size_bytes == null) continue;
        const { percent, encoder, metric } = gpuPercentAtTarget(run.preservation_evidence_json);
        // SDR only: an actual-size decision carries no metric, so it needs an SDR assessment.
        const sdr = metric === "vmaf" || (metric === "vmaf-or-unknown" && isSdr(run.media_id));
        if (!sdr || encoder === "libsvtav1") continue;
        let kind: EncoderPassKind | null = null;
        if (percent !== null && percent > 100 && percent <= config.maxGpuPercent) {
          if (!isUhd(run.resolution) && !exists(run.source_path, "svt-av1", run.source_size_bytes, run.source_imported_at)) kind = "svt-av1";
        } else if (percent === null && metric === "vmaf" && !exists(run.source_path, "gpu-measure", run.source_size_bytes, run.source_imported_at)) kind = "gpu-measure";
        if (!kind) continue;
        created += insert.run(`pass:${randomUUID()}`, kind, run.media_id, run.source_path, run.source_size_bytes, run.source_imported_at,
          run.external_run_id, percent, at, at, kind === "svt-av1" ? SVT_REVISION : 1).changes;
      }
      // A source kept by a revision-1 SVT-AV1 pass gets one pass of the current revision,
      // based on that kept result, while it is still the latest result of the same generation.
      for (const previous of db.prepare(`SELECT p.* FROM encoder_passes p WHERE p.kind='svt-av1' AND p.revision < ? AND p.status='finished' AND p.outcome='retained'
          AND NOT EXISTS (SELECT 1 FROM encoder_passes n WHERE n.source_path = p.source_path COLLATE NOCASE AND n.kind='svt-av1' AND n.revision >= ?)`).all(SVT_REVISION, SVT_REVISION) as EncoderPass[]) {
        const media = current(previous.source_path);
        const latest = db.prepare("SELECT external_run_id FROM transcode_runs WHERE source_path=? COLLATE NOCASE ORDER BY created_at DESC, external_run_id DESC LIMIT 1").get(previous.source_path) as { external_run_id: string } | undefined;
        if (!previous.result_run_id || latest?.external_run_id !== previous.result_run_id || !sameGeneration(previous, media) || media?.status !== "non-av1" || isUhd(media.resolution)) continue;
        created += insert.run(`pass:${randomUUID()}`, "svt-av1", previous.media_id, previous.source_path, previous.source_size_bytes, previous.source_imported_at,
          previous.result_run_id, previous.gpu_percent, at, at, SVT_REVISION).changes;
      }
    })();
    plannedAt = now().getTime();
    return { created };
  }

  // A pass ends with the first terminal result for its source after delivery. Without
  // a result it ends after 48 hours once no job for the source is queued or running
  // any more, and after seven days regardless. A changed source or a newer result
  // retires a pending pass.
  type ResultRun = { external_run_id: string; state: string; preservation_reason: string | null; updated_at: string };
  // The Flow's own result run first; the queue run only once it has been terminal for a while.
  const resultRun = db.prepare(`SELECT external_run_id, state, preservation_reason, updated_at FROM transcode_runs
    WHERE source_path=? COLLATE NOCASE AND state IN ('completed','failed') AND updated_at > ? AND created_at >= ?
    ORDER BY CASE WHEN external_run_id LIKE 'tdarr:%' THEN 1 ELSE 0 END, updated_at DESC, external_run_id DESC LIMIT 1`);
  const outcomeOf = (run: ResultRun) => run.state === "completed" ? "converted" : run.preservation_reason ? "retained" : "failed";

  function reconcile(): void {
    const at = now();
    const finish = db.prepare("UPDATE encoder_passes SET status='finished', result_run_id=?, outcome=?, updated_at=? WHERE external_run_id=?");
    for (const pass of db.prepare(`SELECT * FROM encoder_passes WHERE status IN ('submitted','indeterminate')`).all() as EncoderPass[]) {
      const found = resultRun.get(pass.source_path, pass.updated_at, pass.created_at) as ResultRun | undefined;
      const result = found && (!found.external_run_id.startsWith("tdarr:") || at.getTime() - Date.parse(found.updated_at) > QUEUE_RUN_GRACE_MS) ? found : undefined;
      if (result) {
        finish.run(result.external_run_id, outcomeOf(result), at.toISOString(), pass.external_run_id);
      } else {
        const waited = at.getTime() - Date.parse(pass.updated_at);
        const running = db.prepare("SELECT 1 FROM transcode_runs WHERE source_path=? COLLATE NOCASE AND state IN ('queued','processing') AND created_at >= ? LIMIT 1")
          .get(pass.source_path, pass.created_at);
        if ((waited > NO_RESULT_MS && !running) || waited > ABANDONED_MS) finish.run(null, "no-result", at.toISOString(), pass.external_run_id);
      }
    }
    // Passes finished on the queue run before this rule are linked to the Flow's result run.
    for (const pass of db.prepare("SELECT * FROM encoder_passes WHERE status='finished' AND result_run_id LIKE 'tdarr:%'").all() as EncoderPass[]) {
      const flowRun = db.prepare(`SELECT external_run_id, state, preservation_reason, updated_at FROM transcode_runs
        WHERE source_path=? COLLATE NOCASE AND state IN ('completed','failed') AND created_at >= ? AND external_run_id NOT LIKE 'tdarr:%'
        ORDER BY updated_at DESC, external_run_id DESC LIMIT 1`).get(pass.source_path, pass.created_at) as ResultRun | undefined;
      if (flowRun) db.prepare("UPDATE encoder_passes SET result_run_id=?, outcome=? WHERE external_run_id=?").run(flowRun.external_run_id, outcomeOf(flowRun), pass.external_run_id);
    }
    const retire = db.prepare("UPDATE encoder_passes SET status='superseded', outcome=?, updated_at=? WHERE external_run_id=? AND status='pending'");
    for (const pass of db.prepare("SELECT * FROM encoder_passes WHERE status='pending'").all() as EncoderPass[]) {
      const media = current(pass.source_path);
      const latest = db.prepare("SELECT external_run_id FROM transcode_runs WHERE source_path=? COLLATE NOCASE ORDER BY created_at DESC, external_run_id DESC LIMIT 1").get(pass.source_path) as { external_run_id: string } | undefined;
      if (!sameGeneration(pass, media) || media?.status !== "non-av1" || latest?.external_run_id !== pass.basis_run_id) retire.run(null, at.toISOString(), pass.external_run_id);
      else if (pass.kind === "svt-av1" && isUhd(media.resolution)) retire.run("uhd-excluded", at.toISOString(), pass.external_run_id);
    }
  }

  // Passes and normal conversions take turns on the single Tdarr slot: a pass is
  // ranked first only when the last handoff was not a pass. Otherwise it competes
  // on expected yield like any other candidate.
  function passHadLastTurn(): boolean {
    const last = db.prepare("SELECT source_path FROM tdarr_queue_items ORDER BY submitted_at DESC, id DESC LIMIT 1").get() as { source_path: string } | undefined;
    return Boolean(last && db.prepare("SELECT 1 FROM encoder_passes WHERE source_path=? COLLATE NOCASE AND status IN ('submitted','indeterminate','finished') LIMIT 1").get(last.source_path));
  }

  function candidates(view: { readOnly?: boolean } = {}): EncoderPassCandidate[] {
    const config = settings();
    if (!config.enabled || !flowSupportsPasses) return [];
    if (!view.readOnly) {
      reconcile();
      if (now().getTime() - plannedAt > PLAN_INTERVAL_MS) plan();
    }
    if (db.prepare(`SELECT 1 FROM encoder_passes WHERE status IN (${ACTIVE.map(() => "?").join(",")}) LIMIT 1`).get(...ACTIVE)) return [];
    const night = inNightWindow(config, now());
    const pending = db.prepare(`SELECT * FROM encoder_passes WHERE status='pending' AND (kind <> 'svt-av1' OR ?)
      ORDER BY CASE kind WHEN 'svt-av1' THEN 0 ELSE 1 END,
        CASE WHEN kind='svt-av1' THEN source_size_bytes * (1 - ? * gpu_percent / 100.0) ELSE source_size_bytes END DESC, created_at
      LIMIT 200`).all(Number(night), SVT_SIZE_FACTOR) as EncoderPass[];
    const unresolved = options.getUnresolvedTargets();
    let firstBlocked: EncoderPassCandidate | undefined;
    for (const pass of pending) {
      const media = current(pass.source_path);
      if (pass.media_id == null || !sameGeneration(pass, media) || (pass.kind === "svt-av1" && isUhd(media?.resolution))) continue;
      const blocked = unresolved.mediaIds.has(pass.media_id)
        || unresolved.sourcePaths.has(normalizeMediaPath(pass.source_path).toLowerCase());
      if (blocked && firstBlocked) continue;
      // A requeued pass starts from the failed run its interrupted job left behind.
      const eligible = pass.requeued_at
        ? quality.getOperatorRecoveryEligibility(pass.media_id, pass.basis_run_id)
        : quality.getOperatorReassessmentEligibility(pass.media_id, pass.basis_run_id);
      if (!eligible) continue;
      // A requeued pass is a new handoff of the same pass; its own key keeps the
      // automation from matching the interrupted batch of the first attempt.
      const handoffKey = pass.requeued_at ? `${pass.external_run_id}@${pass.requeued_at}` : pass.external_run_id;
      const candidate = { external_run_id: pass.external_run_id, media_id: pass.media_id, source_path: pass.source_path, encoderPass: pass.kind, priority: !passHadLastTurn(), handoffKey };
      if (!blocked) return [candidate];
      firstBlocked = candidate;
    }
    // Keep the existing blocked-source diagnostic when no other pass qualifies.
    // The scheduler checks unresolved targets again before dispatch.
    return firstBlocked ? [firstBlocked] : [];
  }

  const transition = (id: string, from: string, to: string) =>
    db.prepare("UPDATE encoder_passes SET status=?, updated_at=? WHERE external_run_id=? AND status=?").run(to, now().toISOString(), id, from).changes === 1;

  return {
    settings,
    saveSettings(next: EncoderPassSettings): EncoderPassSettings {
      db.prepare("UPDATE encoder_pass_settings SET enabled=?, max_gpu_percent=?, night_start_hour=?, night_end_hour=? WHERE id=1")
        .run(next.enabled ? 1 : 0, next.maxGpuPercent, next.nightStartHour, next.nightEndHour);
      plannedAt = 0;
      return settings();
    },
    plan,
    reconcile,
    candidates,
    setFlowSupport(supported: boolean) { flowSupportsPasses = supported; },
    /** Sources with a pass in flight; no other job for them may be admitted meanwhile. */
    activePaths: () => new Set((db.prepare(`SELECT source_path FROM encoder_passes WHERE status IN (${ACTIVE.map(() => "?").join(",")})`).all(...ACTIVE) as Array<{ source_path: string }>)
      .map(row => row.source_path.toLowerCase())),
    isPass: (runId: string) => runId.startsWith("pass:"),
    dispatch: (runId: string) => transition(runId, "pending", "dispatching"),
    releaseDispatch: (runId: string) => transition(runId, "dispatching", "pending"),
    delivery: (runId: string, status: "submitted" | "indeterminate") => { transition(runId, "dispatching", status); },
    /** The plan the Flow receives while a pass for this exact source generation is in flight. */
    planFor(path: string, size: number): EncoderPassPlan | null {
      const pass = db.prepare(`SELECT * FROM encoder_passes WHERE source_path=? COLLATE NOCASE AND status IN (${ACTIVE.map(() => "?").join(",")})
        ORDER BY updated_at DESC LIMIT 1`).get(path, ...ACTIVE) as EncoderPass | undefined;
      if (!pass || !settings().enabled || pass.source_size_bytes !== size || !sameGeneration(pass, current(path))) return null;
      return { attempt: 1, parentRunId: null, cq: null, mode: pass.kind };
    },
    /**
     * Offers failed passes once more whose Tdarr job ended without any result run
     * of the Flow (no quality, preservation or failure report), for the same and
     * still unconverted source generation. Each pass can be requeued only once.
     */
    requeueInterrupted(ids: string[]): Array<{ id: string; requeued: boolean; reason: string }> {
      return db.transaction(() => ids.map((id) => {
        const pass = db.prepare("SELECT * FROM encoder_passes WHERE external_run_id=?").get(id) as EncoderPass | undefined;
        if (!pass) return { id, requeued: false, reason: "Onbekende pass" };
        if (pass.status !== "finished" || pass.outcome !== "failed") return { id, requeued: false, reason: "Alleen een mislukte, afgesloten pass kan opnieuw" };
        if (pass.requeued_at) return { id, requeued: false, reason: "Deze pass is al eens opnieuw aangeboden" };
        const flowResult = db.prepare(`SELECT 1 FROM transcode_runs WHERE source_path=? COLLATE NOCASE AND created_at >= ?
          AND external_run_id NOT LIKE 'tdarr:%' LIMIT 1`).get(pass.source_path, pass.created_at);
        if (flowResult) return { id, requeued: false, reason: "De Flow meldde een eindresultaat; opnieuw proberen helpt niet" };
        const media = current(pass.source_path);
        if (!sameGeneration(pass, media) || media?.status !== "non-av1") return { id, requeued: false, reason: "De bron is gewijzigd of al omgezet" };
        const latest = db.prepare("SELECT external_run_id FROM transcode_runs WHERE source_path=? COLLATE NOCASE ORDER BY created_at DESC, external_run_id DESC LIMIT 1")
          .get(pass.source_path) as { external_run_id: string } | undefined;
        if (!latest) return { id, requeued: false, reason: "Geen afgebroken run gevonden" };
        const at = now().toISOString();
        db.prepare(`UPDATE encoder_passes SET status='pending', outcome=NULL, result_run_id=NULL, basis_run_id=?, requeued_at=?, updated_at=?
          WHERE external_run_id=? AND status='finished' AND requeued_at IS NULL`).run(latest.external_run_id, at, at, id);
        return { id, requeued: true, reason: "Opnieuw in de wachtrij" };
      }))();
    },
    summary() {
      const counts = db.prepare("SELECT kind, status, COALESCE(outcome, '') AS outcome, COUNT(*) AS count FROM encoder_passes GROUP BY kind, status, outcome").all() as
        Array<{ kind: EncoderPassKind; status: string; outcome: string; count: number }>;
      const recent = db.prepare(`SELECT p.external_run_id, p.kind, p.status, p.outcome, p.gpu_percent, p.source_size_bytes, p.updated_at, m.title, m.secondary_title,
          r.output_size_bytes FROM encoder_passes p LEFT JOIN media_items m ON m.id = p.media_id LEFT JOIN transcode_runs r ON r.external_run_id = p.result_run_id
        WHERE p.status <> 'pending' AND p.status <> 'superseded' ORDER BY p.updated_at DESC LIMIT 20`).all();
      const config = settings();
      return { settings: config, flowReady: flowSupportsPasses, inNightWindow: inNightWindow(config, now()), counts, recent };
    },
  };
}

export type EncoderPassService = ReturnType<typeof createEncoderPassService>;
