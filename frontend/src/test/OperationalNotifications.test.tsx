import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { formatDayRange, groupOperationalNotifications, groupRecentNotifications, notificationMessage, notificationTitle, OperationalNotifications, type OperationalNotification } from "../components/OperationalNotifications";

afterEach(cleanup);

const notification = (overrides: Partial<OperationalNotification> = {}): OperationalNotification => ({
  id: 1,
  kind: "recovery-failed",
  severity: "warning",
  title: "Herstel vraagt opnieuw aandacht",
  message: "2 hersteltaken zijn opnieuw mislukt",
  createdAt: "2026-10-18T00:00:00Z",
  acknowledgedAt: null,
  ...overrides,
});

const completed = (id: number, createdAt: string, message = "1 herstelresultaat is generatiegebonden geverifieerd. Safety First") => notification({
  id, kind: "recovery-completed", severity: "info", title: "Herstel met kwaliteitsbewijs voltooid", message, createdAt,
});

describe("OperationalNotifications", () => {
  it("groups identical open transitions, omits acknowledged rows and ranks critical notices first", () => {
    const groups = groupOperationalNotifications([
      notification({ id: 1, severity: "warning" }),
      notification({ id: 2, severity: "warning", createdAt: "2026-10-18T01:00:00Z" }),
      notification({ id: 3, kind: "sync-failed", severity: "critical", title: "Synchronization failed", message: "Storage unavailable" }),
      notification({ id: 4, acknowledgedAt: "2026-10-18T02:00:00Z" }),
    ]);

    expect(groups).toHaveLength(2);
    expect(groups[0]?.item.title).toBe("Synchronization failed");
    expect(groups[1]).toMatchObject({ occurrences: 2, item: { createdAt: "2026-10-18T01:00:00Z" } });
  });

  it("keeps informational and resolved notifications out of the open groups (Afwerking slice 6)", () => {
    const groups = groupOperationalNotifications([
      completed(1, "2026-11-18T00:00:00Z"),
      notification({ id: 2, kind: "sync-failed", severity: "critical", title: "Synchronisatie mislukt", message: "fetch failed", resolvedAt: "2026-11-18T05:00:00Z" }),
      notification({ id: 3, kind: "sync-degraded", severity: "warning", title: "Synchronisatie vraagt aandacht", message: "Sonarr sync degraded: x" }),
    ]);

    expect(groups.map(({ item }) => item.id)).toEqual([3]);
  });

  it("groups recent events per type with a count and a date range, newest group first", () => {
    const groups = groupRecentNotifications([
      completed(1, "2026-11-11T08:00:00Z"),
      completed(2, "2026-11-19T08:00:00Z", "1 herstelresultaat is generatiegebonden geverifieerd. Andor"),
      completed(3, "2026-11-15T08:00:00Z"),
      notification({ id: 4, kind: "recovery-retained", severity: "info", title: "Herstelde bronnen bewust behouden", message: "1 bron is bewust behouden; dit telt niet als geslaagde omzetting. De Kotmadam", createdAt: "2026-11-12T08:00:00Z" }),
      notification({ id: 5, kind: "sync-failed", severity: "critical", title: "Synchronisatie mislukt", message: "fetch failed", createdAt: "2026-11-18T03:52:00Z", resolvedAt: "2026-11-18T05:00:00Z" }),
      notification({ id: 6, severity: "warning" }),
      completed(7, "2026-11-10T08:00:00Z"),
    ].map((item) => item.id === 7 ? { ...item, acknowledgedAt: "2026-11-10T09:00:00Z" } : item));

    expect(groups.map((group) => [group.title, group.items.length, group.resolved])).toEqual([
      ["Herstel met kwaliteitsbewijs voltooid", 3, false],
      ["Synchronisatie mislukt", 1, true],
      ["Herstelde bronnen bewust behouden", 1, false],
    ]);
    expect(groups[0]!.items.map((item) => item.id)).toEqual([2, 3, 1]);
    expect(groups[0]).toMatchObject({ first: "2026-11-11T08:00:00Z", last: "2026-11-19T08:00:00Z" });
  });

  it("writes a date range in short Dutch dates", () => {
    expect(formatDayRange("2026-11-11T08:00:00Z", "2026-11-19T08:00:00Z")).toMatch(/^11[–-]19 nov\.?$/);
    expect(formatDayRange("2026-11-19T08:00:00Z", "2026-11-19T20:00:00Z")).toMatch(/^19 nov\.?$/);
    expect(formatDayRange("2026-10-28T08:00:00Z", "2026-11-03T08:00:00Z")).toMatch(/^28 okt\.? – 3 nov\.?$/);
  });

  it("corrects the plural and the repeated titles of recovery messages stored before this wording", () => {
    expect(notificationMessage(completed(1, "x", "1 herstelresultaten zijn generatiegebonden geverifieerd. Safety First"))).toBe("1 herstelresultaat is generatiegebonden geverifieerd. Safety First");
    expect(notificationMessage(notification({ kind: "recovery-retained", message: "1 bronnen zijn bewust behouden; dit telt niet als geslaagde omzetting. De Kotmadam" }))).toBe("1 bron is bewust behouden; dit telt niet als geslaagde omzetting. De Kotmadam");
    expect(notificationMessage(notification({ message: "1 hersteltaken zijn opnieuw mislukt; bekijk de oorzaak voordat je opnieuw aanbiedt. A" }))).toBe("1 hersteltaak is opnieuw mislukt; bekijk de oorzaak voordat je opnieuw aanbiedt. A");
    expect(notificationMessage(completed(1, "x", "8 herstelresultaten zijn generatiegebonden geverifieerd. Family Matters · Family Matters · Family Matters · …"))).toBe("8 herstelresultaten zijn generatiegebonden geverifieerd. Family Matters · …");
    expect(notificationMessage(completed(1, "x", "3 herstelresultaten zijn generatiegebonden geverifieerd. A · B · A"))).toBe("3 herstelresultaten zijn generatiegebonden geverifieerd. A (2) · B");
    // Other kinds keep their stored text.
    expect(notificationMessage(notification({ kind: "sync-failed", message: "1 bronnen zijn · x · x" }))).toBe("1 bronnen zijn · x · x");
  });

  it("counts only open notifications in the header and keeps recent events collapsed per type", () => {
    render(<OperationalNotifications items={[
      notification({ id: 1, kind: "sync-degraded", severity: "warning", title: "Synchronisatie vraagt aandacht", message: "Sonarr sync degraded: x", createdAt: "2026-11-14T10:00:00Z" }),
      notification({ id: 2, kind: "sync-failed", severity: "critical", title: "Synchronisatie mislukt", message: "fetch failed", createdAt: "2026-11-18T03:52:00Z", resolvedAt: "2026-11-18T05:00:00Z" }),
      completed(3, "2026-11-11T08:00:00Z"),
      completed(4, "2026-11-19T08:00:00Z"),
    ]} />);

    const article = screen.getByRole("heading", { name: "Operationele meldingen" }).closest("article")!;
    expect(within(article).getByText("1 open")).toBeInTheDocument();
    const recent = within(article).getByText(/Recente gebeurtenissen/).closest("details")!;
    expect(recent).not.toHaveAttribute("open");
    expect(recent).toHaveTextContent("Recente gebeurtenissen (3)");
    const completedGroup = within(recent).getByText("Herstel met kwaliteitsbewijs voltooid").closest("details")!;
    expect(completedGroup).toHaveTextContent(/2 keer · 11[–-]19 nov/);
    // The repeated message is one entry line per occurrence inside the group, not an open group each.
    fireEvent.click(within(completedGroup).getByText("Herstel met kwaliteitsbewijs voltooid"));
    expect(within(completedGroup).getAllByText("1 herstelresultaat is generatiegebonden geverifieerd. Safety First")).toHaveLength(2);
    // A resolved sync failure is history, marked as such, never an open critical notice.
    const resolvedGroup = within(recent).getByText("Synchronisatie mislukt").closest("details")!;
    expect(resolvedGroup).toHaveTextContent("opgelost");
    const open = within(article).getByRole("list", { name: "Open meldingen" });
    expect(within(open).queryByText("Synchronisatie mislukt")).toBeNull();
    expect(within(open).getByText("Synchronisatie vraagt aandacht")).toBeInTheDocument();
  });

  it("says calmly that nothing is open when only history remains", () => {
    render(<OperationalNotifications items={[completed(1, "2026-11-19T08:00:00Z")]} />);
    expect(screen.getByText("0 open")).toBeInTheDocument();
    expect(screen.getByText("Geen open meldingen.")).toBeInTheDocument();
  });

  it("links recovery notifications directly to Processing recovery and sync notifications to source monitoring", () => {
    render(<OperationalNotifications items={[
      notification(),
      notification({ id: 2, kind: "sync-failed", severity: "critical", title: "Synchronization failed", message: "Check the source connectors" }),
    ]} />);

    expect(screen.getByRole("link", { name: "Bekijk herstel" })).toHaveAttribute("href", "/processing#processing-recovery");
    expect(screen.getByRole("link", { name: "Controleer bronnen" })).toHaveAttribute("href", "/settings#source-monitoring");
    expect(screen.getByText("Aandacht")).toHaveClass("sr-only");
    expect(screen.getByText("Kritiek")).toHaveClass("sr-only");
  });

  it("shows the Dutch title by kind for notifications stored with an English title, and the stored title otherwise", () => {
    expect(notificationTitle({ kind: "sync-failed", title: "Synchronization failed" })).toBe("Synchronisatie mislukt");
    expect(notificationTitle({ kind: "sync-degraded", title: "Synchronization needs attention" })).toBe("Synchronisatie vraagt aandacht");
    expect(notificationTitle({ kind: "backlog-threshold", title: "Conversion backlog threshold reached" })).toBe("Inventarisdrempel bereikt");
    expect(notificationTitle({ kind: "recovery-failed", title: "Herstel vraagt opnieuw aandacht" })).toBe("Herstel vraagt opnieuw aandacht");
    expect(notificationTitle({ title: "Iets anders" })).toBe("Iets anders");

    render(<OperationalNotifications items={[notification({ kind: "sync-degraded", title: "Synchronization needs attention", message: "Sonarr sync degraded: x" })]} />);
    expect(screen.getByText("Synchronisatie vraagt aandacht")).toBeInTheDocument();
    expect(screen.queryByText("Synchronization needs attention")).toBeNull();
  });
});
