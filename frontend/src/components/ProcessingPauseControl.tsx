import { useState } from "react";

import { useAwaitingSignal } from "../hooks/useAwaitingSignal";
import { setTdarrNodePaused } from "../lib/tdarrNodePause";
import type { TdarrWorkspace } from "../lib/types";

/**
 * Pauzeren / Hervatten on the title line of Verwerking (Hybride v3). The same authenticated node control as Beheer ›
 * Tdarr-nodes, for every node at once, always behind a confirmation: pausing lets the running task finish and starts
 * nothing new; nothing is cancelled. Unreachable or unknown nodes leave the button disabled.
 */
export function ProcessingPauseControl({ onMutated, tdarr }: { onMutated?: () => void; tdarr: TdarrWorkspace | null | undefined }) {
  const nodes = tdarr?.reachable ? tdarr.nodes ?? [] : [];
  const paused = nodes.length > 0 && nodes.every((node) => node.paused);
  const targets = nodes.filter((node) => node.paused !== !paused);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  // From the confirmed change until the next snapshot: the button would otherwise still show the old state.
  const awaiting = useAwaitingSignal(tdarr);
  const waiting = busy || awaiting.pendingKey !== null;

  async function apply() {
    setBusy(true);
    setMessage(null);
    try {
      for (const node of targets) await setTdarrNodePaused(node.id, !paused);
      setConfirming(false);
      awaiting.begin();
      onMutated?.();
      setMessage({ text: paused ? "Verwerking hervat. Tdarr kan weer taken starten." : "Verwerking gepauzeerd. De lopende taak mag afronden.", error: false });
    } catch (error) {
      onMutated?.();
      setMessage({ text: error instanceof Error ? error.message : "De verwerking kon niet worden bijgewerkt.", error: true });
    } finally {
      setBusy(false);
    }
  }

  return <div className="pw-pause">
    <button aria-expanded={confirming} className="pw-pause__button" disabled={waiting || targets.length === 0} onClick={() => { setConfirming(!confirming); setMessage(null); }} type="button">
      {waiting ? "Bijwerken…" : paused ? "Hervatten" : "Pauzeren"}
    </button>
    {confirming ? <div className="pw-pause__confirm" role="dialog" aria-label={paused ? "Verwerking hervatten" : "Verwerking pauzeren"}>
      <p>{paused
        ? "Hervatten maakt de Tdarr-workers weer beschikbaar. Controleer cache en vrije ruimte; een healthcheck kan volgen."
        : "Pauzeren zet de Tdarr-workers stil voor nieuwe taken. De lopende taak mag afronden en wordt niet geannuleerd."}</p>
      <div>
        <button className="ds-button ds-button--primary" disabled={busy} onClick={() => void apply()} type="button">{paused ? "Bevestig hervatten" : "Bevestig pauzeren"}</button>
        <button className="ds-button" disabled={busy} onClick={() => setConfirming(false)} type="button">Annuleer</button>
      </div>
    </div> : null}
    {message ? <p className={`pw-pause__message${message.error ? " pw-pause__message--error" : ""}`} role={message.error ? "alert" : "status"}>{message.text}</p> : null}
  </div>;
}
