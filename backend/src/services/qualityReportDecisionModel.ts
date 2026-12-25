// Pure decision model for quality-audit items: normalisation of raw report rows,
// decisions, dispositions and counters. No I/O; the store owns loading and caching.
import { createHash } from "node:crypto";
import { classifyPlaybackCompatibility, type PlaybackCompatibility } from "../domain/playbackCompatibility";
import { classifyPreservation, PRESERVATION_VERDICT } from "../domain/preservation";
import { normalizeVolatileProbeText } from "../domain/volatileProbeText";
import type { QualityProcessingOutcome } from "../repositories/qualityControlRepository";
import type { QualityPriorityLabel, QualityWorkflowLane, QualityCollectionKind, MediaDecisionCode, SourceDispositionCode, CodecDispositionCode, Av1HealthStatus, QualityEvidenceKind, Av1Health, QualityDisposition, MediaDecision, QualityAuditItem } from "./qualityReportStore";

export function playbackCounts(): Record<PlaybackCompatibility["status"], number> {
  return { "dolby-vision-only": 0, "hdr10-base": 0, review: 0, "not-assessed": 0, "not-dolby-vision": 0 };
}

export type RawQualityItem = Record<string, unknown>;

export const PRIORITY_LABELS = new Set<QualityPriorityLabel>(["GEEN", "LAAG", "MIDDEL", "HOOG", "ZEER HOOG", "KRITIEK"]);
export const DECISION_META: Record<MediaDecisionCode, Omit<MediaDecision, "summary"> & { summary: string }> = {
  "replace-source": { code: "replace-source", label: "Bron vervangen verplicht", summary: "De huidige bron is te onzeker of te zwak voor nog een lossy omzetting.", nextAction: "Zoek eerst een aantoonbaar betere bron", tone: "danger" },
  "source-upgrade-optional": { code: "source-upgrade-optional", label: "Bronupgrade aanbevolen", summary: "De huidige encode blijft bruikbaar, maar een betere oorspronkelijke bron is waarschijnlijk een sterkere AV1-basis.", nextAction: "Zoek een betere originele bron; behoud dit bestand tot die is gevonden", tone: "warning" },
  "ready-for-av1": { code: "ready-for-av1", label: "Klaar voor automatische Tdarr-analyse", summary: "De broncontrole blokkeert niet; de automatische werkvoorraad mag kwaliteit en verwachte besparing laten meten.", nextAction: "Wordt automatisch aangeboden zodra de Tdarr-buffer ruimte heeft", tone: "ready" },
  processing: { code: "processing", label: "Tdarr analyseert", summary: "Deze bron is aangeboden en wordt momenteel door de adaptieve flow onderzocht of verwerkt.", nextAction: "Wacht op het encodebesluit en de kwaliteitscontrole", tone: "active" },
  retained: { code: "retained", label: "Optimaal behouden", summary: "De huidige encode of beschermde HDR-versie is de beste veilige uitkomst binnen de ingestelde kwaliteitsgrenzen.", nextAction: "Geen actie nodig", tone: "calm" },
  "av1-verified": { code: "av1-verified", label: "AV1 geverifieerd", summary: "De AV1-output heeft objectieve kwaliteits- en streamcontrole doorstaan.", nextAction: "Geen actie nodig", tone: "verified" },
  "verification-pending": { code: "verification-pending", label: "Wacht op QC", summary: "De verwerking is afgerond, maar het volledige objectieve bewijs is nog niet compleet.", nextAction: "Kwaliteitsrapportage laten afronden", tone: "active" },
  "manual-review": { code: "manual-review", label: "Handmatig controleren", summary: "Een analyse-, encoder- of kwaliteitsprobleem verhindert een automatisch besluit.", nextAction: "Bekijk het bewijs voordat je opnieuw verwerkt", tone: "review" },
  "av1-present": { code: "av1-present", label: "AV1 aanwezig", summary: "Het bestand is al AV1; er is geen nieuw bronalarm of verwerkingsbesluit.", nextAction: "Alleen opnieuw bekijken bij nieuwe QC-signalen", tone: "calm" },
};

export function toStringValue(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

export function toFiniteNumber(value: unknown, fallback = 0): number {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : fallback;
}

export function toNullableNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  const number = toFiniteNumber(value, Number.NaN);
  return Number.isFinite(number) ? number : null;
}

export function toStringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(toStringValue).map((item) => item.trim()).filter(Boolean);
  const text = toStringValue(value).trim();
  return text ? text.split(/\s*;\s*/).filter(Boolean) : [];
}

export function legacyAv1Health(blockMean: number | null, blurMean: number | null, deepAnalyzed: boolean): { status: Av1HealthStatus; risk: number; reasons: string[] } {
  if (!deepAnalyzed || (blockMean === null && blurMean === null)) return { status: "not-assessed", risk: 10, reasons: ["Nog geen bruikbare beeldsteekproeven beschikbaar"] };
  const blockStrong = blockMean !== null && blockMean >= 1.18;
  const blurStrong = blurMean !== null && blurMean >= 18;
  const blockModerate = blockMean !== null && blockMean >= 1.10;
  const blurModerate = blurMean !== null && blurMean >= 13;
  const reasons = [
    ...(blockStrong ? ["Legacy-steekproeven tonen een sterke aanwijzing voor blokvorming"] : blockModerate ? ["Legacy-steekproeven tonen mogelijk wat blokvorming"] : []),
    ...(blurStrong ? ["Legacy-steekproeven zijn opvallend zacht; de inhoud kan dit mee verklaren"] : blurModerate ? ["Legacy-steekproeven lijken mogelijk wat zacht"] : []),
  ];
  if (blockStrong && blurStrong) return { status: "probable-loss", risk: 80, reasons: [...reasons, "Meerdere onafhankelijke legacy-signalen vragen controle"] };
  if (blockStrong || blurStrong || (blockModerate && blurModerate)) return { status: "inspect", risk: 55, reasons: [...reasons, "Controleer enkele moeilijke scènes; zonder bron blijft dit indicatief"] };
  return { status: "no-anomalies", risk: 5, reasons: ["In de beschikbare legacy-steekproeven zijn geen opvallende afwijkingen gevonden"] };
}

export function toPriorityLabel(value: unknown): QualityPriorityLabel {
  const label = toStringValue(value).toUpperCase() as QualityPriorityLabel;
  return PRIORITY_LABELS.has(label) ? label : "GEEN";
}

export function createItemId(path: string): string {
  return createHash("sha256").update(path).digest("hex").slice(0, 20);
}

export function collectionIdentity(path: string, name: string): { id: string; kind: QualityCollectionKind; title: string; subtitle: string } {
  const normalized = path.replaceAll("\\", "/");
  const segments = normalized.split("/").filter(Boolean);
  const lower = segments.map((segment) => segment.toLocaleLowerCase());
  const seriesIndex = lower.findIndex((segment) => ["series", "tv", "shows", "tv shows"].includes(segment));
  const movieIndex = lower.findIndex((segment) => ["films", "film", "movies", "movie"].includes(segment));
  if (seriesIndex >= 0 && segments[seriesIndex + 1]) {
    const title = segments[seriesIndex + 1]!;
    const tail = segments.slice(seriesIndex + 2).join("/");
    const seasonMatch = tail.match(/(?:season[ ._-]*|\bS)(\d{1,3})(?:\b|E\d)/i) ?? name.match(/\bS(\d{1,3})E\d/i);
    const season = seasonMatch ? Number(seasonMatch[1]) : null;
    const subtitle = season == null ? "Serie · seizoen niet herkend" : `Serie · seizoen ${season}`;
    const key = `series:${title.toLocaleLowerCase()}:${season ?? "unknown"}`;
    return { id: createHash("sha256").update(key).digest("hex").slice(0, 16), kind: season == null ? "series" : "series-season", title, subtitle };
  }
  if (movieIndex >= 0) {
    const title = segments[movieIndex + 1] || name.replace(/\.[^.]+$/, "");
    const key = `movie:${title.toLocaleLowerCase()}`;
    return { id: createHash("sha256").update(key).digest("hex").slice(0, 16), kind: "movie", title, subtitle: "Film" };
  }
  const title = segments.at(-2) || name.replace(/\.[^.]+$/, "") || "Overige media";
  return { id: createHash("sha256").update(`folder:${title.toLocaleLowerCase()}`).digest("hex").slice(0, 16), kind: "folder", title, subtitle: "Mediamap" };
}

export function decisionWorkflow(code: MediaDecisionCode): QualityWorkflowLane {
  if (code === "replace-source" || code === "source-upgrade-optional") return "replace";
  if (code === "manual-review") return "review";
  if (code === "ready-for-av1" || code === "processing" || code === "verification-pending") return "convert";
  return "keep";
}

export function mediaDecision(item: Pick<QualityAuditItem, "playbackCompatibility" | "av1Health" | "codec" | "probeError" | "redownloadPriority" | "recommendation" | "sourceTier" | "sourceConfidence">, outcome: QualityProcessingOutcome | null): MediaDecision {
  const playback = item.playbackCompatibility;
  if (playback?.status === "dolby-vision-only") return { code: "replace-source", label: playback.label, summary: playback.summary, nextAction: "Zoek een HDR10(+)- of SDR-versie voor jouw apparaten", tone: "danger" };
  if (playback?.status === "review") return { ...DECISION_META["manual-review"], summary: playback.summary, nextAction: "Controleer Dolby Vision-profiel en HDR10-basislaag" };
  let code: MediaDecisionCode;
  if (item.probeError || item.codec.toLocaleLowerCase() === "unknown") code = "manual-review";
  else if (outcome?.status === "processing") code = "processing";
  else if (outcome?.status === "failed") code = "manual-review";
  else if (outcome?.status === "preserved") {
    const disposition = classifyPreservation({
      reason: outcome.preservationReason ?? null,
      qualityThresholdUnmet: outcome.failureCode === "quality-limit-exhausted",
      priority: item.redownloadPriority,
      confidence: item.sourceConfidence,
      sourceTier: item.sourceTier,
      recommendation: item.recommendation,
      probeError: item.probeError,
    });
    code = PRESERVATION_VERDICT[disposition.code].decision;
  } else if (outcome?.status === "verified") code = "av1-verified";
  else if (outcome?.status === "verification-pending") code = "verification-pending";
  // After the outcome of a run: that was measured on the file itself and does not lean on its metadata.
  else if (item.sourceConfidence === "low") code = "manual-review";
  else if (item.codec.toLocaleLowerCase() === "av1" && item.av1Health.status === "probable-loss") code = "replace-source";
  else if (item.codec.toLocaleLowerCase() === "av1" && item.av1Health.status === "technical-failure") code = "manual-review";
  // Before the suspect samples: those alone make an upgrade optional, but never soften a source risk of 60 or more.
  else if (item.redownloadPriority >= 60) code = "replace-source";
  else if (item.codec.toLocaleLowerCase() === "av1" && item.av1Health.status === "inspect") code = "source-upgrade-optional";
  else if (item.codec.toLocaleLowerCase() === "av1") code = item.redownloadPriority >= 40 ? "source-upgrade-optional" : "av1-present";
  else if (item.redownloadPriority >= 50) code = "manual-review";
  else code = "ready-for-av1";
  if (code === "replace-source" && item.codec.toLocaleLowerCase() === "av1") {
    return {
      ...DECISION_META[code],
      label: "Betere AV1-versie zoeken",
      summary: "Dit bestand is al AV1 en wordt niet opnieuw geconverteerd. De bronanalyse signaleert wel dat deze specifieke AV1-versie waarschijnlijk te zwak of te sterk gecomprimeerd is.",
      nextAction: "Behoud dit bestand en zoek een aantoonbaar betere bron voor een nieuwe AV1-versie",
    };
  }
  return DECISION_META[code];
}

export const SOURCE_DISPOSITION_META: Record<SourceDispositionCode, QualityDisposition<SourceDispositionCode>> = {
  accepted: { code: "accepted", label: "Bron aanvaard", summary: "Geen bronalarm dat verwerking blokkeert.", tone: "calm" },
  "upgrade-optional": { code: "upgrade-optional", label: "Bronupgrade aanbevolen", summary: "De huidige bron blijft bruikbaar, maar een betere release geeft waarschijnlijk een sterkere AV1-basis.", tone: "warning" },
  "replace-required": { code: "replace-required", label: "Bron vervangen verplicht", summary: "Nog een lossy omzetting is vanuit deze bron niet verantwoord.", tone: "danger" },
  invalid: { code: "invalid", label: "Bronanalyse mislukt", summary: "Technische brongegevens ontbreken of zijn ongeldig.", tone: "review" },
};

export const CODEC_DISPOSITION_META: Record<CodecDispositionCode, QualityDisposition<CodecDispositionCode>> = {
  "already-av1": { code: "already-av1", label: "AV1 aanwezig", summary: "Geen codecconversie nodig.", tone: "calm" },
  "ready-for-av1": { code: "ready-for-av1", label: "Klaar voor AV1-analyse", summary: "Tdarr mag de encode en verwachte winst automatisch beoordelen.", tone: "ready" },
  processing: { code: "processing", label: "Tdarr is bezig", summary: "Analyse of verwerking loopt.", tone: "active" },
  "verification-pending": { code: "verification-pending", label: "Wacht op kwaliteitscontrole", summary: "De output wacht op objectief bewijs.", tone: "active" },
  verified: { code: "verified", label: "AV1 geverifieerd", summary: "Encode en streamcontrole zijn geslaagd.", tone: "verified" },
  preserved: { code: "preserved", label: "Huidige codec behouden", summary: "Een nieuwe AV1-encode bood onvoldoende veilige winst.", tone: "calm" },
  blocked: { code: "blocked", label: "Codecactie geblokkeerd", summary: "Eerst een bron- of technisch probleem oplossen.", tone: "review" },
};

export function sourceDisposition(
  item: Pick<QualityAuditItem, "playbackCompatibility" | "codec" | "probeError" | "redownloadPriority" | "recommendation" | "sourceConfidence" | "sourceTier">,
  decision: MediaDecision,
  outcome: QualityProcessingOutcome | null,
): QualityDisposition<SourceDispositionCode> {
  const playback = item.playbackCompatibility;
  if (playback?.status === "dolby-vision-only") return { ...SOURCE_DISPOSITION_META["replace-required"], label: playback.label, summary: playback.summary, reasonCode: "playback-dolby-vision-only", reasonLabel: "Niet compatibel: Dolby Vision zonder HDR10-fallback" };
  if (playback?.status === "review") return { ...SOURCE_DISPOSITION_META.invalid, label: "Afspelen controleren", summary: playback.summary, reasonCode: "playback-hdr10-fallback-unconfirmed", reasonLabel: "HDR10-fallback nog niet bevestigd" };
  if (item.probeError) return { ...SOURCE_DISPOSITION_META.invalid, reasonCode: "source-analysis-error", reasonLabel: "De technische bronanalyse bevat een fout" };
  if (item.codec.toLocaleLowerCase() === "unknown") return { ...SOURCE_DISPOSITION_META.invalid, reasonCode: "codec-unknown", reasonLabel: "De broncodec kon niet betrouwbaar worden bepaald" };
  if (outcome?.status === "preserved") {
    const classification = classifyPreservation({
      reason: outcome.preservationReason ?? null,
      qualityThresholdUnmet: outcome.failureCode === "quality-limit-exhausted",
      priority: item.redownloadPriority,
      confidence: item.sourceConfidence,
      sourceTier: item.sourceTier,
      recommendation: item.recommendation,
      probeError: item.probeError,
    });
    return { ...SOURCE_DISPOSITION_META[PRESERVATION_VERDICT[classification.code].source], reasonCode: classification.reasonCode, reasonLabel: classification.reasonLabel };
  }
  // The score below judges the bitrate of the output. This output was measured against its own source, and that source was admitted.
  if (decision.code === "av1-verified") return { ...SOURCE_DISPOSITION_META.accepted, reasonCode: "conversion-verified", reasonLabel: "De omzetting is gemeten tegen de eigen bron en haalde het kwaliteitsdoel" };
  if (item.sourceConfidence === "low") return { ...SOURCE_DISPOSITION_META.invalid, reasonCode: "source-evidence-incomplete", reasonLabel: "Essentiële bronmetadata of betrouwbare metingen ontbreken" };
  if (item.redownloadPriority >= 60) {
    const reason = { reasonCode: "source-risk-60-plus", reasonLabel: `Bronrisico ${item.redownloadPriority}/100 overschrijdt de vervangingsgrens 60` };
    if (item.codec.toLocaleLowerCase() === "av1") {
      return {
        ...SOURCE_DISPOSITION_META["replace-required"],
        ...reason,
        label: "AV1-versie vanuit betere bron nodig",
        summary: "Geen codecconversie nodig. De kwaliteitssignalen maken het wel zinvol om deze AV1-versie later vanuit een aantoonbaar betere bron opnieuw op te bouwen.",
      };
    }
    return { ...SOURCE_DISPOSITION_META["replace-required"], ...reason };
  }
  if (decision.code === "replace-source") return { ...SOURCE_DISPOSITION_META["replace-required"], reasonCode: "source-replacement-signal", reasonLabel: "De deterministische broncontrole blokkeert een extra lossy encode" };
  if (item.redownloadPriority < 40 && decision.code === "source-upgrade-optional") return { ...SOURCE_DISPOSITION_META["upgrade-optional"], reasonCode: "av1-samples-suspect", reasonLabel: "Beeldsteekproeven tonen mogelijk blokvorming of zachtheid" };
  if (item.redownloadPriority >= 40) return { ...SOURCE_DISPOSITION_META["upgrade-optional"], reasonCode: "source-risk-40-59", reasonLabel: `Bronrisico ${item.redownloadPriority}/100 ligt in de optionele upgradezone 40–59` };
  return { ...SOURCE_DISPOSITION_META.accepted, reasonCode: "no-source-alarm", reasonLabel: `Bronrisico ${item.redownloadPriority}/100, voldoende bronzekerheid en geen blokkerend signaal` };
}

export function codecDisposition(item: Pick<QualityAuditItem, "codec">, decision: MediaDecision, outcome: QualityProcessingOutcome | null): QualityDisposition<CodecDispositionCode> {
  if (decision.code === "processing") return CODEC_DISPOSITION_META.processing;
  if (decision.code === "verification-pending") return CODEC_DISPOSITION_META["verification-pending"];
  if (decision.code === "av1-verified") return CODEC_DISPOSITION_META.verified;
  if (decision.code === "retained") return CODEC_DISPOSITION_META.preserved;
  if (decision.code === "source-upgrade-optional" && outcome?.status === "preserved") return CODEC_DISPOSITION_META.preserved;
  if (decision.code === "ready-for-av1") return CODEC_DISPOSITION_META["ready-for-av1"];
  if (item.codec.toLocaleLowerCase() === "av1") return CODEC_DISPOSITION_META["already-av1"];
  return CODEC_DISPOSITION_META.blocked;
}

export const AV1_HEALTH_COPY: Record<Av1HealthStatus, { label: string; summary: string }> = {
  "reference-verified": { label: "Geverifieerd met bron", summary: "De AV1-output doorstond een objectieve vergelijking met de oorspronkelijke bron én de streamcontrole." },
  "reference-failed": { label: "Kwaliteitscontrole mislukt", summary: "De bronvergelijking of technische streamcontrole voldeed niet aan de ingestelde veiligheidsgrens." },
  "no-anomalies": { label: "Geen afwijkingen gevonden", summary: "De steekproeven tonen geen opvallende blokvorming of onscherpte. Zonder originele bron is dit geen kwaliteitsgarantie." },
  inspect: { label: "Visuele controle aanbevolen", summary: "Een combinatie van signalen verdient een korte menselijke controle van moeilijke scènes." },
  "probable-loss": { label: "Waarschijnlijk kwaliteitsverlies", summary: "Meerdere onafhankelijke signalen wijzen samen op mogelijk zichtbaar kwaliteitsverlies." },
  "technical-failure": { label: "Technisch probleem", summary: "Het bestand of een steekproef kon niet volledig en foutloos worden geanalyseerd." },
  "not-assessed": { label: "Nog niet diep gecontroleerd", summary: "Metadata is beschikbaar; beeldsteekproeven worden gefaseerd door de geplande auditor toegevoegd." },
  "not-av1": { label: "Niet van toepassing", summary: "Deze gezondheidscontrole is bedoeld voor bestaande AV1-bestanden." },
};
export const RAW_AV1_HEALTH_STATUSES = new Set<Av1HealthStatus>(["no-anomalies", "inspect", "probable-loss", "technical-failure", "not-assessed", "not-av1"]);

export function resolveAv1Health(item: Pick<QualityAuditItem, "codec" | "av1Health">, outcome: QualityProcessingOutcome | null): Av1Health {
  const base = item.av1Health;
  if (item.codec.toLocaleLowerCase() !== "av1") return base;
  const referenceEvidence = (outcome?.comparisonCount ?? 0) > 0 || outcome?.validationPresent === true;
  if (outcome?.status === "verified" && referenceEvidence) {
    return {
      ...base,
      status: "reference-verified",
      mode: "reference",
      ...AV1_HEALTH_COPY["reference-verified"],
      confidence: "high",
      risk: 0,
      reasons: [`${outcome.comparisonMetric?.toUpperCase() ?? "Bronvergelijking"} ${outcome.comparisonScore?.toFixed(2) ?? "geslaagd"}`, "HDR-, audio-, ondertitel- en containercontrole geslaagd"],
      metric: outcome.comparisonMetric,
      metricScore: outcome.comparisonScore,
      evidenceScope: outcome.evidenceScope,
      sampleCount: outcome.sampleCount,
      sampleDurationSeconds: outcome.sampleDurationSeconds,
      streamValidationPassed: outcome.validationPassed,
    };
  }
  if (outcome?.status === "failed" && referenceEvidence) {
    return {
      ...base,
      status: "reference-failed",
      mode: "reference",
      ...AV1_HEALTH_COPY["reference-failed"],
      confidence: "high",
      risk: 100,
      reasons: [
        ...(outcome.comparisonFailures > 0 ? ["De objectieve bronvergelijking bleef onder de kwaliteitsgrens"] : []),
        ...(outcome.validationPassed === false ? ["Minstens één stream- of HDR-integriteitscontrole faalde"] : []),
      ],
      metric: outcome.comparisonMetric,
      metricScore: outcome.comparisonScore,
      evidenceScope: outcome.evidenceScope,
      sampleCount: outcome.sampleCount,
      sampleDurationSeconds: outcome.sampleDurationSeconds,
      streamValidationPassed: outcome.validationPassed,
    };
  }
  return base;
}

export function applyDecision(item: Omit<QualityAuditItem, "decision" | "sourceDisposition" | "codecDisposition" | "evidence"> | QualityAuditItem, outcome: QualityProcessingOutcome | null): QualityAuditItem {
  const decision = mediaDecision(item, outcome);
  const av1Health = resolveAv1Health(item, outcome);
  const evidence: QualityAuditItem["evidence"] = outcome?.status === "verified"
    ? { kind: "reference-verified", label: "VMAF + streamcontrole", summary: "Deze huidige AV1-generatie is objectief met de bron vergeleken en technisch gevalideerd." }
    : outcome?.status === "preserved"
      ? { kind: "measured-retain", label: "Bewust behouden na meting", summary: "Tdarr heeft de bron beoordeeld en besloot dat een nieuwe encode geen verantwoorde kwaliteits-/ruimtewinst bood." }
      : item.codec.toLocaleLowerCase() === "av1" && av1Health.mode === "no-reference"
        ? { kind: "indicative-checked", label: "Indicatief beeld gecontroleerd", summary: "Beeldsignalen zijn onderzocht, maar de oorspronkelijke bron ontbreekt voor een objectieve vergelijking." }
        : item.codec.toLocaleLowerCase() === "av1"
          ? { kind: "legacy-unverified", label: "Historische AV1 zonder bronbewijs", summary: "Dit AV1-bestand is bruikbaar, maar heeft nog geen platform-VMAF tegen de oorspronkelijke bron." }
          : { kind: "other", label: "Bronbeoordeling", summary: "Dit bestand bevindt zich nog vóór een definitief AV1-kwaliteitsbewijs." };
  return {
    ...item,
    decision,
    preservationReason: outcome?.status === "preserved" ? outcome.preservationReason : null,
    preservationDetail: outcome?.status === "preserved" ? outcome.preservationDetail : null,
    preservationEvidence: outcome?.status === "preserved" ? outcome.preservationEvidence : null,
    sourceDisposition: sourceDisposition(item, decision, outcome),
    codecDisposition: codecDisposition(item, decision, outcome),
    av1Health,
    evidence,
    workflowLane: decisionWorkflow(decision.code),
  };
}

export function normalizeItem(raw: RawQualityItem): QualityAuditItem | null {
  const path = toStringValue(raw.path).trim();
  if (!path) return null;

  const redownloadPriority = Math.max(0, Math.min(100, toFiniteNumber(raw.redownload_priority)));
  const probeError = normalizeVolatileProbeText(toStringValue(raw.probe_error));
  const codec = toStringValue(raw.codec) || "unknown";
  const deepAnalyzed = raw.deep_analyzed === true;
  const rawSourceConfidence = toStringValue(raw.source_confidence).toLocaleLowerCase();
  const evidenceInvalid = Boolean(probeError) || codec.toLocaleLowerCase() === "unknown";
  const sourceConfidence: QualityAuditItem["sourceConfidence"] = ["high", "medium", "low"].includes(rawSourceConfidence)
    ? rawSourceConfidence as QualityAuditItem["sourceConfidence"]
    : evidenceInvalid
    ? "low"
    : deepAnalyzed && (toNullableNumber(raw.block_mean) !== null || toNullableNumber(raw.blur_mean) !== null)
      ? "high"
      : "medium";
  const workflowLane: QualityWorkflowLane = "review";
  const name = toStringValue(raw.name) || path.split(/[\\/]/).pop() || path;
  const collection = collectionIdentity(path, name);
  const rawHealthStatus = toStringValue(raw.av1_health_status) as Av1HealthStatus;
  const blockMean = toNullableNumber(raw.block_mean);
  const blurMean = toNullableNumber(raw.blur_mean);
  const legacyHealth = legacyAv1Health(blockMean, blurMean, deepAnalyzed);
  const healthStatus: Av1HealthStatus = codec.toLocaleLowerCase() !== "av1" ? "not-av1" : RAW_AV1_HEALTH_STATUSES.has(rawHealthStatus) ? rawHealthStatus : legacyHealth.status;
  const rawHealthReasons = toStringList(raw.av1_health_reasons);
  const healthCopy = AV1_HEALTH_COPY[healthStatus];
  const rawHealthConfidence = toStringValue(raw.av1_health_confidence);
  const healthConfidence: Av1Health["confidence"] = ["none", "low", "medium", "high"].includes(rawHealthConfidence)
    ? rawHealthConfidence as Av1Health["confidence"]
    : healthStatus === "not-av1" ? "none" : healthStatus === "not-assessed" ? "low" : healthStatus === "technical-failure" || healthStatus === "probable-loss" ? "high" : "medium";
  const item: Omit<QualityAuditItem, "decision" | "sourceDisposition" | "codecDisposition" | "evidence"> = {
    id: createItemId(path),
    auditVersion: toStringValue(raw.audit_version),
    path,
    name,
    sizeBytes: Math.max(0, toFiniteNumber(raw.size_bytes)),
    mtimeNs: raw.mtime_ns == null || raw.mtime_ns === "" ? null : toStringValue(raw.mtime_ns),
    sourceFingerprint: toStringValue(raw.source_fingerprint) || null,
    durationSeconds: Math.max(0, toFiniteNumber(raw.duration_seconds)),
    codec,
    profile: toStringValue(raw.profile),
    width: Math.max(0, toFiniteNumber(raw.width)),
    height: Math.max(0, toFiniteNumber(raw.height)),
    fps: Math.max(0, toFiniteNumber(raw.fps)),
    bitDepth: Math.max(0, toFiniteNumber(raw.bit_depth)),
    hdrType: toStringValue(raw.hdr_type) || "Onbekend",
    playbackCompatibility: classifyPlaybackCompatibility(raw),
    videoBitrateBps: Math.max(0, toFiniteNumber(raw.video_bitrate_bps)),
    equivalentH264Bppf: Math.max(0, toFiniteNumber(raw.equivalent_h264_bppf)),
    sourceTier: toStringValue(raw.source_tier) || "Onbekend",
    audioCodecs: toStringValue(raw.audio_codecs),
    maxAudioChannels: Math.max(0, toFiniteNumber(raw.max_audio_channels)),
    subtitleStreams: Math.max(0, toFiniteNumber(raw.subtitle_streams)),
    deepAnalyzed,
    blockMean,
    blurMean,
    qualityScore: Math.max(0, Math.min(100, toFiniteNumber(raw.quality_score))),
    redownloadPriority,
    priorityLabel: toPriorityLabel(raw.priority_label),
    sourceConfidence,
    recommendation: toStringValue(raw.recommendation),
    reasons: normalizeVolatileProbeText(toStringValue(raw.reasons)),
    probeError,
    preservationReason: null,
    preservationDetail: null,
    preservationEvidence: null,
    workflowLane,
    collectionId: collection.id,
    collectionKind: collection.kind,
    collectionTitle: collection.title,
    collectionSubtitle: collection.subtitle,
    av1Health: {
      status: healthStatus,
      mode: healthStatus === "not-av1" ? "not-applicable" : healthStatus === "not-assessed" ? "metadata" : "no-reference",
      ...healthCopy,
      confidence: healthConfidence,
      risk: Math.max(0, Math.min(100, toFiniteNumber(raw.av1_health_risk, healthStatus === "not-av1" ? 0 : legacyHealth.risk))),
      reasons: rawHealthReasons.length > 0 ? rawHealthReasons : healthStatus === "not-av1" ? [] : legacyHealth.reasons,
      cohort: toStringValue(raw.av1_health_cohort) || null,
      cohortSize: Math.max(0, toFiniteNumber(raw.av1_cohort_size)),
      densityPercentile: toNullableNumber(raw.av1_density_percentile),
      metric: null,
      metricScore: null,
      evidenceScope: null,
      sampleCount: null,
      sampleDurationSeconds: null,
      streamValidationPassed: null,
    },
  };
  return applyDecision(item, null);
}

export function decisionCounts(): Record<MediaDecisionCode, number> {
  return {
    "replace-source": 0,
    "source-upgrade-optional": 0,
    "ready-for-av1": 0,
    processing: 0,
    retained: 0,
    "av1-verified": 0,
    "verification-pending": 0,
    "manual-review": 0,
    "av1-present": 0,
  };
}

export function sourceDispositionCounts(): Record<SourceDispositionCode, number> {
  return { accepted: 0, "upgrade-optional": 0, "replace-required": 0, invalid: 0 };
}

export function codecDispositionCounts(): Record<CodecDispositionCode, number> {
  return { "already-av1": 0, "ready-for-av1": 0, processing: 0, "verification-pending": 0, verified: 0, preserved: 0, blocked: 0 };
}

export function av1HealthCounts(): Record<Av1HealthStatus, number> {
  return { "reference-verified": 0, "reference-failed": 0, "no-anomalies": 0, inspect: 0, "probable-loss": 0, "technical-failure": 0, "not-assessed": 0, "not-av1": 0 };
}

export function evidenceCounts(): Record<QualityEvidenceKind, number> {
  return { "reference-verified": 0, "measured-retain": 0, "indicative-checked": 0, "legacy-unverified": 0, other: 0 };
}

export function pathKey(path: string): string {
  return path.replaceAll("\\", "/").replace(/\/+$/, "").toLocaleLowerCase();
}
