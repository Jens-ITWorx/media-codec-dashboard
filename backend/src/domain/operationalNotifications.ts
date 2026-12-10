// Operational notifications stored by a full sync. Titles and wording are Dutch;
// raw upstream error text stays as it is because it is diagnostic.
// Rows stored before these titles were Dutch keep their English title; the
// frontend presents those by kind.
import { countWords } from "./dutchCount";

export type OperationalNotificationInput = {
  kind: string;
  severity: "info" | "warning" | "critical";
  title: string;
  message: string;
  createdAt: string;
};

export function backlogThresholdNotification(nonAv1: number, threshold: number, createdAt: string): OperationalNotificationInput {
  const files = nonAv1 === 1 ? "1 bestand wacht" : `${nonAv1} bestanden wachten`;
  return {
    kind: "backlog-threshold", severity: "warning", title: "Inventarisdrempel bereikt",
    message: `${files} op omzetting; de drempel is ${threshold}.`, createdAt,
  };
}

export function syncDegradedNotification(warnings: string[], createdAt: string): OperationalNotificationInput {
  return { kind: "sync-degraded", severity: "warning", title: "Synchronisatie vraagt aandacht", message: warnings.join(" | "), createdAt };
}

export type RecoveryNotificationOutcome = "completed" | "retained" | "failed";

const RECOVERY_WORDING: Record<RecoveryNotificationOutcome, { one: string; many: string }> = {
  completed: { one: "herstelresultaat is generatiegebonden geverifieerd", many: "herstelresultaten zijn generatiegebonden geverifieerd" },
  retained: { one: "bron is bewust behouden; dit telt niet als geslaagde omzetting", many: "bronnen zijn bewust behouden; dit telt niet als geslaagde omzetting" },
  failed: { one: "hersteltaak is opnieuw mislukt; bekijk de oorzaak voordat je opnieuw aanbiedt", many: "hersteltaken zijn opnieuw mislukt; bekijk de oorzaak voordat je opnieuw aanbiedt" },
};

/**
 * "1 herstelresultaat is …" / "8 herstelresultaten zijn …", then at most three distinct titles; a title that occurs
 * more than once is named once with its count ("Family Matters (8)").
 */
export function recoveryNotificationMessage(outcome: RecoveryNotificationOutcome, titles: string[]): string {
  const wording = RECOVERY_WORDING[outcome];
  const counts = new Map<string, number>();
  for (const title of titles) counts.set(title, (counts.get(title) ?? 0) + 1);
  const distinct = [...counts.entries()];
  const named = distinct.slice(0, 3).map(([title, count]) => count > 1 ? `${title} (${count})` : title);
  if (distinct.length > 3) named.push("…");
  return `${countWords(titles.length, wording.one, wording.many)}. ${named.join(" · ")}`;
}

export function syncFailedNotification(message: string, createdAt: string): OperationalNotificationInput {
  return { kind: "sync-failed", severity: "critical", title: "Synchronisatie mislukt", message, createdAt };
}
