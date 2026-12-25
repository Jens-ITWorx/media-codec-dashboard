import type { DatabaseConnection } from "../db/connection";

// One chronological story per media item (UX roadmap 21):
// import → audit → decision → queue → encode → QC → final state.
// Read-only projection over existing tables; it never infers a step that has no
// recorded evidence, and a failed attempt stays visible as history.

export type TimelineStage = "import" | "audit" | "decision" | "queue" | "encode" | "qc" | "final";
export type TimelineTone = "neutral" | "good" | "attention" | "retained";
export type TimelineEvent = { at: string; stage: TimelineStage; title: string; detail: string | null; tone: TimelineTone };
export type MediaTimeline = { mediaId: number; events: TimelineEvent[]; truncated: boolean };

const DECISION_LABELS: Record<string, string> = {
  "replace-source": "bron vervangen verplicht",
  "source-upgrade-optional": "bronupgrade aanbevolen",
  "ready-for-av1": "klaar voor omzetting",
  processing: "wordt verwerkt",
  retained: "optimaal behouden",
  "av1-verified": "AV1 geverifieerd",
  "verification-pending": "wacht op kwaliteitscontrole",
  "manual-review": "handmatig controleren",
  "av1-present": "AV1 al aanwezig",
};
const DISPOSITION_LABELS: Record<string, string> = { planned: "ingepland", deferred: "uitgesteld", ignored: "genegeerd" };

const MAX_EVENTS = 80;

export function createMediaTimelineReader(database: DatabaseConnection) {
  const media = database.prepare("SELECT id, path, last_imported_at AS importedAt FROM media_items WHERE id = ?");
  // A confirmed unchanged report moves created_at of rows without a library
  // import forward (the staleness rule needs it); the written copies it stands
  // for would have kept their first row, so the timeline shows that time.
  const assessments = database.prepare(`SELECT
      -- recorded_at: a row patched into an existing scan dates from that report.
      COALESCE(qa.recorded_at, CASE WHEN scan.first_generated_at IS NOT NULL AND qa.created_at > scan.first_generated_at THEN scan.first_generated_at ELSE qa.created_at END) AS at,
      qa.decision_code AS decision, qa.source_disposition_code AS disposition, qa.recommendation, qa.probe_error AS probeError
    FROM quality_assessments qa LEFT JOIN quality_scan_runs scan ON scan.id = qa.scan_run_id
    WHERE qa.media_id = ? OR qa.path = ? COLLATE NOCASE ORDER BY at ASC, qa.id ASC`);
  const decision = database.prepare("SELECT disposition, note, updated_at AS at FROM media_decisions WHERE media_id = ?");
  const upgrades = database.prepare(`SELECT requested_at AS requestedAt, updated_at AS updatedAt, detected_at AS detectedAt, status, detail
    FROM source_upgrade_requests WHERE media_id = ? ORDER BY requested_at ASC, id ASC`);
  const handoffs = database.prepare(`SELECT id, external_run_id AS externalRunId, submitted_at AS submittedAt, last_checked_at AS checkedAt, status, terminal_outcome AS terminalOutcome,
      tdarr_status AS tdarrStatus, failure_summary AS failureSummary
    FROM tdarr_queue_items WHERE media_id = ? ORDER BY submitted_at ASC, id ASC`);
  const runs = database.prepare(`SELECT external_run_id AS id, started_at AS startedAt, completed_at AS completedAt, created_at AS createdAt, state,
      terminal_outcome AS terminalOutcome, preservation_reason AS preservationReason, failure_code AS failureCode,
      COALESCE(failure_detail, preservation_detail, error) AS detail,
      source_size_bytes AS sourceBytes, output_size_bytes AS outputBytes
    FROM transcode_runs WHERE media_id = ? OR source_path = ? COLLATE NOCASE ORDER BY created_at ASC, external_run_id ASC`);
  const comparisons = database.prepare("SELECT metric, mean_score AS score, threshold, passed, created_at AS at FROM quality_comparisons WHERE external_run_id = ? ORDER BY created_at ASC");
  const validation = database.prepare(`SELECT hdr_metadata_passed AS hdr, audio_passed AS audio, subtitles_passed AS subtitles, container_passed AS container, created_at AS at
    FROM stream_validations WHERE external_run_id = ?`);

  return {
    timeline(mediaId: number): MediaTimeline | null {
      const item = media.get(mediaId) as { id: number; path: string; importedAt: string | null } | undefined;
      if (!item) return null;
      const events: TimelineEvent[] = [];
      if (item.importedAt) events.push({ at: item.importedAt, stage: "import", title: "Geïmporteerd in de bibliotheek", detail: null, tone: "neutral" });

      // Only changes of the source verdict are news; repeated identical scans are not.
      let previous = "";
      for (const row of assessments.all(mediaId, item.path) as Array<{ at: string; decision: string | null; disposition: string | null; recommendation: string | null; probeError: string | null }>) {
        const key = `${row.decision}|${row.disposition}|${row.probeError ? "error" : ""}`;
        if (key === previous) continue;
        previous = key;
        events.push({
          at: row.at, stage: "audit",
          title: row.probeError ? "Bronanalyse kon het bestand niet lezen" : `Bronanalyse: ${DECISION_LABELS[row.decision ?? ""] ?? row.decision ?? "geen besluit"}`,
          detail: row.probeError ?? row.recommendation, tone: row.probeError ? "attention" : "neutral",
        });
      }

      const operator = decision.get(mediaId) as { disposition: string; note: string | null; at: string } | undefined;
      if (operator) events.push({ at: operator.at, stage: "decision", title: `Operatorbesluit: ${DISPOSITION_LABELS[operator.disposition] ?? operator.disposition}`, detail: operator.note, tone: "neutral" });

      for (const row of upgrades.all(mediaId) as Array<{ requestedAt: string; updatedAt: string; detectedAt: string | null; status: string; detail: string | null }>) {
        events.push({ at: row.requestedAt, stage: "decision", title: "Betere bron gezocht in Sonarr/Radarr", detail: null, tone: "neutral" });
        if (row.detectedAt) events.push({ at: row.detectedAt, stage: "import", title: "Nieuwe bronversie gevonden", detail: row.detail, tone: "good" });
        else if (row.status === "failed") events.push({ at: row.updatedAt, stage: "decision", title: "Bronzoekopdracht mislukt", detail: row.detail, tone: "attention" });
        else if (row.status === "cancelled") events.push({ at: row.updatedAt, stage: "decision", title: "Geen nieuwe bron gevonden", detail: row.detail, tone: "neutral" });
      }

      const handoffRows = handoffs.all(mediaId) as Array<{ id: number; externalRunId: string; submittedAt: string; checkedAt: string | null; status: string; terminalOutcome: string | null; tdarrStatus: string | null; failureSummary: string | null }>;
      // A handoff also leaves a transport run under its own run id; the handoff
      // events below already tell that story, so only reporter runs count as encodes.
      const transportRunIds = new Set(handoffRows.map((row) => row.externalRunId));
      for (const row of handoffRows) {
        events.push({ at: row.submittedAt, stage: "queue", title: `Aangeboden aan Tdarr (overdracht #${row.id})`, detail: null, tone: "neutral" });
        const at = row.checkedAt ?? row.submittedAt;
        if (row.terminalOutcome === "retained") events.push({ at, stage: "queue", title: "Tdarr: bron bewust behouden", detail: row.tdarrStatus, tone: "retained" });
        else if (row.status === "failed") events.push({ at, stage: "queue", title: "Tdarr: overdracht mislukt", detail: row.failureSummary ?? row.tdarrStatus, tone: "attention" });
        else if (row.status === "completed") events.push({ at, stage: "queue", title: "Tdarr: verwerking afgerond", detail: "Het kwaliteitsoordeel volgt apart.", tone: "neutral" });
      }

      const runRows = runs.all(mediaId, item.path) as Array<{ id: string; startedAt: string | null; completedAt: string | null; createdAt: string; state: string; terminalOutcome: string | null; preservationReason: string | null; failureCode: string | null; detail: string | null; sourceBytes: number | null; outputBytes: number | null }>;
      for (const run of runRows) {
        if (transportRunIds.has(run.id)) continue;
        events.push({ at: run.startedAt ?? run.createdAt, stage: "encode", title: "Omzetting gestart", detail: null, tone: "neutral" });
        const scores = comparisons.all(run.id) as Array<{ metric: string; score: number; threshold: number; passed: number; at: string }>;
        const streams = validation.get(run.id) as { hdr: number; audio: number; subtitles: number; container: number; at: string } | undefined;
        const qcPassed = scores.length > 0 && scores.every((score) => score.passed === 1);
        const streamsPassed = streams ? [streams.hdr, streams.audio, streams.subtitles, streams.container].every((value) => value === 1) : null;
        if (scores.length) {
          const passed = qcPassed;
          events.push({
            at: scores.at(-1)!.at, stage: "qc", title: passed ? "Kwaliteitscontrole geslaagd" : "Kwaliteitscontrole afgewezen",
            detail: scores.map((score) => `${score.metric} ${Math.round(score.score * 100) / 100} (doel ${score.threshold})`).join(" · "),
            tone: passed ? "good" : "attention",
          });
        }
        if (streams) {
          const ok = streamsPassed === true;
          events.push({ at: streams.at, stage: "qc", title: ok ? "Streamcontrole geslaagd" : "Streamcontrole afgewezen", detail: null, tone: ok ? "good" : "attention" });
        }
        const end = run.completedAt;
        if (!end) continue;
        // Tdarr's "completed" ends transport only: conversion is claimed only with
        // passed quality and stream evidence for exactly this run.
        if (run.terminalOutcome === "retained" || run.preservationReason) {
          events.push({ at: end, stage: "final", title: "Origineel behouden", detail: run.detail, tone: "retained" });
        } else if ((run.terminalOutcome === "completed" || run.state === "completed") && qcPassed && streamsPassed !== false) {
          const saved = run.sourceBytes && run.outputBytes ? Math.round((1 - run.outputBytes / run.sourceBytes) * 100) : null;
          events.push({ at: end, stage: "final", title: "Omgezet naar AV1", detail: saved !== null ? `${saved}% kleiner dan de bron.` : null, tone: "good" });
        } else if (run.terminalOutcome === "completed" || run.state === "completed") {
          events.push({ at: end, stage: "final", title: "Tdarr klaar; kwaliteitsoordeel ontbreekt", detail: "Zonder geslaagde kwaliteits- en streamcontrole telt dit niet als omzetting.", tone: "neutral" });
        } else if (run.state === "failed") {
          events.push({ at: end, stage: "final", title: "Omzetting mislukt", detail: run.detail ?? run.failureCode, tone: "attention" });
        }
      }

      events.sort((left, right) => left.at.localeCompare(right.at));
      const truncated = events.length > MAX_EVENTS;
      return { mediaId, events: truncated ? events.slice(-MAX_EVENTS) : events, truncated };
    },
  };
}
