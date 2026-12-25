import { createQualityDelivery } from "./qualityDelivery";
import { corpusAnalysisSchema, itemAnalysisSchema } from "../integrations/ollamaClient";
import { createHash } from "node:crypto";

import type { OllamaClient, OllamaItemAnalysis } from "../integrations/ollamaClient";
import type { OperatorFeedback, QualityIntelligenceRepository, RecommendationDecision } from "../repositories/qualityIntelligenceRepository";
import type { QualityAuditItem, QualityReportStore } from "./qualityReportStore";

const SCHEMA_VERSION = 2;

function normalizeCodec(codec: string): string {
  const value = codec.trim().toLowerCase();
  if (["hevc", "h265", "h.265"].includes(value)) return "hevc";
  if (["h264", "h.264", "avc"].includes(value)) return "h264";
  if (["av1", "av01"].includes(value)) return "av1";
  return value || "unknown";
}

function savingRange(item: QualityAuditItem): [number, number] {
  const codec = normalizeCodec(item.codec);
  let range: [number, number];
  if (codec === "av1") range = [0, 5];
  else if (codec === "hevc") range = [10, 35];
  else if (codec === "h264") range = [35, 60];
  else if (["mpeg2", "vc1", "vp9"].includes(codec)) range = [35, 65];
  else range = [15, 45];
  if (/remux|bluray/i.test(item.sourceTier) && codec !== "av1") range = [Math.min(100, range[0] + 5), Math.min(100, range[1] + 5)];
  return range;
}

function deterministicAnalysis(item: QualityAuditItem): OllamaItemAnalysis {
  const codec = normalizeCodec(item.codec);
  const [expectedSavingsLow, expectedSavingsHigh] = savingRange(item);
  const evidence = [
    `${item.codec.toUpperCase()} · ${item.width}×${item.height} · ${item.bitDepth}-bit · ${item.hdrType}`,
    `${(item.videoBitrateBps / 1_000_000).toFixed(2)} Mbps video · ${item.equivalentH264Bppf.toFixed(4)} H.264-eq bpp/f`,
    `${item.sourceTier} · bronvertrouwen ${item.sourceConfidence} · auditprioriteit ${item.redownloadPriority}/100`,
  ];
  if (item.deepAnalyzed) evidence.push(`Steekproeven: block ${item.blockMean?.toFixed(3) ?? "n.v.t."}, blur ${item.blurMean?.toFixed(2) ?? "n.v.t."}`);
  if (codec === "av1") evidence.push(`AV1-gezondheid: ${item.av1Health.label} · ${item.av1Health.mode === "reference" ? "met originele bron" : "zonder originele bron"}`);
  const risks: string[] = [];
  if (item.hdrType !== "SDR" && item.hdrType !== "Onbekend") risks.push("HDR, 10-bit en metadata moeten bit-exact in de streamvalidatie behouden blijven.");
  if (/dolby vision/i.test(item.hdrType)) risks.push("Dolby Vision-profiel en eventuele HDR10-fallback vereisen afzonderlijke controle.");
  if (item.maxAudioChannels >= 6) risks.push("Meerkanaalsaudio en alle audiostreams moeten ongewijzigd worden behouden.");
  if (item.subtitleStreams > 0) risks.push("Alle ondertitelstreams en flags moeten behouden blijven.");
  if (!item.deepAnalyzed) risks.push("Dit dossier bevat metadata maar nog geen inhoudssteekproeven.");

  if (item.probeError) return {
    verdict: "insufficient-evidence", worthTranscoding: false, confidence: "low",
    summary: "Niet transcoderen voordat het bestand opnieuw succesvol is geanalyseerd.",
    rationale: `De bronprobe faalde: ${item.probeError}`,
    evidence, risks: ["De huidige technische metadata is onvolledig of onbetrouwbaar."],
    expectedSavingsLow: 0, expectedSavingsHigh: 0,
    settingsNotes: "Herstel eerst de bronanalyse. De Tdarr-kwaliteitsgate moet gesloten blijven.",
  };
  if (codec === "av1" && ["reference-failed", "probable-loss", "technical-failure"].includes(item.av1Health.status)) return {
    verdict: item.av1Health.status === "technical-failure" ? "inspect" : "reacquire-first", worthTranscoding: false, confidence: item.av1Health.confidence === "none" ? "low" : item.av1Health.confidence,
    summary: item.av1Health.status === "technical-failure" ? "Controleer of herstel dit AV1-bestand voordat je een bronbesluit neemt." : "Deze AV1-versie verdient vervanging vanuit een aantoonbaar betere bron.",
    rationale: item.av1Health.reasons.join("; ") || item.av1Health.summary,
    evidence, risks, expectedSavingsLow: 0, expectedSavingsHigh: 0,
    settingsNotes: "Transcodeer deze bestaande AV1 niet opnieuw. Behoud hem tot een betere bron beschikbaar is en bouw dan een nieuwe AV1-versie met volledige post-encode QC.",
  };
  if (codec === "av1" && ["inspect", "not-assessed"].includes(item.av1Health.status)) return {
    verdict: "inspect", worthTranscoding: false, confidence: item.av1Health.confidence === "none" ? "low" : item.av1Health.confidence,
    summary: item.av1Health.status === "not-assessed" ? "Deze AV1 wacht nog op automatische beeldsteekproeven." : "Controleer enkele moeilijke scènes voordat je deze AV1-versie definitief beoordeelt.",
    rationale: item.av1Health.reasons.join("; ") || item.av1Health.summary,
    evidence, risks, expectedSavingsLow, expectedSavingsHigh,
    settingsNotes: "Niet opnieuw transcoderen. Laat de gefaseerde gezondheidsaudit afronden of controleer representatieve scènes handmatig.",
  };
  if (codec === "av1") return {
    verdict: "keep", worthTranscoding: false, confidence: item.sourceConfidence,
    summary: item.av1Health.status === "reference-verified" ? "Deze AV1 is objectief met de bron geverifieerd en hoeft niet opnieuw verwerkt te worden." : "Deze bron is al AV1; de beschikbare controles vonden geen reden voor een nieuwe verwerking.",
    rationale: item.av1Health.summary,
    evidence, risks, expectedSavingsLow, expectedSavingsHigh,
    settingsNotes: "Behoud het bestand en gebruik de kwaliteitscontrole alleen om bestaande encodekwaliteit te documenteren.",
  };
  if (item.sourceConfidence === "low" || item.redownloadPriority >= 60) return {
    verdict: "reacquire-first", worthTranscoding: false, confidence: "high",
    summary: "Zoek eerst een betere bron; transcoderen zou de huidige beperkingen permanent vastleggen.",
    rationale: item.recommendation || item.reasons || "De bronanalyse bevat sterke signalen dat de huidige release geen goede encodebasis is.",
    evidence, risks, expectedSavingsLow, expectedSavingsHigh,
    settingsNotes: "Plaats pas in Tdarr nadat een betere bron opnieuw is beoordeeld en voldoende bronvertrouwen heeft.",
  };
  if (codec === "unknown") return {
    verdict: "insufficient-evidence", worthTranscoding: false, confidence: "low",
    summary: "De videocodec is niet betrouwbaar vastgesteld.", rationale: "Zonder geldige codec- en streammetadata kan geen veilig encodeadvies worden gegeven.",
    evidence, risks, expectedSavingsLow: 0, expectedSavingsHigh: 0,
    settingsNotes: "Voer ffprobe en de bronanalyse opnieuw uit.",
  };
  if (item.redownloadPriority >= 40 || item.sourceConfidence === "medium") return {
    verdict: "inspect", worthTranscoding: false, confidence: "medium",
    summary: "Waarschijnlijk bruikbaar, maar controleer eerst representatieve scènes of vergelijk met een betere release.",
    rationale: item.recommendation || item.reasons || "De signalen zijn niet sterk genoeg voor automatische conversiegoedkeuring.",
    evidence, risks, expectedSavingsLow, expectedSavingsHigh,
    settingsNotes: "Na menselijke goedkeuring: behoud HDR/audio/subtitles en vereis VMAF voor SDR of XPSNR voor HDR vóór vervanging.",
  };
  return {
    verdict: "transcode", worthTranscoding: true, confidence: item.sourceConfidence,
    summary: `Dit bestand is een geschikte AV1-kandidaat; de geschatte ruimtewinst ligt grofweg tussen ${expectedSavingsLow}% en ${expectedSavingsHigh}%.`,
    rationale: "De bron is niet-AV1, de analyse bevat geen sterke herdownloadsignalen en het bronvertrouwen is voldoende.",
    evidence, risks, expectedSavingsLow, expectedSavingsHigh,
    settingsNotes: "Gebruik de bestaande dynamische Tdarr-flow. Vervang het origineel alleen na geslaagde objectieve vergelijking en volledige streamvalidatie.",
  };
}

function itemFingerprint(item: QualityAuditItem): string {
  return createHash("sha256").update(JSON.stringify({
    schema: SCHEMA_VERSION, path: item.path, sizeBytes: item.sizeBytes, durationSeconds: item.durationSeconds,
    codec: item.codec, profile: item.profile, width: item.width, height: item.height, fps: item.fps,
    bitDepth: item.bitDepth, hdrType: item.hdrType, videoBitrateBps: item.videoBitrateBps,
    equivalentH264Bppf: item.equivalentH264Bppf, sourceTier: item.sourceTier,
    deepAnalyzed: item.deepAnalyzed, blockMean: item.blockMean, blurMean: item.blurMean,
    qualityScore: item.qualityScore, redownloadPriority: item.redownloadPriority,
    sourceConfidence: item.sourceConfidence, recommendation: item.recommendation, reasons: item.reasons,
    probeError: item.probeError, av1Health: item.av1Health,
  })).digest("hex");
}

function buildItemPrompt(item: QualityAuditItem, baseline: OllamaItemAnalysis, corpus: ReturnType<QualityIntelligenceRepository["getCorpusData"]>): string {
  const comparable = corpus.outcomes.filter((outcome) => normalizeCodec(outcome.codec) === normalizeCodec(item.codec) && outcome.hdrType === item.hdrType);
  const passed = comparable.filter((outcome) => outcome.objectivePassed && outcome.streamsPassed);
  const meanSaving = passed.length > 0 ? Math.round(passed.reduce((sum, outcome) => sum + outcome.savingPercent, 0) / passed.length * 10) / 10 : null;
  return `Maak een individueel kwaliteits- en transcodeadvies. Het regelgebaseerde oordeel is de veiligheidsbaseline en mag alleen voorzichtiger worden, nooit soepeler zonder expliciet meetbewijs.\n\nBestand:\n${JSON.stringify(item, null, 2)}\n\nVeiligheidsbaseline:\n${JSON.stringify(baseline, null, 2)}\n\nVergelijkbare afgeronde encodes:\n${JSON.stringify({ count: comparable.length, fullyPassed: passed.length, meanSavingPercent: meanSaving }, null, 2)}\n\nGeef geen exacte CQ-belofte. Benoem onzekerheid, HDR/audio/subtitle-risico's en dat post-encode VMAF/XPSNR plus streamvalidatie verplicht blijven.`;
}

function groupOutcomes(outcomes: ReturnType<QualityIntelligenceRepository["getCorpusData"]>["outcomes"]) {
  const groups = new Map<string, typeof outcomes>();
  for (const outcome of outcomes) {
    const key = `${normalizeCodec(outcome.codec)}|${outcome.hdrType}|${outcome.sourceTier}|${outcome.cq ?? "unknown"}`;
    groups.set(key, [...(groups.get(key) ?? []), outcome]);
  }
  return [...groups.entries()].map(([key, rows]) => {
    const [codec, hdrType, sourceTier, cq] = key.split("|");
    const fullyPassed = rows.filter((row) => row.objectivePassed && row.streamsPassed);
    return {
      codec, hdrType, sourceTier, cq, samples: rows.length,
      passRatePercent: Math.round(fullyPassed.length / rows.length * 1000) / 10,
      averageSavingPercent: fullyPassed.length > 0
        ? Math.round(fullyPassed.reduce((sum, row) => sum + row.savingPercent, 0) / fullyPassed.length * 10) / 10
        : null,
    };
  }).sort((left, right) => right.samples - left.samples);
}

function recommendationKey(suggestion: { category: string; title: string; proposedChange: string }): string {
  return createHash("sha256").update(JSON.stringify({
    category: suggestion.category.trim().toLocaleLowerCase(),
    title: suggestion.title.trim().toLocaleLowerCase(),
    proposedChange: suggestion.proposedChange.trim().toLocaleLowerCase(),
  })).digest("hex");
}

export function createQualityIntelligenceService(options: {
  repository: QualityIntelligenceRepository;
  reportStore: QualityReportStore;
  ollama: OllamaClient | null;
}) {
  function resolveItem(itemKey: string): QualityAuditItem {
    const item = options.reportStore.findById(itemKey);
    if (!item) throw new Error("Quality audit item not found");
    return item;
  }

  async function configuration() {
    return options.ollama
      ? options.ollama.status()
      : { configured: false, reachable: false, model: null, modelAvailable: false, error: "OLLAMA_URL is niet ingesteld" };
  }

  function corpusSnapshot() {
    const corpus = options.repository.getCorpusData();
    const cohorts = groupOutcomes(corpus.outcomes);
    const fingerprint = createHash("sha256").update(JSON.stringify({ counts: corpus.counts, cohorts })).digest("hex");
    const stored = options.repository.getCorpusAnalysis(fingerprint);
    const reviews = new Map(options.repository.listRecommendationReviews().map((review) => [review.recommendationKey, review]));
    const analysis = stored ? {
      ...stored,
      suggestions: stored.suggestions.map((suggestion) => {
        const key = recommendationKey(suggestion);
        return { ...suggestion, key, review: reviews.get(key) ?? null };
      }),
    } : null;
    return { corpus, cohorts, fingerprint, analysis };
  }

  const transport = options.ollama?.delivery;
  const delivery = transport && createQualityDelivery(options.repository.deliveryDatabase, transport, (row, content) => {
    if (row.target === "corpus") {
      const current = corpusSnapshot();
      if (current.fingerprint !== row.fingerprint) return false;
      options.repository.saveCorpusAnalysis({
        fingerprint: row.fingerprint, model: row.model, sampleCount: current.corpus.outcomes.length,
        analysis: corpusAnalysisSchema.parse(JSON.parse(content)),
      });
    } else {
      const itemKey = row.target.slice(5);
      const item = options.reportStore.findById(itemKey);
      if (!item) throw new Error("Quality report not loaded");
      if (itemFingerprint(item) !== row.fingerprint) return false;
      const baseline = deterministicAnalysis(item);
      const analysis = itemAnalysisSchema.parse(JSON.parse(content));
      options.repository.saveReport({
        itemKey, path: item.path, inputHash: row.fingerprint, model: row.model, schemaVersion: SCHEMA_VERSION,
        analysis: !baseline.worthTranscoding && analysis.worthTranscoding ? baseline : analysis,
      });
    }
    return true;
  });

  return {
    recover: () => delivery?.recover() ?? Promise.resolve(),
    async getItemReport(itemKey: string) {
      const item = resolveItem(itemKey);
      const inputHash = itemFingerprint(item);
      const stored = options.repository.getReport(itemKey);
      return {
        itemKey,
        advisoryOnly: true,
        deterministic: deterministicAnalysis(item),
        ai: stored && stored.inputHash === inputHash ? stored : null,
        aiStale: Boolean(stored && stored.inputHash !== inputHash),
        ollama: await configuration(),
      };
    },
    async analyzeItem(itemKey: string) {
      if (!options.ollama) throw new Error("Ollama is niet geconfigureerd");
      const status = await options.ollama.status();
      if (!status.reachable || !status.modelAvailable) throw new Error(status.error || `Ollama-model ${options.ollama.model} is niet beschikbaar`);
      const item = resolveItem(itemKey);
      const baseline = deterministicAnalysis(item);
      const prompt = buildItemPrompt(item, baseline, options.repository.getCorpusData());
      if (delivery && transport) {
        await delivery.submit("item:" + itemKey, itemFingerprint(item), transport.item(prompt));
        return this.getItemReport(itemKey);
      }
      const analysis = await options.ollama.analyzeItem(prompt);
      const safeAnalysis: OllamaItemAnalysis = !baseline.worthTranscoding && analysis.worthTranscoding
        ? baseline
        : analysis;
      options.repository.saveReport({ itemKey, path: item.path, inputHash: itemFingerprint(item), model: options.ollama.model, schemaVersion: SCHEMA_VERSION, analysis: safeAnalysis });
      return this.getItemReport(itemKey);
    },
    async saveFeedback(itemKey: string, feedback: OperatorFeedback) {
      resolveItem(itemKey);
      const saved = options.repository.saveFeedback(itemKey, feedback);
      if (!saved) throw new Error("Genereer eerst een Ollama-rapport");
      return this.getItemReport(itemKey);
    },
    async getCorpusReport() {
      const { corpus, cohorts, fingerprint, analysis } = corpusSnapshot();
      return {
        counts: corpus.counts,
        cohorts,
        fingerprint,
        analysis,
        ollama: await configuration(),
        safety: "Voorstellen wijzigen nooit automatisch Tdarr, CQ, VMAF/XPSNR-drempels of bronbeleid.",
      };
    },
    async analyzeCorpus() {
      if (!options.ollama) throw new Error("Ollama is niet geconfigureerd");
      const status = await options.ollama.status();
      if (!status.reachable || !status.modelAvailable) throw new Error(status.error || `Ollama-model ${options.ollama.model} is niet beschikbaar`);
      const corpus = options.repository.getCorpusData();
      const cohorts = groupOutcomes(corpus.outcomes);
      const fingerprint = createHash("sha256").update(JSON.stringify({ counts: corpus.counts, cohorts })).digest("hex");
      const prompt = `Analyseer deze geaggregeerde bibliotheekresultaten en stel maximaal zes veilige verbeteringen voor. Een voorstel moet duidelijk zeggen welk bewijs het gebruikt. Doe geen voorstel op basis van minder voorbeelden dan minimumSampleSize. Wijzig niets automatisch; elk voorstel vereist expliciete goedkeuring. VMAF/XPSNR en streamvalidatie blijven harde post-encode gates.\n\n${JSON.stringify({ counts: corpus.counts, cohorts }, null, 2)}`;
      if (delivery && transport) {
        await delivery.submit("corpus", fingerprint, transport.corpus(prompt, cohorts));
        return this.getCorpusReport();
      }
      const analysis = await options.ollama.analyzeCorpus(prompt, cohorts);
      options.repository.saveCorpusAnalysis({ fingerprint, model: options.ollama.corpusModel?.(cohorts) ?? options.ollama.model, sampleCount: corpus.outcomes.length, analysis });
      return this.getCorpusReport();
    },
    async getReportsModule() {
      const corpus = await this.getCorpusReport();
      const recommendations = corpus.analysis?.suggestions ?? [];
      const recentReports = options.repository.listReports(60).map((report) => ({
        itemKey: report.itemKey,
        path: report.path,
        model: report.model,
        verdict: report.analysis.verdict,
        worthTranscoding: report.analysis.worthTranscoding,
        confidence: report.analysis.confidence,
        summary: report.analysis.summary,
        generatedAt: report.generatedAt,
        updatedAt: report.updatedAt,
        feedback: report.feedback,
      }));
      const reviewHistory = options.repository.listRecommendationReviews();
      return {
        summary: {
          itemReports: corpus.counts.generated,
          feedback: corpus.counts.feedback,
          pendingRecommendations: recommendations.filter((item) => !item.review).length,
          acceptedRecommendations: reviewHistory.filter((item) => item.decision === "accepted").length,
          rejectedRecommendations: reviewHistory.filter((item) => item.decision === "rejected").length,
        },
        recommendations,
        reviewHistory,
        recentReports,
        model: corpus.ollama.model,
        ollama: corpus.ollama,
        safety: corpus.safety,
      };
    },
    async reviewRecommendation(recommendationKeyValue: string, input: { decision: RecommendationDecision | "pending"; note?: string }) {
      const snapshot = corpusSnapshot();
      const suggestion = snapshot.analysis?.suggestions.find((item) => item.key === recommendationKeyValue);
      if (!suggestion) throw new Error("Dit voorstel hoort niet bij de actuele bibliotheekanalyse");
      if (input.decision === "pending") {
        options.repository.deleteRecommendationReview(recommendationKeyValue);
      } else {
        options.repository.saveRecommendationReview({
          recommendationKey: recommendationKeyValue,
          fingerprint: snapshot.fingerprint,
          category: suggestion.category,
          title: suggestion.title,
          proposedChange: suggestion.proposedChange,
          decision: input.decision,
          note: input.note?.trim() ?? "",
        });
      }
      return this.getReportsModule();
    },
  };
}

export type QualityIntelligenceService = ReturnType<typeof createQualityIntelligenceService>;
