export type LedgerPeriod = "all" | "today" | "7-days" | "30-days" | "custom";
export type LedgerPeriodRange = { completedFrom?: string; completedBefore?: string };

/** Calendar arithmetic deliberately preserves local midnight across DST changes. */
export function ledgerPeriodRange(period: Exclude<LedgerPeriod, "custom">, now = new Date()): LedgerPeriodRange {
  if (period === "all") return { completedFrom: undefined, completedBefore: undefined };
  const days = period === "today" ? 1 : period === "7-days" ? 7 : 30;
  return {
    completedFrom: new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1).toISOString(),
    completedBefore: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toISOString(),
  };
}

export function inferLedgerPeriod(range: LedgerPeriodRange, now = new Date()): LedgerPeriod {
  if (!range.completedFrom && !range.completedBefore) return "all";
  for (const period of ["today", "7-days", "30-days"] as const) {
    const expected = ledgerPeriodRange(period, now);
    if (Date.parse(range.completedFrom ?? "") === Date.parse(expected.completedFrom!)
      && Date.parse(range.completedBefore ?? "") === Date.parse(expected.completedBefore!)) return period;
  }
  return "custom";
}

export function ledgerDateInput(value: string | undefined, exclusive = false): string {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  // The final included instant also handles externally supplied partial-day ranges.
  if (exclusive) date.setTime(date.getTime() - 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function ledgerDateBoundary(value: string, exclusive = false): string | undefined {
  if (!value) return undefined;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  if (!Number.isFinite(date.getTime()) || date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return undefined;
  if (exclusive) date.setDate(date.getDate() + 1);
  return date.toISOString();
}
