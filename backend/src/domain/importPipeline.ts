import type { MediaRecord } from "../repositories/mediaRepository";
import type { QualityControlItem } from "../repositories/qualityControlRepository";

export type ImportPipelineStage = "received" | "catalogued" | "analyzed" | "admitted" | "processing" | "processed" | "retained" | "checked" | "unknown";
export type ImportPipelineEvidence = {
  stage: ImportPipelineStage;
  label: string;
  reason: string;
  evidenceAt: string | null;
  reportItemId: string | null;
  receipt: "unknown";
};

/** Input quality items must come from the existing generation-gated media projection. */
export function projectImportPipeline(record: MediaRecord, item?: QualityControlItem): ImportPipelineEvidence {
  const sameIdentity = item?.mediaId === record.id && typeof item.path === "string" && item.path.toLowerCase() === record.path.toLowerCase();
  const result = (stage: ImportPipelineStage, label: string, reason: string, evidenceAt: string | null): ImportPipelineEvidence => ({
    stage, label, reason, evidenceAt: evidenceAt && Number.isFinite(Date.parse(evidenceAt)) ? evidenceAt : null,
    reportItemId: sameIdentity ? item!.reportItemId : null, receipt: "unknown",
  });
  if (!item || !sameIdentity) {
    return result("catalogued", "Opgenomen", "Bestand staat in de bibliotheek; kwaliteitsbewijs voor deze import ontbreekt nog.", record.lastImportedAt);
  }
  if (item.workflowState === "assessment-pending") {
    return { ...result("catalogued", "Opgenomen", "Deze bronversie wacht op actuele analyse. Eerder bewijs telt niet voor een vervangen bestand.", record.lastImportedAt), reportItemId: null };
  }
  const run = item.latestRun;
  const runAt = run?.completedAt ?? run?.updatedAt ?? run?.startedAt ?? null;
  switch (item.workflowState) {
    case "ready-to-encode": return result("analyzed", "Geanalyseerd", "Bron geschikt. Wacht op toelating; capaciteit, prioriteit en veiligheidscontroles bepalen de start.", item.assessmentRecordedAt ?? null);
    case "processing":
      if (!run || !["queued", "processing"].includes(run.state)) return result("unknown", "Onbekend", "Er ontbreekt actueel runbewijs voor deze verwerkingsstatus.", null);
      return run?.state === "queued"
        ? result("admitted", "Aangeboden", "Aan Tdarr aangeboden; starten op een worker is nog niet bewezen.", run.updatedAt)
        : result("processing", "In verwerking", "Actuele verwerking is gerapporteerd; afronding en controle volgen nog.", run?.updatedAt ?? run?.startedAt ?? null);
    case "qc-pending": return result("processed", "Verwerkt", "Output ontvangen. Objectieve vergelijking en streamcontrole zijn nog niet compleet.", runAt);
    case "verified": return result("checked", "Gecontroleerd", "Vergelijking en streamcontrole geslaagd voor deze bronversie.", runAt);
    case "preserved": return result("retained", "Behouden", item.preservationDisposition?.summary ?? "Origineel bewust behouden volgens de kwaliteitsbeslissing.", runAt);
    case "av1-existing": return result("retained", "Al AV1", "AV1 is aanwezig; er is geen nieuwe omzetting nodig. Dit bewijst geen nieuwe kwaliteitscontrole.", item.assessmentRecordedAt ?? null);
    case "qc-failed": return result(run?.state === "completed" ? "processed" : run?.startedAt ? "processing" : "unknown", "Aandacht nodig", run?.error ?? "Verwerking of kwaliteitscontrole is niet geslaagd; bekijk de oorzaak.", runAt);
    case "source-review": return result("analyzed", "Bronbeslissing nodig", item.recommendation ?? item.reasons ?? "De bron is beoordeeld en vraagt een beslissing vóór verdere verwerking.", item.assessmentRecordedAt ?? null);
    case "exception": return result("unknown", "Onbekend", "De actuele bron kan niet betrouwbaar aan het bewijs worden gekoppeld.", null);
  }
}
