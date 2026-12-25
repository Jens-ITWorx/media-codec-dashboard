import { apiFetch, readApiJson } from "./auth";
import type { TdarrWorkspace } from "./types";

export type TdarrNode = NonNullable<TdarrWorkspace["nodes"]>[number];

/**
 * Pauses or resumes one Tdarr node through the authenticated node control, and only resolves once Tdarr's answer
 * confirms the requested state for that node. Shared by Pauzeren on Verwerking and Beheer › Tdarr-nodes.
 */
export async function setTdarrNodePaused(nodeId: string, paused: boolean): Promise<TdarrNode> {
  const response = await apiFetch(`/api/operations/tdarr/nodes/${encodeURIComponent(nodeId)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ paused }),
  });
  const payload = await readApiJson<{ node?: TdarrNode; error?: string }>(response, "Tdarr gaf geen bruikbare nodestatus terug");
  if (!response.ok || !payload.node || payload.node.id !== nodeId || payload.node.paused !== paused) {
    throw new Error(payload.error ?? "De nodestatus kon niet worden bevestigd.");
  }
  return payload.node;
}
