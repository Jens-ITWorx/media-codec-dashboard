export const PRESERVATION_REASON_CODES = [
  "quality-size-tradeoff",
  "dynamic-hdr-protected",
  "ambiguous-hdr-metadata",
  "legacy-unspecified",
] as const;

export type PreservationReasonCode = typeof PRESERVATION_REASON_CODES[number];
export type PreservationDispositionCode = "optimal-retain" | "upgrade-recommended" | "replace-required" | "manual-review";

export type PreservationObservation = {
  cq: number;
  score: number;
  predictedSourcePercent: number;
};

export type PreservationEvidence = {
  provenance: "tdarr-flow" | "tdarr-job-report";
  quality: "exact" | "partial";
  decision?: "actual-output-size-limit";
  sourceSizeBytes?: number;
  outputSizeBytes?: number | null;
  outputSourcePercent?: number | null;
  tdarrJobId?: string | null;
  metric?: "vmaf" | "xpsnr" | null;
  threshold?: number | null;
  cqMin?: number | null;
  cqMax?: number | null;
  maximumSourcePercent?: number | null;
  sampleCount?: number | null;
  sampleDurationSeconds?: number | null;
  observations?: PreservationObservation[];
};

export function parsePreservationEvidence(value: string | null): PreservationEvidence | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as PreservationEvidence;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export type PreservationDisposition = {
  code: PreservationDispositionCode;
  label: string;
  summary: string;
  nextAction: string;
  reasonCode: string;
  reasonLabel: string;
};

export const PRESERVATION_REASON_LABELS: Record<PreservationReasonCode, string> = {
  "quality-size-tradeoff": "Kwaliteits- of ruimtebesparingsgrens niet haalbaar",
  "dynamic-hdr-protected": "Dynamische HDR-metadata is beschermd",
  "ambiguous-hdr-metadata": "HDR-metadata is niet eenduidig",
  "legacy-unspecified": "Historisch resultaat zonder exacte redencode",
};

export function preservationMessage(reason: PreservationReasonCode, detail?: string | null): string {
  const explanation = detail?.trim() || PRESERVATION_REASON_LABELS[reason];
  return `Bewust behouden: ${explanation}. Het originele bestand is niet vervangen.`;
}

/** What each verdict on a kept file means as a decision and as a judgement of its source: one table for the report and the workspace. */
export const PRESERVATION_VERDICT = {
  "optimal-retain": { decision: "retained", source: "accepted" },
  "upgrade-recommended": { decision: "source-upgrade-optional", source: "upgrade-optional" },
  "replace-required": { decision: "replace-source", source: "replace-required" },
  "manual-review": { decision: "manual-review", source: "invalid" },
} as const satisfies Record<PreservationDispositionCode, { decision: string; source: string }>;

const SOURCE_TIER_UPGRADE_SIGNAL = /hdtv|webrip|dvd|onbekend|unknown|lossy|re-encode|reencode/;

export function classifyPreservation(input: {
  reason: PreservationReasonCode | null;
  priority: number | null;
  confidence: "high" | "medium" | "low" | null;
  sourceTier: string | null;
  recommendation: string | null;
  probeError?: string | null;
  qualityThresholdUnmet?: boolean;
}): PreservationDisposition {
  if (input.probeError?.trim() || input.reason === "ambiguous-hdr-metadata") {
    const probeFailed = input.probeError?.trim();
    return { code: "manual-review", label: "Handmatig controleren", summary: "De bron- of HDR-metadata is niet eenduidig genoeg voor een automatisch eindbesluit.", nextAction: "Controleer de technische brongegevens", reasonCode: probeFailed ? "source-analysis-error" : "hdr-metadata-ambiguous", reasonLabel: probeFailed ? "De technische bronanalyse bevat een fout" : "De HDR-identiteit is niet eenduidig" };
  }
  if (input.confidence === "low") {
    return { code: "manual-review", label: "Bronanalyse aanvullen", summary: "De bewijsdekking is te beperkt voor een automatisch bron- of codecbesluit.", nextAction: "Vernieuw de technische bronanalyse", reasonCode: "source-evidence-incomplete", reasonLabel: "Essentiële bronmetadata of betrouwbare metingen ontbreken" };
  }
  if ((input.priority ?? 0) >= 60) {
    return { code: "replace-required", label: "Bron vervangen verplicht", summary: "De huidige bron bevat voldoende harde kwaliteitssignalen om nog een lossy omzetting te blokkeren.", nextAction: "Zoek eerst een aantoonbaar betere bron", reasonCode: "source-risk-60-plus", reasonLabel: `De bronrisicoscore ${input.priority}/100 overschrijdt de vervangingsgrens 60` };
  }
  if (input.reason === "dynamic-hdr-protected") {
    return { code: "optimal-retain", label: "Optimaal behouden", summary: "De huidige dynamische HDR-versie is veiliger dan een omzetting die metadata kan verliezen.", nextAction: "Geen actie nodig", reasonCode: "dynamic-hdr-protected", reasonLabel: "Dolby Vision/HDR10+ blijft intact" };
  }
  if (input.qualityThresholdUnmet) {
    return { code: "upgrade-recommended", label: "Origineel behouden", summary: "Geen veilige AV1-uitvoer haalde het kwaliteitsdoel binnen de toegestane pogingen. Het originele bestand blijft bruikbaar.", nextAction: "Behoud het origineel en overweeg een aantoonbaar betere bron voor een nieuwe beoordeling", reasonCode: "quality-threshold-unmet", reasonLabel: "De begrensde kwaliteitsherpogingen haalden de minimumscore niet" };
  }
  // Recommendation is generated copy derived from the same assessment. Feeding words
  // such as "upgrade" back into classification would turn an explanation into evidence.
  const sourceTier = (input.sourceTier ?? "").toLocaleLowerCase();
  if ((input.priority ?? 0) >= 40) {
    return { code: "upgrade-recommended", label: "Bronupgrade aanbevolen", summary: "De huidige file blijft bruikbaar, maar een betere oorspronkelijke bron geeft waarschijnlijk een sterkere AV1-basis.", nextAction: "Behoud deze file tot een betere bron is gevonden", reasonCode: "source-risk-40-59", reasonLabel: `De bronrisicoscore ${input.priority}/100 ligt in de optionele upgradezone 40–59` };
  }
  if (SOURCE_TIER_UPGRADE_SIGNAL.test(sourceTier)) {
    const tier = input.sourceTier?.trim() || "Onbekend";
    return { code: "upgrade-recommended", label: "Bronupgrade aanbevolen", summary: "De huidige file blijft bruikbaar, maar een betere oorspronkelijke bron geeft waarschijnlijk een sterkere AV1-basis.", nextAction: "Behoud deze file tot een betere bron is gevonden", reasonCode: `source-tier-${tier.toLocaleLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "unknown"}`, reasonLabel: `Bronprofiel ${tier} is geen sterke oorspronkelijke encodebasis` };
  }
  return { code: "optimal-retain", label: "Optimaal behouden", summary: "Binnen de ingestelde kwaliteits- en besparingsgrenzen is de huidige file de beste veilige uitkomst.", nextAction: "Geen actie nodig", reasonCode: "no-source-alarm", reasonLabel: `Bronrisico ${input.priority ?? 0}/100, voldoende bronzekerheid en geen zwak bronprofiel` };
}
