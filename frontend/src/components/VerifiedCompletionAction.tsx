import { useState } from "react";

import { apiFetch, readApiJson } from "../lib/auth";

type RowState = { status: string; terminalOutcome: string | null; tdarrStatus: string | null };
type Outcome =
  | { result: "ineligible"; reason: string; current: RowState }
  | { result: "already-reconciled"; current: RowState }
  | { result: "eligible" | "applied"; reporterRunId: string; route: "import" | "same-path-sync"; before: RowState; after: RowState };

// Bounded operator action for one failed transport row: preview the exact
// completion proof first, then require an explicit confirmation to close only
// this queue row. Quality evidence, media and Tdarr are never changed.
export function VerifiedCompletionAction({ queueItemId, onApplied }: { queueItemId: number; onApplied: () => void }) {
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Outcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const url = `/api/operations/tdarr/queue/${queueItemId}/verified-completion`;

  async function run(apply: boolean) {
    setBusy(true);
    setError(null);
    try {
      const response = await apiFetch(url, apply
        ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm: "CONFIRM_VERIFIED_COMPLETION" }) }
        : {});
      const outcome = await readApiJson<Outcome & { error?: string }>(response, "De bewijscontrole gaf geen bruikbaar antwoord");
      if (!response.ok && outcome.result !== "ineligible") throw new Error(outcome.error ?? "De bewijscontrole is mislukt.");
      setPreview(outcome);
      if (apply && (outcome.result === "applied" || outcome.result === "already-reconciled")) onApplied();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "De bewijscontrole is mislukt.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="tdarr-queue__verify">
      {!preview || preview.result === "applied" || preview.result === "already-reconciled" ? (
        preview?.result === "applied" || preview?.result === "already-reconciled"
          ? <p role="status">Overdracht afgerond op basis van het kwaliteitsbewijs.</p>
          : <button disabled={busy} onClick={() => void run(false)} type="button">{busy ? "Bewijs controleren…" : "Bewijs controleren"}</button>
      ) : preview.result === "ineligible" ? (
        <p role="status">Niet afgerond: {preview.reason}</p>
      ) : (
        <div role="group" aria-label="Voorgestelde afronding">
          <p>Kwaliteitsrapport <code>{preview.reporterRunId}</code> bewijst de vervanging{preview.route === "same-path-sync" ? " op hetzelfde pad" : ""}. Alleen deze overdracht wordt van <strong>mislukt</strong> naar <strong>afgerond</strong> gezet; kwaliteitsbewijs, media en Tdarr blijven ongewijzigd.</p>
          <p><small>Nieuwe status: {preview.after.tdarrStatus}</small></p>
          <button disabled={busy} onClick={() => void run(true)} type="button">{busy ? "Afronden…" : "Bevestig afronding"}</button>
          <button disabled={busy} onClick={() => setPreview(null)} type="button">Annuleren</button>
        </div>
      )}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
