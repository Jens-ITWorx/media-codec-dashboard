import { useState } from "react";

import { useAwaitingSignal } from "../hooks/useAwaitingSignal";
import { updateTdarrAutomation } from "../lib/api";
import { apiFetch, readApiJson } from "../lib/auth";
import type { TdarrWorkspace } from "../lib/types";

/**
 * Starts or stops the automatic admission. After a confirmed change it asks the signal to be read again (`onMutated`)
 * and shows what that signal says; until the next snapshot arrives the button waits instead of guessing.
 */
export function ProcessingStartControls({ onMutated, tdarr }: { onMutated?: () => void; tdarr: TdarrWorkspace | null | undefined }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const awaiting = useAwaitingSignal(tdarr);
  const automation = tdarr?.automation;
  const enabled = automation?.enabled === true;

  async function start() {
    setBusy(true);
    setMessage(null);
    try {
      const response = await apiFetch("/api/operations/tdarr/automation/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: "START" }),
      });
      const result = await readApiJson<{ enabled?: boolean; lastSubmitted?: number; lastError?: string | null; error?: string }>(response, "De startcontrole gaf geen bruikbaar antwoord");
      if (!response.ok || result.enabled !== true) {
        throw new Error(result.error ?? "Er is geen omzetting gestart.");
      }
      setMessage({ text: (result.lastSubmitted ?? 0) > 0
        ? `${result.lastSubmitted} bestand naar Tdarr gestuurd. De automatische aanvoer verwerkt daarna hoogstens één bestand tegelijk.`
        : `Automatische aanvoer ingeschakeld. ${result.lastError ?? "Er kan momenteel geen nieuw bestand worden aangeboden."} Geschikte bestanden worden vanzelf aangeboden zodra de controles actueel zijn en er een plaats vrij is.`, error: false });
      setConfirming(false);
      awaiting.begin();
      onMutated?.();
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "Omzettingen konden niet worden gestart.", error: true });
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    if (!automation?.settings) return;
    setBusy(true);
    setMessage(null);
    try {
      await updateTdarrAutomation({ ...automation.settings, enabled: false });
      awaiting.begin();
      onMutated?.();
      setMessage({ text: "Nieuwe omzettingen gestopt. Lopende Tdarr-taken mogen afronden.", error: false });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "De aanvoer kon niet worden gestopt.", error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="processing-start-controls" aria-label="Omzettingen bedienen">
      <div>
        <strong>{enabled ? "Automatische omzettingen actief" : "Echte omzettingen starten"}</strong>
        <small>Een node hervatten start alleen de eigen Tdarr-taken, waaronder healthchecks. Deze bediening laat het platform een goedgekeurde niet-AV1-bron volgens prioriteit aanbieden, met kwaliteits- en opslagcontrole.</small>
      </div>
      {awaiting.pendingKey !== null ? (
        <button className="processing-manage-button" disabled type="button">Bijwerken…</button>
      ) : enabled ? (
        <button className="processing-manage-button" disabled={busy || !automation?.settings} onClick={() => void stop()} type="button">Stop nieuwe omzettingen</button>
      ) : confirming ? (
        <div className="processing-start-controls__confirm">
          <span>Dit kan mediabestanden wijzigen. De aanvoer blijft op maximaal één taak tegelijk staan totdat je ze stopt. Bij een lege of vernieuwende kwaliteitsvoorraad blijft de aanvoer ingeschakeld en wacht op geschikte bestanden. Een mislukte voorcontrole start niets; bij onduidelijke Tdarr-aanvaarding verschijnt een waarschuwing.</span>
          <button className="processing-manage-button" disabled={busy} onClick={() => void start()} type="button">Bevestig start omzettingen</button>
          <button className="processing-manage-button" disabled={busy} onClick={() => setConfirming(false)} type="button">Annuleer</button>
        </div>
      ) : (
        <button className="processing-manage-button" disabled={busy || tdarr?.reachable !== true || !automation} onClick={() => setConfirming(true)} type="button">Start omzettingen</button>
      )}
      {message ? <p className={`tdarr-message tdarr-message--${message.error ? "error" : "success"}`} role={message.error ? "alert" : "status"}>{message.text}</p> : null}
    </section>
  );
}
