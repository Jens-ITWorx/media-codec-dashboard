import { useEffect, useState } from "react";
import type { QualityAuditItem } from "../lib/types";
import { apiFetch, readApiJson } from "../lib/auth";

/** Asks Sonarr/Radarr for a better source, after a confirmation; then the signal is read again (`onMutated`). */
export function SourceUpgradeAction({ item, onMutated }: { item: QualityAuditItem; onMutated?: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => { setConfirming(false); setMessage(null); }, [item.id]);
  const submit = async () => {
    setBusy(true); setMessage(null);
    try {
      const response = await apiFetch("/api/operations/source-upgrades", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reportItemId: item.id, confirm: "SEARCH" }) });
      const payload = await readApiJson<{ error?: string; detail?: string }>(response, "De bronzoekopdracht gaf geen bruikbaar antwoord");
      if (!response.ok) throw new Error(payload.error ?? "De bronzoekopdracht kon niet worden gestart");
      setMessage(payload.detail ?? "Sonarr/Radarr zoekt nu naar een betere bron. Een nieuwe import wordt automatisch herkend.");
      setConfirming(false);
      onMutated?.();
    } catch (error) { setMessage(error instanceof Error ? error.message : "De bronzoekopdracht is mislukt"); }
    finally { setBusy(false); }
  };
  return <section className="source-upgrade-action"><div><span>Directe bronactie</span><strong>Laat {item.collectionKind.startsWith("series") ? "Sonarr" : "Radarr"} een betere release zoeken</strong><p>Het huidige bestand blijft intact. Na een nieuwe import controleert het platform de bron opnieuw en verschijnt die vanzelf in de juiste werkstroom.</p></div>{confirming ? <div className="source-upgrade-action__confirm"><p>Dit start een echte automatische zoekopdracht in je downloadbeheer.</p><button disabled={busy} onClick={() => void submit()} type="button">{busy ? "Zoeken starten…" : "Bevestig en zoek"}</button><button disabled={busy} onClick={() => setConfirming(false)} type="button">Annuleren</button></div> : <button onClick={() => setConfirming(true)} type="button">Zoek betere bron <span aria-hidden="true">→</span></button>}{message ? <small role="status">{message}</small> : null}</section>;
}
