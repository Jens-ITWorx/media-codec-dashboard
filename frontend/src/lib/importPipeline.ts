import type { DashboardWebhookEvent } from "./types";

export type ImportPipelineStage = "received" | "catalogued" | "analyzed" | "admitted" | "processing" | "processed" | "retained" | "checked" | "unknown";
export type ImportPipelineEvidence = {
  stage: ImportPipelineStage;
  label: string;
  reason: string;
  evidenceAt: string | null;
  reportItemId: string | null;
  receipt: "unknown";
};

/** The recent import messages of a snapshot, newest first. Test and non-import events are not receipts. */
export function getRecentImportReceipts(receipts: DashboardWebhookEvent[]): DashboardWebhookEvent[] {
  return receipts.filter(event => event.eventKind !== "test" && /^(download|import|moviefileimport|episodefileimport)$/i.test(event.eventType))
    .sort((a, b) => (Date.parse(b.receivedAt) || 0) - (Date.parse(a.receivedAt) || 0) || b.id - a.id).slice(0, 8);
}
