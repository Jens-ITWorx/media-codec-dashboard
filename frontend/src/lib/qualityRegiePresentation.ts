// Pure presentation for the Kwaliteit screen (Regiekamer spec 6.3). Nothing here
// decides anything: every value comes from the verdicts the scan already gave.
import type { Step } from "../components/ui/StepBar";
import { collectionUrgency, type CollectionUrgency } from "./qualityAuditPresentation";
import type { QualityAuditItem, QualityCollection, QualityReportFilters } from "./types";

export const COLLECTION_URGENCY_META: Record<CollectionUrgency, { label: string; explanation: string; rank: number }> = {
  "proven-playback": { label: "Bewezen afspeelprobleem", explanation: "Dolby Vision zonder bevestigde HDR10-fallback op de gekozen apparaatprofielen.", rank: 0 },
  "source-required": { label: "Bronactie vereist", explanation: "De scan blokkeert verwerking op basis van de getoonde bronreden; een risicoscore alleen bewijst geen afspeelfout.", rank: 1 },
  review: { label: "Bewijs controleren", explanation: "De scan mist of betwijfelt bewijs; onbekend blijft onbekend.", rank: 2 },
  optional: { label: "Aanbevolen verbetering", explanation: "De huidige bron blijft bruikbaar; een upgrade is optioneel.", rank: 3 },
  other: { label: "Overige uitkomsten", explanation: "Geen vervangactie afgeleid uit de zichtbare beslissingen.", rank: 4 },
};

export type CollectionGroup = { collections: QualityCollection[]; explanation: string; files: number; label: string; urgency: CollectionUrgency };

/** The loaded titles per existing urgency group, most urgent first; order within a group is the server's. */
export function getCollectionGroups(collections: QualityCollection[], playback: QualityReportFilters["playback"]): CollectionGroup[] {
  const byUrgency = new Map<CollectionUrgency, QualityCollection[]>();
  for (const collection of collections) {
    const urgency = collectionUrgency(collection, playback);
    const group = byUrgency.get(urgency);
    if (group) group.push(collection);
    else byUrgency.set(urgency, [collection]);
  }
  return [...byUrgency.entries()]
    .sort(([left], [right]) => COLLECTION_URGENCY_META[left].rank - COLLECTION_URGENCY_META[right].rank)
    .map(([urgency, grouped]) => ({
      collections: grouped,
      explanation: COLLECTION_URGENCY_META[urgency].explanation,
      files: grouped.reduce((total, collection) => total + collection.total, 0),
      label: COLLECTION_URGENCY_META[urgency].label,
      urgency,
    }));
}

/** The two most common decisions of a title in words; counts only when the title has more than one file. */
export function collectionReason(collection: Pick<QualityCollection, "decisions" | "total">): string | null {
  const main = collection.decisions.slice(0, 2);
  if (main.length === 0) return null;
  return main.map((decision) => (collection.total > 1 ? `${decision.label} (${decision.count})` : decision.label)).join(" · ");
}

export type VerdictTone = "danger" | "warning" | "ok" | "neutral";

/** Edge of the verdict paragraph: red for a blocking or proven problem, amber for a doubt. */
export function verdictTone(decisionTone: string, provenPlaybackProblem: boolean): VerdictTone {
  if (provenPlaybackProblem || decisionTone === "danger") return "danger";
  if (decisionTone === "warning" || decisionTone === "review") return "warning";
  if (decisionTone === "verified") return "ok";
  return "neutral";
}

/** Sonarr or Radarr, only when the file is linked to a library item of that kind. */
export function dossierSource(item: Pick<QualityAuditItem, "collectionKind" | "library">): "Sonarr" | "Radarr" | null {
  if (!item.library) return null;
  if (item.collectionKind === "series" || item.collectionKind === "series-season") return "Sonarr";
  return item.collectionKind === "movie" ? "Radarr" : null;
}

type VerdictItem = Pick<QualityAuditItem, "codecDisposition" | "decision" | "playbackCompatibility" | "sourceDisposition">;

export type DossierVerdict = {
  /** "Bewezen afspeelprobleem" or "Status in de laatste scan". */
  label: string;
  title: string;
  /** One sentence: the concrete signal behind the verdict (empty when the scan gave none). */
  why: string;
  next: string;
  /** Safety statements as short tags, each once; they stay visible. */
  safeguards: string[];
  /** The longer wording of the same verdict and safeguards, shown behind "Uitleg". */
  explanation: string[];
};

/** Source reasons that rest on risk signals or incomplete evidence while the source check keeps blocking processing. */
const RISK_SIGNAL_REASONS = new Set(["source-risk-60-plus", "source-confidence-low"]);

/** The safeguard that an existing AV1 is not re-encoded; the dossier names it once, as a tag in the verdict. */
export const AV1_SAFEGUARD = "Al AV1: niet opnieuw transcoderen";

const sentence = (text: string): string => {
  const trimmed = text.trim();
  return trimmed === "" || /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
};

/**
 * The one verdict block of the dossier (kort dossier): what the scan says, why in one sentence, the next step, and
 * the safety statements as short tags. Every longer sentence the dossier used to repeat in a paragraph or a second
 * box moves behind "Uitleg"; nothing is decided here and no statement is dropped.
 */
export function dossierVerdict(item: VerdictItem): DossierVerdict {
  const proven = item.playbackCompatibility?.status === "dolby-vision-only";
  const source = item.sourceDisposition;
  // A source that is not accepted drives the verdict, so its exact reason is the why; otherwise the decision says it.
  const why = proven
    ? item.playbackCompatibility?.summary || item.decision.summary
    : source.code !== "accepted" && source.reasonLabel ? source.reasonLabel : item.decision.summary;
  const safeguards: string[] = [];
  const explanation: string[] = [];
  if (item.decision.summary && sentence(item.decision.summary) !== sentence(why)) explanation.push(item.decision.summary);
  if (item.codecDisposition.code === "already-av1" && source.code !== "accepted") {
    safeguards.push(AV1_SAFEGUARD);
    explanation.push("AV1 is al de eindcodec: dit bestand staat in de bronwerkstroom door het signaal hierboven. Het huidige bestand blijft intact tot er een aantoonbaar betere bron beschikbaar is.");
  }
  if (source.reasonCode && RISK_SIGNAL_REASONS.has(source.reasonCode)) {
    safeguards.push("Risicosignaal, geen bewezen afspeelfout", "Verwerking geblokkeerd tot bronbeoordeling");
    explanation.push("Dit bronadvies berust op risicosignalen of onvolledig bewijs. Het is geen bewezen afspeelfout. De bestaande broncontrole blijft verwerking blokkeren totdat een passende bronbeoordeling beschikbaar is.");
  }
  return {
    explanation,
    label: proven ? "Bewezen afspeelprobleem" : "Status in de laatste scan",
    next: proven ? "Zoek een HDR10-, HDR10+- of SDR-release" : item.decision.nextAction,
    safeguards,
    title: proven ? "Dolby Vision zonder HDR10-fallback" : item.decision.label,
    why: sentence(why),
  };
}

type PathItem =Pick<QualityAuditItem, "codecDisposition" | "decision" | "library" | "playbackCompatibility" | "probeError" | "sourceDisposition">;

/**
 * The path of a file for the StepBar, only from states the item really has.
 * Returns null when a step would be a guess: after an analysis error, when the
 * scan could not judge the source, for an unknown codec state, or when the
 * source verdict contradicts the codec state.
 */
export function qualityPathSteps(item: PathItem): Step[] | null {
  // "Gecontroleerd · klaar" would claim a check that the scan did not complete.
  if (item.probeError || item.sourceDisposition.code === "invalid") return null;
  const codec = item.codecDisposition.code;
  // A proven Dolby Vision-only file is the leading verdict, also over an older positive decision.
  const provenPlaybackProblem = item.playbackCompatibility?.status === "dolby-vision-only";
  const stopped = provenPlaybackProblem || codec === "blocked"
    || item.sourceDisposition.code === "replace-required"
    || item.decision.code === "replace-source" || item.decision.code === "manual-review";
  const steps: Step[] = [];
  if (item.library) steps.push({ label: "Geïmporteerd", state: "done" });
  steps.push({ label: "Gecontroleerd", state: "done" });
  steps.push({ detail: provenPlaybackProblem ? "Dolby Vision zonder HDR10-fallback" : item.decision.label, label: "Besluit", state: stopped ? "stopped" : "done" });
  // Already AV1 or deliberately retained: the platform never ran a conversion for this file.
  if (codec === "already-av1" || codec === "preserved") return steps;
  // A stopped file ends at its decision: conversion is not reachable from here, so it is not shown as still to do.
  // Stopped while the codec state says anything but blocked is a contradiction, not a path.
  if (stopped) return codec === "blocked" ? steps : null;
  if (codec === "ready-for-av1") return [...steps, { label: "Omzetten", state: "todo" }, { label: "Geverifieerd", state: "todo" }];
  if (codec === "processing") return [...steps, { label: "Omzetten", state: "current" }, { label: "Geverifieerd", state: "todo" }];
  if (codec === "verification-pending") return [...steps, { label: "Omzetten", state: "done" }, { detail: "Wacht op kwaliteitscontrole", label: "Geverifieerd", state: "current" }];
  if (codec === "verified") return [...steps, { label: "Omzetten", state: "done" }, { label: "Geverifieerd", state: "done" }];
  return null;
}

/**
 * Whether the titles in view differ in how many files were deep-measured (Afwerking slice 3). "none" and "all" are
 * said once above the rows; only "mixed" needs a count in every row.
 */
export function deepMeasuredSummary(collections: ReadonlyArray<Pick<QualityCollection, "deepAnalyzed" | "total">>): "none" | "all" | "mixed" {
  if (collections.length === 0) return "mixed";
  if (collections.every((collection) => collection.deepAnalyzed === 0)) return "none";
  if (collections.every((collection) => collection.total > 0 && collection.deepAnalyzed >= collection.total)) return "all";
  return "mixed";
}
