import { describe, expect, it } from "vitest";
import { inferLedgerPeriod, ledgerDateBoundary, ledgerDateInput, ledgerPeriodRange } from "../lib/ledgerPeriod";

describe("local ledger periods", () => {
  it.each([["today", 20], ["7-days", 14], ["30-days", 21]] as const)("bounds %s by calendar days including today", (period, startDay) => {
    const now = new Date(2026, 9, 20, 14, 35);
    const range = ledgerPeriodRange(period, now);
    expect(range.completedFrom).toBe(new Date(2026, period === "30-days" ? 8 : 9, startDay).toISOString());
    expect(range.completedBefore).toBe(new Date(2026, 9, 21).toISOString());
    expect(inferLedgerPeriod(range, now)).toBe(period);
  });

  it.each([[2, 29], [9, 25]])("keeps local midnight over the DST transition %s/%s", (month, day) => {
    const now = new Date(2026, month, day, 12);
    const range = ledgerPeriodRange("today", now);
    const start = new Date(range.completedFrom!);
    const end = new Date(range.completedBefore!);
    expect(start).toEqual(new Date(2026, month, day));
    expect(end).toEqual(new Date(2026, month, day + 1));
    expect((end.getTime() - start.getTime()) / 3_600_000).toBe(24 + (end.getTimezoneOffset() - start.getTimezoneOffset()) / 60);
    if (Intl.DateTimeFormat().resolvedOptions().timeZone === "Europe/Brussels") {
      expect((end.getTime() - start.getTime()) / 3_600_000).toBe(month === 2 ? 23 : 25);
    }
    const week = ledgerPeriodRange("7-days", now);
    expect(week.completedFrom).toBe(new Date(2026, month, day - 6).toISOString());
    expect(week.completedBefore).toBe(end.toISOString());
    expect(ledgerDateBoundary(`2026-${month === 2 ? "03-29" : "10-25"}`, true)).toBe(end.toISOString());
  });

  it("recognizes externally supplied instants without mutating arbitrary or open ranges", () => {
    const now = new Date(2026, 9, 20, 12);
    expect(inferLedgerPeriod({}, now)).toBe("all");
    expect(ledgerPeriodRange("all", now)).toEqual({ completedFrom: undefined, completedBefore: undefined });
    expect(inferLedgerPeriod({ completedFrom: new Date(2026, 9, 1).toISOString() }, now)).toBe("custom");
    const exact = { completedFrom: new Date(2026, 9, 20, 5).toISOString(), completedBefore: new Date(2026, 9, 21).toISOString() };
    expect(inferLedgerPeriod(exact, now)).toBe("custom");
    expect(exact.completedFrom).toBe(new Date(2026, 9, 20, 5).toISOString());
  });

  it("roundtrips inclusive dates, clears either boundary and rejects invalid dates", () => {
    expect(ledgerDateInput(ledgerDateBoundary("2026-10-25", true), true)).toBe("2026-10-25");
    expect(ledgerDateInput(ledgerDateBoundary("2026-03-29"))).toBe("2026-03-29");
    expect(ledgerDateInput(new Date(2026, 9, 25, 12).toISOString(), true)).toBe("2026-10-25");
    expect(ledgerDateBoundary("")).toBeUndefined();
    expect(ledgerDateInput(undefined)).toBe("");
    expect(ledgerDateBoundary("2026-02-31")).toBeUndefined();
    expect(ledgerDateInput("invalid")).toBe("");
  });
});
