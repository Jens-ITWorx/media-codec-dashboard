import { describe, expect, it } from "vitest";
import { countWords, recoveredDeliveryDetail } from "../domain/dutchCount";
import { backlogThresholdNotification, recoveryNotificationMessage, syncDegradedNotification, syncFailedNotification } from "../domain/operationalNotifications";

describe("operational notifications", () => {
  const createdAt = "2026-11-14T10:00:00.000Z";

  it("words the backlog threshold notification in Dutch", () => {
    expect(backlogThresholdNotification(512, 500, createdAt)).toEqual({
      kind: "backlog-threshold", severity: "warning", title: "Inventarisdrempel bereikt",
      message: "512 bestanden wachten op omzetting; de drempel is 500.", createdAt,
    });
    expect(backlogThresholdNotification(1, 1, createdAt).message).toBe("1 bestand wacht op omzetting; de drempel is 1.");
  });

  it("keeps the sync warnings as the message of a Dutch sync-degraded notification", () => {
    expect(syncDegradedNotification(["Sonarr-sync onvolledig: a", "Radarr-sync mislukt: b"], createdAt)).toEqual({
      kind: "sync-degraded", severity: "warning", title: "Synchronisatie vraagt aandacht",
      message: "Sonarr-sync onvolledig: a | Radarr-sync mislukt: b", createdAt,
    });
  });

  it("keeps the raw error as the message of a Dutch sync-failed notification", () => {
    expect(syncFailedNotification("fetch failed", createdAt)).toEqual({
      kind: "sync-failed", severity: "critical", title: "Synchronisatie mislukt", message: "fetch failed", createdAt,
    });
  });
});

describe("recovery notification messages (Afwerking slice 6)", () => {
  it("uses the singular for one result and the plural otherwise", () => {
    expect(recoveryNotificationMessage("completed", ["Safety First"])).toBe("1 herstelresultaat is generatiegebonden geverifieerd. Safety First");
    expect(recoveryNotificationMessage("completed", ["A", "B"])).toBe("2 herstelresultaten zijn generatiegebonden geverifieerd. A · B");
    expect(recoveryNotificationMessage("retained", ["De Kotmadam"])).toBe("1 bron is bewust behouden; dit telt niet als geslaagde omzetting. De Kotmadam");
    expect(recoveryNotificationMessage("retained", ["A", "B", "C"])).toBe("3 bronnen zijn bewust behouden; dit telt niet als geslaagde omzetting. A · B · C");
    expect(recoveryNotificationMessage("failed", ["A"])).toBe("1 hersteltaak is opnieuw mislukt; bekijk de oorzaak voordat je opnieuw aanbiedt. A");
    expect(recoveryNotificationMessage("failed", ["A", "B"])).toBe("2 hersteltaken zijn opnieuw mislukt; bekijk de oorzaak voordat je opnieuw aanbiedt. A · B");
  });

  it("names a repeated title once with its count, and at most three titles", () => {
    expect(recoveryNotificationMessage("completed", Array<string>(8).fill("Family Matters"))).toBe("8 herstelresultaten zijn generatiegebonden geverifieerd. Family Matters (8)");
    expect(recoveryNotificationMessage("completed", ["A", "B", "A", "C", "D"])).toBe("5 herstelresultaten zijn generatiegebonden geverifieerd. A (2) · B · C · …");
  });
});

describe("recoveredDeliveryDetail (Afwerking slice 6 review)", () => {
  it("says one target in the singular and several in the plural", () => {
    expect(recoveredDeliveryDetail(1)).toBe("Tdarr-write gaf een fout terug, maar het doel is daarna als queued/processing waargenomen; levering bewijsgebaseerd hersteld.");
    expect(recoveredDeliveryDetail(3)).toBe("Tdarr-write gaf een fout terug, maar alle 3 doelen zijn daarna als queued/processing waargenomen; levering bewijsgebaseerd hersteld.");
  });
});

describe("countWords", () => {
  it("picks the singular only for exactly one", () => {
    expect(countWords(1, "bestand", "bestanden")).toBe("1 bestand");
    expect(countWords(0, "bestand", "bestanden")).toBe("0 bestanden");
    expect(countWords(2, "bestand", "bestanden")).toBe("2 bestanden");
  });
});
