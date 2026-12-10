// Why a file may or may not be offered for conversion, in Dutch. The server sends a fixed state
// next to an English sentence; the state decides the wording. A state this list does not know
// keeps the server's own sentence, so no reason is ever lost.

const REASONS: Record<string, string> = {
  "ready-to-encode": "De bronbeoordeling is geslaagd.",
  "assessment-pending": "De bron moet eerst beoordeeld worden.",
  "source-review": "Het bronbewijs moet eerst nagekeken worden.",
  processing: "Dit bestand wordt al verwerkt.",
  "av1-existing": "Dit is een bestaand AV1-bestand zonder nieuwe omzetting die op controle wacht.",
  "qc-pending": "Dit bestand wacht op de kwaliteitscontrole na de omzetting.",
  verified: "Dit bestand heeft al volledig controlebewijs.",
  preserved: "Het origineel is bewust behouden; een nieuwe omzetting zou groter of slechter zijn.",
  "qc-failed": "De kwaliteitscontrole is mislukt; bekijk het bewijs voordat je opnieuw probeert.",
  exception: "Dit bestand heeft een onopgeloste uitzondering in de verwerking.",
  "not-tracked": "Dit bestand wordt niet gevolgd in de kwaliteitscontrole.",
};

export function conversionEligibilityReason(eligibility: { reason: string; state: string }): string {
  return Object.hasOwn(REASONS, eligibility.state) ? REASONS[eligibility.state]! : eligibility.reason;
}
