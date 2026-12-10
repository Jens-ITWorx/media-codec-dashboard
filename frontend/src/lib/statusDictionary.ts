import type { PreservationReasonCode, QualityWorkflowState, TdarrQueueItem } from "./types";

export const WORKFLOW_STATE_META: Record<QualityWorkflowState, { description: string; label: string; tone: "active" | "attention" | "calm" | "ready" | "verified" }> = {
  "assessment-pending": { description: "Nieuwe import wacht op broncontrole.", label: "Nieuw", tone: "attention" },
  "source-review": { description: "De bron is gecontroleerd, maar een veilige beslissing vraagt aandacht.", label: "Actie nodig", tone: "attention" },
  "ready-to-encode": { description: "De bron is gecontroleerd en klaar voor gecontroleerde verwerking.", label: "Klaar", tone: "ready" },
  processing: { description: "Tdarr verwerkt dit bestand; verificatie volgt na afronding.", label: "Bezig", tone: "active" },
  "av1-existing": { description: "AV1 is al aanwezig; het bestaande bestand blijft behouden.", label: "Behouden", tone: "calm" },
  "qc-pending": { description: "Nieuwe output wacht op objectieve verificatie.", label: "Verifiëren", tone: "active" },
  verified: { description: "Bron, output en streams zijn objectief bewezen.", label: "Geverifieerd", tone: "verified" },
  preserved: { description: "Het origineel is bewust behouden als veiligste uitkomst.", label: "Behouden", tone: "calm" },
  "qc-failed": { description: "De kwaliteitscontrole is niet geslaagd en vraagt actie.", label: "Actie nodig", tone: "attention" },
  exception: { description: "Een uitzondering vraagt om een bewuste operatorbeslissing.", label: "Actie nodig", tone: "attention" },
};

export function getWorkflowStateLabel(state: QualityWorkflowState): string {
  return WORKFLOW_STATE_META[state].label;
}

// One vocabulary for every queue view: Klaar, In wachtrij, Bezig, Verifiëren,
// Geverifieerd, Behouden, Geblokkeerd, Actie nodig. Raw Tdarr states
// (submitted, queued, processing, ...) never appear at the primary level.
export type ProcessingQueueStatus = {
  detail: string;
  label: "Actie nodig" | "Behouden" | "Bezig" | "In wachtrij" | "Later behouden" | "Later geslaagd" | "Onbekend" | "Verifiëren";
  tone: "active" | "attention" | "complete" | "handoff" | "queue" | "unknown";
};

/**
 * A displayed queue status is always a translation of the persisted Tdarr
 * state. In particular, a queued or handoff item must never inherit the
 * quality workflow's `ready-to-encode` label.
 */
export function getProcessingQueueStatus(item: TdarrQueueItem): ProcessingQueueStatus {
  if (item.status === "submitted" || item.status === "scanning") {
    return {
      label: "In wachtrij",
      tone: "handoff",
      detail: "De veilige overdracht wordt nog door Tdarr bevestigd.",
    };
  }
  if (item.status === "queued") {
    return {
      label: "In wachtrij",
      tone: "queue",
      detail: "Tdarr heeft de taak bevestigd; ze wacht op een beschikbare worker.",
    };
  }
  if (item.status === "processing") {
    return {
      label: "Bezig",
      tone: "active",
      detail: "Tdarr meldt verwerking voor deze taak.",
    };
  }
  // Older rows record a deliberate retention only in the Tdarr status text.
  if (item.terminalOutcome === "retained" || ((item.status === "failed" || item.status === "completed") && item.tdarrStatus?.startsWith("Bewust behouden:"))) {
    return {
      label: "Behouden",
      tone: "complete",
      detail: "De bron is bewust behouden; dit is geen geslaagde encode.",
    };
  }
  // Tdarr's "completed" ends transport only; the quality verdict is separate.
  if (item.status === "completed") {
    return {
      label: "Verifiëren",
      tone: "complete",
      detail: "Tdarr meldde een eindstatus; het finale kwaliteitsbewijs moet nog afzonderlijk worden bevestigd.",
    };
  }
  if (item.status === "failed" && item.laterOutcome) {
    return {
      label: item.laterOutcome.outcome === "completed" ? "Later geslaagd" : "Later behouden",
      tone: "complete",
      detail: item.laterOutcome.outcome === "completed"
        ? `Deze poging mislukte; overdracht #${item.laterOutcome.queueItemId} van hetzelfde item bereikte later wel een veilig eindresultaat.`
        : `Deze poging mislukte; bij overdracht #${item.laterOutcome.queueItemId} is de bron later bewust behouden.`,
    };
  }
  if (item.status === "failed") {
    return {
      label: "Actie nodig",
      tone: "attention",
      detail: item.failureCause?.summary ?? "De taak bereikte geen veilig eindresultaat.",
    };
  }
  return {
    label: "Onbekend",
    tone: "unknown",
    detail: "Tdarr heeft geen betrouwbare actuele status voor deze taak gemeld.",
  };
}

// Why an encode kept the source instead of the AV1 result: one wording for
// processing results, the quality audit and statistics.
export const PRESERVATION_REASON_META: Record<PreservationReasonCode, { label: string; short: string }> = {
  "quality-size-tradeoff": { label: "Kwaliteit en bestandsgrootte konden niet tegelijk verbeteren", short: "Kwaliteit versus grootte" },
  "dynamic-hdr-protected": { label: "Dolby Vision/HDR10+ is bewust beschermd", short: "Dynamische HDR beschermd" },
  "ambiguous-hdr-metadata": { label: "HDR-metadata is niet eenduidig en vraagt handmatige controle", short: "HDR-metadata controleren" },
  "legacy-unspecified": { label: "Exacte reden ontbreekt bij dit historische resultaat", short: "Historisch, reden onbekend" },
};

export function getPreservationReasonLabel(code: string, form: "label" | "short" = "label"): string {
  return PRESERVATION_REASON_META[code as PreservationReasonCode]?.[form] ?? code;
}
