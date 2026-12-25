import type { DatabaseConnection } from "../db/connection";
import type { OllamaCorpusAnalysis, OllamaItemAnalysis } from "../integrations/ollamaClient";

export type OperatorFeedback = {
  decision: "transcode" | "keep" | "reacquire" | "defer";
  rating: "useful" | "needs-adjustment";
  note?: string;
};

export type RecommendationDecision = "accepted" | "rejected";

export type RecommendationReview = {
  recommendationKey: string;
  fingerprint: string;
  category: string;
  title: string;
  proposedChange: string;
  decision: RecommendationDecision;
  note: string;
  decidedAt: string;
  updatedAt: string;
};

type IntelligenceRow = {
  item_key: string;
  media_id: number | null;
  path: string;
  input_hash: string;
  model: string;
  schema_version: number;
  verdict: OllamaItemAnalysis["verdict"];
  worth_transcoding: number;
  confidence: OllamaItemAnalysis["confidence"];
  summary: string;
  rationale: string;
  evidence_json: string;
  risks_json: string;
  expected_savings_low: number;
  expected_savings_high: number;
  settings_notes: string;
  generated_at: string;
  updated_at: string;
  error: string | null;
  operator_decision: OperatorFeedback["decision"] | null;
  operator_rating: OperatorFeedback["rating"] | null;
  operator_note: string | null;
  operator_updated_at: string | null;
};

type CorpusRow = {
  fingerprint: string;
  model: string;
  sample_count: number;
  summary: string;
  suggestions_json: string;
  generated_at: string;
  error: string | null;
};

type RecommendationReviewRow = {
  recommendation_key: string;
  fingerprint: string;
  category: string;
  title: string;
  proposed_change: string;
  decision: RecommendationDecision;
  note: string;
  decided_at: string;
  updated_at: string;
};

function mapRecommendationReview(row: RecommendationReviewRow): RecommendationReview {
  return {
    recommendationKey: row.recommendation_key,
    fingerprint: row.fingerprint,
    category: row.category,
    title: row.title,
    proposedChange: row.proposed_change,
    decision: row.decision,
    note: row.note,
    decidedAt: row.decided_at,
    updatedAt: row.updated_at,
  };
}

function parseStringArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function mapReport(row: IntelligenceRow) {
  return {
    itemKey: row.item_key,
    mediaId: row.media_id,
    path: row.path,
    inputHash: row.input_hash,
    model: row.model,
    schemaVersion: row.schema_version,
    analysis: {
      verdict: row.verdict,
      worthTranscoding: row.worth_transcoding === 1,
      confidence: row.confidence,
      summary: row.summary,
      rationale: row.rationale,
      evidence: parseStringArray(row.evidence_json),
      risks: parseStringArray(row.risks_json),
      expectedSavingsLow: row.expected_savings_low,
      expectedSavingsHigh: row.expected_savings_high,
      settingsNotes: row.settings_notes,
    } satisfies OllamaItemAnalysis,
    generatedAt: row.generated_at,
    updatedAt: row.updated_at,
    error: row.error,
    feedback: row.operator_decision && row.operator_rating ? {
      decision: row.operator_decision,
      rating: row.operator_rating,
      note: row.operator_note ?? "",
      updatedAt: row.operator_updated_at,
    } : null,
  };
}

export function createQualityIntelligenceRepository(database: DatabaseConnection) {
  const getReportStatement = database.prepare(`
    SELECT * FROM quality_intelligence_reports WHERE item_key = ?
  `);
  const findMediaStatement = database.prepare(`
    SELECT media_id FROM quality_assessments
    WHERE report_item_id = ? OR path = ? COLLATE NOCASE
    ORDER BY created_at DESC, id DESC LIMIT 1
  `);
  const upsertReportStatement = database.prepare(`
    INSERT INTO quality_intelligence_reports (
      item_key, media_id, path, input_hash, model, schema_version, verdict,
      worth_transcoding, confidence, summary, rationale, evidence_json, risks_json,
      expected_savings_low, expected_savings_high, settings_notes, generated_at,
      updated_at, error
    ) VALUES (
      @itemKey, @mediaId, @path, @inputHash, @model, @schemaVersion, @verdict,
      @worthTranscoding, @confidence, @summary, @rationale, @evidenceJson, @risksJson,
      @expectedSavingsLow, @expectedSavingsHigh, @settingsNotes, @now, @now, NULL
    )
    ON CONFLICT(item_key) DO UPDATE SET
      media_id = excluded.media_id,
      path = excluded.path,
      input_hash = excluded.input_hash,
      model = excluded.model,
      schema_version = excluded.schema_version,
      verdict = excluded.verdict,
      worth_transcoding = excluded.worth_transcoding,
      confidence = excluded.confidence,
      summary = excluded.summary,
      rationale = excluded.rationale,
      evidence_json = excluded.evidence_json,
      risks_json = excluded.risks_json,
      expected_savings_low = excluded.expected_savings_low,
      expected_savings_high = excluded.expected_savings_high,
      settings_notes = excluded.settings_notes,
      generated_at = excluded.generated_at,
      updated_at = excluded.updated_at,
      error = NULL
  `);
  const feedbackStatement = database.prepare(`
    UPDATE quality_intelligence_reports
    SET operator_decision = @decision, operator_rating = @rating,
      operator_note = @note, operator_updated_at = @now, updated_at = @now
    WHERE item_key = @itemKey
  `);
  const latestScanStatsStatement = database.prepare(`
    WITH latest_scan AS (
      SELECT id FROM quality_scan_runs
      WHERE completed_at IS NOT NULL
      ORDER BY generated_at DESC, imported_at DESC LIMIT 1
    )
    SELECT
      COUNT(*) AS assessed,
      SUM(CASE WHEN qa.codec != 'av1' THEN 1 ELSE 0 END) AS non_av1,
      SUM(CASE WHEN qa.source_confidence = 'low' OR qa.action_priority >= 60 THEN 1 ELSE 0 END) AS reacquire_review
    FROM quality_assessments qa INNER JOIN latest_scan ls ON ls.id = qa.scan_run_id
  `);
  const intelligenceStatsStatement = database.prepare(`
    SELECT COUNT(*) AS generated,
      SUM(CASE WHEN operator_decision IS NOT NULL THEN 1 ELSE 0 END) AS feedback,
      SUM(CASE WHEN operator_rating = 'useful' THEN 1 ELSE 0 END) AS useful,
      SUM(CASE WHEN operator_rating = 'needs-adjustment' THEN 1 ELSE 0 END) AS needs_adjustment
    FROM quality_intelligence_reports
  `);
  const outcomesStatement = database.prepare(`
    WITH latest_scan AS (
      SELECT id FROM quality_scan_runs
      WHERE completed_at IS NOT NULL
      ORDER BY generated_at DESC, imported_at DESC LIMIT 1
    ), latest_assessment AS (
      SELECT qa.* FROM quality_assessments qa
      INNER JOIN latest_scan ls ON ls.id = qa.scan_run_id
    ), comparison AS (
      SELECT external_run_id, COUNT(*) AS metric_count,
        SUM(CASE WHEN passed = 0 THEN 1 ELSE 0 END) AS failures
      FROM quality_comparisons GROUP BY external_run_id
    )
    SELECT qa.codec, qa.hdr_type, qa.source_tier, tr.cq,
      tr.source_size_bytes, tr.output_size_bytes,
      COALESCE(c.metric_count, 0) AS metric_count,
      COALESCE(c.failures, 0) AS failures,
      CASE WHEN sv.external_run_id IS NOT NULL
        AND sv.hdr_metadata_passed = 1 AND sv.audio_passed = 1
        AND sv.subtitles_passed = 1 AND sv.container_passed = 1 THEN 1 ELSE 0 END AS streams_passed
    FROM transcode_runs tr
    LEFT JOIN latest_assessment qa ON qa.media_id = tr.media_id
    LEFT JOIN comparison c ON c.external_run_id = tr.external_run_id
    LEFT JOIN stream_validations sv ON sv.external_run_id = tr.external_run_id
    WHERE tr.state = 'completed' AND tr.source_size_bytes > 0 AND tr.output_size_bytes >= 0
    ORDER BY tr.completed_at DESC, tr.updated_at DESC LIMIT 5000
  `);
  const upsertCorpusStatement = database.prepare(`
    INSERT INTO quality_corpus_analyses (
      fingerprint, model, sample_count, summary, suggestions_json, generated_at, error
    ) VALUES (@fingerprint, @model, @sampleCount, @summary, @suggestionsJson, @generatedAt, NULL)
    ON CONFLICT(fingerprint) DO UPDATE SET
      model = excluded.model, sample_count = excluded.sample_count,
      summary = excluded.summary, suggestions_json = excluded.suggestions_json,
      generated_at = excluded.generated_at, error = NULL
  `);
  const getCorpusStatement = database.prepare(`SELECT * FROM quality_corpus_analyses WHERE fingerprint = ?`);
  const listReportsStatement = database.prepare(`
    SELECT * FROM quality_intelligence_reports
    ORDER BY updated_at DESC, item_key ASC LIMIT ?
  `);
  const listReviewStatement = database.prepare(`
    SELECT * FROM quality_recommendation_reviews ORDER BY updated_at DESC, recommendation_key ASC
  `);
  const getReviewStatement = database.prepare(`
    SELECT * FROM quality_recommendation_reviews WHERE recommendation_key = ?
  `);
  const saveReviewStatement = database.prepare(`
    INSERT INTO quality_recommendation_reviews (
      recommendation_key, fingerprint, category, title, proposed_change,
      decision, note, decided_at, updated_at
    ) VALUES (
      @recommendationKey, @fingerprint, @category, @title, @proposedChange,
      @decision, @note, @now, @now
    )
    ON CONFLICT(recommendation_key) DO UPDATE SET
      fingerprint = excluded.fingerprint,
      category = excluded.category,
      title = excluded.title,
      proposed_change = excluded.proposed_change,
      decision = excluded.decision,
      note = excluded.note,
      decided_at = excluded.decided_at,
      updated_at = excluded.updated_at
  `);
  const deleteReviewStatement = database.prepare(`
    DELETE FROM quality_recommendation_reviews WHERE recommendation_key = ?
  `);

  return {
    deliveryDatabase: database,
    getReport(itemKey: string) {
      const row = getReportStatement.get(itemKey) as IntelligenceRow | undefined;
      return row ? mapReport(row) : null;
    },
    listReports(limit = 50) {
      return listReportsStatement.all(Math.max(1, Math.min(200, limit))).map((row) => mapReport(row as IntelligenceRow));
    },
    saveReport(input: { itemKey: string; path: string; inputHash: string; model: string; schemaVersion: number; analysis: OllamaItemAnalysis }) {
      const media = findMediaStatement.get(input.itemKey, input.path) as { media_id: number | null } | undefined;
      const now = new Date().toISOString();
      upsertReportStatement.run({
        ...input,
        mediaId: media?.media_id ?? null,
        ...input.analysis,
        worthTranscoding: input.analysis.worthTranscoding ? 1 : 0,
        evidenceJson: JSON.stringify(input.analysis.evidence),
        risksJson: JSON.stringify(input.analysis.risks),
        now,
      });
      return this.getReport(input.itemKey);
    },
    saveFeedback(itemKey: string, feedback: OperatorFeedback) {
      const result = feedbackStatement.run({ itemKey, ...feedback, note: feedback.note?.trim() ?? "", now: new Date().toISOString() });
      if (result.changes === 0) return null;
      return this.getReport(itemKey);
    },
    getCorpusData() {
      const scan = latestScanStatsStatement.get() as { assessed: number; non_av1: number | null; reacquire_review: number | null } | undefined;
      const intelligence = intelligenceStatsStatement.get() as { generated: number; feedback: number | null; useful: number | null; needs_adjustment: number | null };
      const outcomes = outcomesStatement.all() as Array<{
        codec: string | null; hdr_type: string | null; source_tier: string | null; cq: number | null;
        source_size_bytes: number; output_size_bytes: number; metric_count: number; failures: number; streams_passed: number;
      }>;
      return {
        counts: {
          assessed: scan?.assessed ?? 0,
          nonAv1: scan?.non_av1 ?? 0,
          reacquireReview: scan?.reacquire_review ?? 0,
          generated: intelligence.generated,
          feedback: intelligence.feedback ?? 0,
          useful: intelligence.useful ?? 0,
          needsAdjustment: intelligence.needs_adjustment ?? 0,
        },
        outcomes: outcomes.map((row) => ({
          codec: row.codec ?? "unknown",
          hdrType: row.hdr_type ?? "unknown",
          sourceTier: row.source_tier ?? "unknown",
          cq: row.cq,
          savingPercent: Math.round((1 - row.output_size_bytes / row.source_size_bytes) * 1000) / 10,
          objectivePassed: row.metric_count > 0 && row.failures === 0,
          streamsPassed: row.streams_passed === 1,
        })),
      };
    },
    getCorpusAnalysis(fingerprint: string) {
      const row = getCorpusStatement.get(fingerprint) as CorpusRow | undefined;
      if (!row) return null;
      let suggestions: OllamaCorpusAnalysis["suggestions"];
      try { suggestions = JSON.parse(row.suggestions_json) as OllamaCorpusAnalysis["suggestions"]; } catch { suggestions = []; }
      return { fingerprint: row.fingerprint, model: row.model, sampleCount: row.sample_count, summary: row.summary, suggestions, generatedAt: row.generated_at, error: row.error };
    },
    saveCorpusAnalysis(input: { fingerprint: string; model: string; sampleCount: number; analysis: OllamaCorpusAnalysis }) {
      const generatedAt = new Date().toISOString();
      upsertCorpusStatement.run({
        fingerprint: input.fingerprint,
        model: input.model,
        sampleCount: input.sampleCount,
        summary: input.analysis.summary,
        suggestionsJson: JSON.stringify(input.analysis.suggestions),
        generatedAt,
      });
      return this.getCorpusAnalysis(input.fingerprint);
    },
    listRecommendationReviews() {
      return listReviewStatement.all().map((row) => mapRecommendationReview(row as RecommendationReviewRow));
    },
    getRecommendationReview(recommendationKey: string) {
      const row = getReviewStatement.get(recommendationKey) as RecommendationReviewRow | undefined;
      return row ? mapRecommendationReview(row) : null;
    },
    saveRecommendationReview(input: Omit<RecommendationReview, "decidedAt" | "updatedAt">) {
      saveReviewStatement.run({ ...input, note: input.note.trim(), now: new Date().toISOString() });
      return this.getRecommendationReview(input.recommendationKey)!;
    },
    deleteRecommendationReview(recommendationKey: string) {
      deleteReviewStatement.run(recommendationKey);
    },
  };
}

export type QualityIntelligenceRepository = ReturnType<typeof createQualityIntelligenceRepository>;
