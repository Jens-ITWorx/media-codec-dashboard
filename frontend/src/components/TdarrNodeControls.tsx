import { useEffect, useState } from "react";

import { apiFetch, readApiJson } from "../lib/auth";
import { countWords, formatCount } from "../lib/formatters";
import { tdarrNodeLabel, tdarrNodeName } from "../lib/tdarrStatus";
import type { TdarrWorkspace } from "../lib/types";

type Node = NonNullable<TdarrWorkspace["nodes"]>[number];

// The rule for Tdarr's "Node Name" placeholder lives in lib/tdarrStatus.ts, shared with the running-task labels.
export { tdarrNodeLabel };

export function TdarrNodeControls({ tdarr }: { tdarr: TdarrWorkspace | null | undefined }) {
  const [nodes, setNodes] = useState<Node[]>(tdarr?.nodes ?? []);
  const [busyNodeId, setBusyNodeId] = useState<string | null>(null);
  const [confirmNodeId, setConfirmNodeId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  useEffect(() => { setNodes(tdarr?.nodes ?? []); }, [tdarr?.nodes]);

  async function setNodePaused(nodeId: string, paused: boolean) {
    setBusyNodeId(nodeId);
    setMessage(null);
    try {
      const response = await apiFetch(`/api/operations/tdarr/nodes/${encodeURIComponent(nodeId)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ paused }),
      });
      const payload = await readApiJson<{ node?: Node; error?: string }>(response, "Tdarr gaf geen bruikbare nodestatus terug");
      if (!response.ok || !payload.node || payload.node.id !== nodeId || payload.node.paused !== paused) {
        throw new Error(payload.error ?? "De nodestatus kon niet worden bevestigd.");
      }
      setNodes((current) => current.map((node) => node.id === nodeId ? payload.node! : node));
      setConfirmNodeId(null);
      setMessage({ text: paused ? `${tdarrNodeLabel(payload.node)} is gepauzeerd. Lopende taken mogen afronden.` : `${tdarrNodeLabel(payload.node)} is hervat. Tdarr kan opnieuw taken starten.`, error: false });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "De Tdarr-node kon niet worden bijgewerkt.", error: true });
    } finally {
      setBusyNodeId(null);
    }
  }

  return (
    <section className="tdarr-node-controls" aria-label="Tdarr-nodes bedienen">
      <div><strong>Tdarr-nodes</strong><small>Hervatten maakt de worker beschikbaar en kan healthchecks starten.</small><details className="tdarr-node-controls__more"><summary>Uitleg</summary><small>Gebruik ‘Start omzettingen’ om nieuwe bestanden volgens platformprioriteit aan te bieden.</small></details></div>
      {tdarr?.reachable ? nodes.length === 0 ? <p>Geen verbonden nodes.</p> : nodes.map((node) => (
        <article key={node.id}>
          <div><strong>{tdarrNodeLabel(node)}</strong><small>{node.paused ? "Gepauzeerd" : "Beschikbaar"} · {countWords(node.activeWorkers, "worker", "workers")} bezig</small></div>
          {confirmNodeId === node.id ? (
            <div className="tdarr-node-controls__confirm">
              <span>{node.paused
                ? `Hervatten geldt voor node ${tdarrNodeName(node)}. Controleer cache en vrije ruimte op de uiteindelijke doelschijf. Tdarr kan hierna weer taken starten; een healthcheck kan volgen.`
                : `Pauzeren geldt voor node ${tdarrNodeName(node)} (${countWords(node.activeWorkers, "actieve worker", "actieve workers")}). Tdarr start hier geen nieuwe taken; lopende taken mogen afronden en worden niet geannuleerd.`}</span>
              <button className="processing-manage-button" disabled={busyNodeId !== null} onClick={() => void setNodePaused(node.id, !node.paused)} type="button">{busyNodeId === node.id ? "Bijwerken…" : node.paused ? "Bevestig hervatten" : "Bevestig pauzeren"}</button>
              <button className="processing-manage-button" disabled={busyNodeId !== null} onClick={() => setConfirmNodeId(null)} type="button">Annuleer</button>
            </div>
          ) : (
            <button className="processing-manage-button" disabled={busyNodeId !== null} onClick={() => setConfirmNodeId(node.id)} type="button">
              {busyNodeId === node.id ? "Bijwerken…" : node.paused ? "Hervat node" : "Pauzeer node"}
            </button>
          )}
        </article>
      )) : <p>{tdarr == null ? "Nodestatus wordt opgehaald." : "Tdarr is niet bereikbaar; nodebediening is niet beschikbaar."}</p>}
      {message ? <p className={`tdarr-message tdarr-message--${message.error ? "error" : "success"}`} role={message.error ? "alert" : "status"}>{message.text}</p> : null}
    </section>
  );
}
