import { useId, useState } from "react";
import type { LedgerFilters } from "../lib/types";
import { inferLedgerPeriod, ledgerDateBoundary, ledgerDateInput, ledgerPeriodRange, type LedgerPeriod } from "../lib/ledgerPeriod";
import "./LedgerPeriodFilter.css";

function rangeKey(filters: LedgerFilters): string {
  return `${filters.completedFrom ?? ""}|${filters.completedBefore ?? ""}`;
}

export function LedgerPeriodFilter({ filters, onFiltersChange }: {
  filters: LedgerFilters;
  onFiltersChange: (filters: LedgerFilters) => void;
}): JSX.Element {
  const descriptionId = useId();
  const [customRange, setCustomRange] = useState<string | null>(null);
  const period = customRange === rangeKey(filters) ? "custom" : inferLedgerPeriod(filters);
  const changeDate = (field: "completedFrom" | "completedBefore", value: string) => {
    const next = { ...filters, [field]: ledgerDateBoundary(value, field === "completedBefore") };
    setCustomRange(rangeKey(next));
    onFiltersChange(next);
  };
  const preciseRange = [filters.completedFrom, filters.completedBefore].some((value) => {
    if (!value) return false;
    const date = new Date(value);
    return date.getHours() !== 0 || date.getMinutes() !== 0 || date.getSeconds() !== 0 || date.getMilliseconds() !== 0;
  });

  return <div className="ledger-period">
    <label>
      <span>Periode</span>
      <select value={period} aria-describedby={period !== "all" ? descriptionId : undefined} onChange={(event) => {
        const next = event.target.value as LedgerPeriod;
        setCustomRange(next === "custom" ? rangeKey(filters) : null);
        if (next !== "custom") onFiltersChange({ ...filters, ...ledgerPeriodRange(next) });
      }}>
        <option value="all">Alle perioden</option>
        <option value="today">Vandaag</option>
        <option value="7-days">Laatste 7 dagen</option>
        <option value="30-days">Laatste 30 dagen</option>
        <option value="custom">Aangepast</option>
      </select>
    </label>
    {period === "custom" ? <div className="ledger-period__dates">
      <label><span>Afgerond vanaf</span><input type="date" aria-describedby={descriptionId} value={ledgerDateInput(filters.completedFrom)} max={ledgerDateInput(filters.completedBefore, true)} onChange={(event) => changeDate("completedFrom", event.target.value)} /></label>
      <label><span>Tot en met</span><input type="date" aria-describedby={descriptionId} value={ledgerDateInput(filters.completedBefore, true)} min={ledgerDateInput(filters.completedFrom)} onChange={(event) => changeDate("completedBefore", event.target.value)} /></label>
    </div> : null}
    {period !== "all" ? <small id={descriptionId} className="ledger-period__hint">
      {period === "custom" ? "Datums zijn inclusief, in je lokale tijdzone." : "Inclusief vandaag, in je lokale tijdzone."}
      {preciseRange ? ` Exacte bestaande grenzen behouden: vanaf ${filters.completedFrom ? new Date(filters.completedFrom).toLocaleString("nl-BE") : "onbeperkt"} tot ${filters.completedBefore ? new Date(filters.completedBefore).toLocaleString("nl-BE") : "onbeperkt"} (exclusief).` : null}
    </small> : null}
  </div>;
}
