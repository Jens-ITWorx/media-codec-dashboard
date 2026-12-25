import { formatCount } from "./formatters";
import type { Av1HealthStatus, MediaDecisionCode, QualityAuditItem, QualityCollection, QualityEvidenceKind, QualityReportFilters, QualityWorkflowLane } from "./types";

export function formatBitrate(value: number): string {
  return value > 0 ? `${(value / 1_000_000).toLocaleString("nl-BE", { maximumFractionDigits: 2 })} Mbps` : "Onbekend";
}

export const WORKFLOW_META: Record<QualityWorkflowLane, { eyebrow: string; label: string; description: string; action: string; tone: string }> = {
  replace: { eyebrow: "Bronactie", label: "Betere bron zoeken", description: "Aanbevolen upgrades en verplichte vervangingen staan hier apart gelabeld. Opnieuw encoderen kan verloren detail niet herstellen.", action: "Bronadvies opvolgen", tone: "danger" },
  convert: { eyebrow: "AV1-traject", label: "Naar AV1", description: "Bronnen die klaarstaan voor analyse, actief zijn in Tdarr of nog op de definitieve kwaliteitscontrole wachten.", action: "AV1-traject opvolgen", tone: "ready" },
  review: { eyebrow: "Twijfelgeval", label: "Handmatig beoordelen", description: "Meetresultaten zijn onvolledig of vragen menselijke controle voordat er iets verandert.", action: "Bewijs controleren", tone: "review" },
  keep: { eyebrow: "Geen actie nodig", label: "Optimaal behouden", description: "Geverifieerde AV1 en bewust behouden bestanden waarvoor de huidige uitkomst het veiligst is.", action: "Geen actie nodig", tone: "calm" },
};

export const DECISION_FILTER_META: Record<MediaDecisionCode, { label: string; description: string; tone: string; workflow: QualityWorkflowLane }> = {
  "replace-source": { label: "Bron vervangen verplicht", description: "Huidige bron blokkeert een verantwoorde nieuwe encode", tone: "danger", workflow: "replace" },
  "source-upgrade-optional": { label: "Bronupgrade aanbevolen", description: "Huidige file blijft bruikbaar tot een betere originele bron is gevonden", tone: "warning", workflow: "replace" },
  "ready-for-av1": { label: "Klaar voor automatische Tdarr-analyse", description: "Stroomt vanzelf door zodra de veilige Tdarr-buffer ruimte heeft", tone: "ready", workflow: "convert" },
  processing: { label: "Tdarr analyseert", description: "Encodebesluit of verwerking is actief", tone: "active", workflow: "convert" },
  retained: { label: "Optimaal behouden", description: "Huidige encode of HDR-versie is de veiligste uitkomst", tone: "calm", workflow: "keep" },
  "av1-verified": { label: "AV1 geverifieerd", description: "Objectieve QC en streamcontrole geslaagd", tone: "verified", workflow: "keep" },
  "verification-pending": { label: "Wacht op QC", description: "Verwerking klaar; bewijs nog niet compleet", tone: "active", workflow: "convert" },
  "manual-review": { label: "Handmatig controleren", description: "Analyse- of kwaliteitsprobleem vereist aandacht", tone: "review", workflow: "review" },
  "av1-present": { label: "AV1 aanwezig", description: "Geen nieuwe verwerking nodig", tone: "calm", workflow: "keep" },
};

export const DECISION_ORDER = Object.keys(DECISION_FILTER_META) as MediaDecisionCode[];

export const AV1_HEALTH_META: Record<Exclude<Av1HealthStatus, "not-av1">, { label: string; short: string; tone: string }> = {
  "reference-verified": { label: "Geverifieerd met bron", short: "Sterkste bewijs: bronvergelijking en streamcontrole geslaagd.", tone: "verified" },
  "reference-failed": { label: "QC mislukt", short: "Bronvergelijking of streamintegriteit bleef onder de grens.", tone: "danger" },
  "no-anomalies": { label: "Geen afwijkingen", short: "Steekproeven zonder opvallende signalen; geen kwaliteitsgarantie.", tone: "calm" },
  inspect: { label: "Beeldcontrole aanbevolen", short: "Enkele signalen verdienen een korte visuele controle.", tone: "review" },
  "probable-loss": { label: "Waarschijnlijk kwaliteitsverlies", short: "Meerdere onafhankelijke signalen komen samen.", tone: "danger" },
  "technical-failure": { label: "Technisch probleem", short: "Analyse of decodering kon niet foutloos afronden.", tone: "danger" },
  "not-assessed": { label: "Nog niet diep gecontroleerd", short: "Wordt automatisch meegenomen in een volgende gefaseerde audit.", tone: "active" },
};

export const AV1_HEALTH_ORDER = ["reference-failed", "technical-failure", "probable-loss", "inspect", "not-assessed", "no-anomalies", "reference-verified"] as const;

export const EVIDENCE_META: Record<QualityEvidenceKind, { label: string; short: string; tone: string }> = {
  "reference-verified": { label: "Objectief geverifieerd", short: "VMAF én streamcontrole op de huidige AV1-generatie", tone: "verified" },
  "measured-retain": { label: "Bewust behouden", short: "Tdarr mat de opties en vond geen veilige nettowinst", tone: "calm" },
  "indicative-checked": { label: "Indicatief gecontroleerd", short: "Blur en artefactsignalen bekeken, zonder originele bron", tone: "review" },
  "legacy-unverified": { label: "Historische AV1", short: "Nog geen platformvergelijking met de oorspronkelijke bron", tone: "active" },
  other: { label: "Overig bronbewijs", short: "Nog geen definitief AV1-eindbewijs", tone: "review" },
};

export const EVIDENCE_ORDER = ["reference-verified", "measured-retain", "indicative-checked", "legacy-unverified"] as const;

export type PilotItem = QualityCollection["pilotItems"][number];

export const COLLECTION_KIND_LABELS: Record<QualityCollection["kind"], string> = {
  "series-season": "Seizoen",
  series: "Serie",
  movie: "Film",
  folder: "Map",
};

export function densityExplanation(value: number): string {
  if (value <= 0) return "Niet betrouwbaar bepaald";
  if (value < 0.02) return "Extreem weinig beelddata; grote kans op zichtbaar kwaliteitsverlies";
  if (value < 0.03) return "Erg weinig beelddata; een betere bron is waarschijnlijk zinvol";
  if (value < 0.04) return "Weinig beelddata; controleer fijne details en donkere scènes";
  if (value < 0.055) return "Aan de krappe kant, maar inhoud en bron blijven bepalend";
  if (value < 0.075) return "Geen sterk alarm op basis van datadichtheid alleen";
  return "Ruime hoeveelheid beelddata voor resolutie en framerate";
}

export function sampleExplanation(item: QualityAuditItem): string {
  if (!item.deepAnalyzed) return "Nog geen beeldsteekproeven uitgevoerd";
  const blocking = item.blockMean == null ? "blokvorming niet bepaald" : item.blockMean >= 1.18 ? "sterke aanwijzing voor blokvorming" : item.blockMean >= 1.1 ? "mogelijke blokvorming" : "geen opvallende blokvorming";
  const blur = item.blurMean == null ? "scherpte niet bepaald" : item.blurMean >= 18 ? "beeld lijkt opvallend zacht" : item.blurMean >= 13 ? "mogelijk wat zacht beeld" : "geen opvallende onscherpte";
  return `${blocking}; ${blur}`;
}

export function riskDisposition(priority: number): { label: string; tone: "calm" | "review" | "high" | "urgent" } {
  if (priority >= 80) return { label: "Dringend bron controleren", tone: "urgent" };
  if (priority >= 60) return { label: "Mogelijk betere bron zoeken", tone: "high" };
  if (priority >= 50) return { label: "Handmatig beoordelen", tone: "review" };
  if (priority >= 40) return { label: "Betere bron optioneel", tone: "review" };
  return { label: "Geen duidelijk bronalarm", tone: "calm" };
}

export function sourceConfidenceLabel(confidence: QualityAuditItem["sourceConfidence"]): string {
  if (confidence === "high") return "Uitgebreid gemeten, geen bronvergelijking";
  if (confidence === "medium") return "Metadata compleet";
  if (confidence === "low") return "Onvoldoende bewijs";
  return "Niet bepaald";
}

export function sourceEvidenceLevel(reasonCode: string | undefined): string {
  if (reasonCode === "playback-dolby-vision-only") return "Profielmeting · bewezen incompatibel";
  if (reasonCode === "playback-hdr10-fallback-unconfirmed") return "Profielmeting · fallback onzeker";
  if (reasonCode === "source-analysis-error" || reasonCode === "codec-unknown") return "Technische analyse · niet vastgesteld";
  if (reasonCode === "source-evidence-incomplete" || reasonCode === "source-confidence-low") return "Bronbewijs ontbreekt of is onvolledig";
  if (reasonCode?.startsWith("source-risk-")) return "Heuristische bronrisicoscore";
  if (reasonCode === "av1-samples-suspect") return "Beeldsteekproeven zonder bronvergelijking";
  if (reasonCode === "conversion-verified") return "Gemeten tegen de eigen bron";
  if (reasonCode === "source-replacement-signal") return "Deterministische broncontrole";
  if (reasonCode === "no-source-alarm") return "Broncontrole zonder blokkerend signaal";
  return "Bewijsniveau onbekend";
}

export function evidenceAge(value: string | null | undefined, now = Date.now()): string {
  if (!value) return "Onbekend";
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "Onbekend";
  const days = Math.max(0, Math.floor((now - timestamp) / 86_400_000));
  if (days === 0) return "vandaag";
  if (days === 1) return "1 dag geleden";
  return `${formatCount(days)} dagen geleden`;
}

export type CollectionUrgency = "proven-playback" | "source-required" | "review" | "optional" | "other";

export function collectionUrgency(collection: QualityCollection, playback: QualityReportFilters["playback"]): CollectionUrgency {
  if (playback === "dolby-vision-only") return "proven-playback";
  const counts = new Map(collection.decisions.map((decision) => [decision.code, decision.count]));
  if ((counts.get("replace-source") ?? 0) > 0) return "source-required";
  if ((counts.get("manual-review") ?? 0) > 0 || (counts.get("verification-pending") ?? 0) > 0) return "review";
  if ((counts.get("source-upgrade-optional") ?? 0) > 0) return "optional";
  return "other";
}

export function signalPercent(value: number, maximum: number): number {
  return Math.max(0, Math.min(100, Math.round((value / maximum) * 100)));
}
