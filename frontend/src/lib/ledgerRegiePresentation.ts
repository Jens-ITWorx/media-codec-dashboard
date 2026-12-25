// Presentation of the Geschiedenis screen (Regiekamer slice 7). Everything here
// is derived from the ledger payload as it is: nothing is counted, measured or
// reordered. A value the payload does not carry is a dash, never 0.
import { formatBytes, formatCodec, formatDateTime, formatPercent, formatTitleCase } from "./formatters";
import { ledgerDateInput } from "./ledgerPeriod";
import { getPreservationReasonLabel } from "./statusDictionary";
import type { LedgerItem, LedgerOrigin, LedgerOutcome } from "./types";

export const LEDGER_ORIGIN_LABELS: Record<LedgerOrigin, string> = {
  converted: "Omgezet door dit platform",
  "native-av1": "Was al AV1",
  "not-converted": "Niet omgezet",
};

export const LEDGER_OUTCOME_LABELS: Record<LedgerOutcome, string> = {
  converted: "Omgezet",
  retained: "Bewust behouden",
  failed: "Mislukt",
  processing: "In verwerking",
  "not-submitted": "Nog niet aangeboden",
};

/** The codec route as recorded; a kept source never gets an invented output codec. */
export function getLedgerProvenance(item: LedgerItem): string {
  if (item.sourceCodec === null) return "—";
  if (item.outcome === "retained") return `${formatCodec(item.sourceCodec)} · behouden`;
  return `${formatCodec(item.sourceCodec)} → ${formatCodec(item.outputCodec) ?? "niet vastgelegd"}`;
}

/** Saving in words, exactly as the ledger has always stated it. */
export function getLedgerSavingLabel(item: LedgerItem): string {
  return getLedgerSaving(item).text;
}

/** `known: false` means nothing was measured: the row shows a dash and says so in words for assistive technology. */
export function getLedgerSaving(item: LedgerItem): { known: boolean; text: string } {
  if (item.outcome !== "converted") {
    return item.outcome === "retained" ? { known: true, text: "Geen omzetting" } : { known: false, text: "Geen gerealiseerde winst" };
  }
  const savedBytes = item.sourceSizeBytes != null && item.outputSizeBytes != null
    ? Math.max(0, item.sourceSizeBytes - item.outputSizeBytes)
    : null;
  if (savedBytes != null && item.savingPercent != null) return { known: true, text: `${formatBytes(savedBytes)} · ${formatPercent(item.savingPercent)}` };
  if (savedBytes != null) return { known: true, text: formatBytes(savedBytes) };
  return item.savingPercent == null ? { known: false, text: "Niet gemeten" } : { known: true, text: formatPercent(item.savingPercent) };
}

export function getLedgerCompletedLabel(item: LedgerItem): string {
  if (item.completedAt) return formatDateTime(item.completedAt);
  if (item.outcome === "processing") return "Nu actief";
  return LEDGER_NOT_COMPLETED;
}

const RETAINED_REASON = /^Bewust behouden \(([^)]+)\)(?::\s*([\s\S]*))?\.?$/;

/** Why a source was kept, in plain words; the recorded text when the code has no plain wording. */
function retainedDetail(reason: string): string {
  const match = RETAINED_REASON.exec(reason.trim());
  if (!match) return reason;
  const code = match[1]!;
  const label = getPreservationReasonLabel(code);
  if (label !== code) return label;
  // A code was recorded even when it has no plain wording yet; only the server's own "onbekend" means none.
  return match[2]?.trim() || (code === "onbekend" ? "Reden niet vastgelegd" : `Reden: ${code}`);
}

/**
 * One line per row. A conversion states its codec route, a kept source why it
 * was kept, a failure its recorded reason. The forensic reason of a file that
 * was never offered stays in the evidence drawer.
 */
export function getLedgerExplanation(item: LedgerItem): { detail: string | null; lead: string } {
  // A lone dash as the only line of a row says nothing: an unrecorded route is named.
  if (item.outcome === "converted") return { detail: null, lead: item.sourceCodec === null ? "Codecroute niet vastgelegd" : getLedgerProvenance(item) };
  if (item.outcome === "retained") {
    // Without a recorded codec the reason itself leads; a lone dash above the reason says nothing.
    const provenance = getLedgerProvenance(item);
    return provenance === "—" ? { detail: null, lead: retainedDetail(item.reason) } : { detail: retainedDetail(item.reason), lead: provenance };
  }
  if (item.outcome === "failed" || item.outcome === "processing") return { detail: null, lead: item.reason };
  // Never offered: the origin, and the codec the file has when it is known. "Was al AV1" already names it.
  const origin = LEDGER_ORIGIN_LABELS[item.origin];
  return { detail: null, lead: item.sourceCodec === null || item.origin === "native-av1" ? origin : `${origin} · ${formatCodec(item.sourceCodec)}` };
}

/**
 * The reason a row adds to its outcome tag that can be the same for many rows: why a source was kept, or what a
 * running file waits for. A failure reason is the evidence of that one failure and is never returned here, so it
 * always stays in its row (Afwerking slice 3).
 */
export function ledgerRowReason(item: LedgerItem): string | null {
  if (item.outcome === "retained") return retainedDetail(item.reason);
  if (item.outcome === "processing") return item.reason;
  return null;
}

export type SharedLedgerReason = { count: number; outcome: LedgerOutcome; reason: string; total: number };

/**
 * Per outcome, the reason at least two rows of this page share: the list says it once, above the rows. On a tie the
 * reason that comes first wins. `total` is the number of rows on the page.
 */
export function sharedLedgerReasons(items: LedgerItem[]): SharedLedgerReason[] {
  const shared: SharedLedgerReason[] = [];
  for (const outcome of ["retained", "processing"] as const) {
    const counts = new Map<string, number>();
    for (const item of items) {
      const reason = item.outcome === outcome ? ledgerRowReason(item) : null;
      if (reason) counts.set(reason, (counts.get(reason) ?? 0) + 1);
    }
    let best: { count: number; reason: string } | null = null;
    for (const [reason, count] of counts) if (count >= 2 && (best === null || count > best.count)) best = { count, reason };
    if (best) shared.push({ ...best, outcome, total: items.length });
  }
  return shared;
}

const FAILURE = /^Mislukt \(([^)]*)\)(?: in fase (.+?))?(?::\s*([\s\S]*)|\.)?$/;
const THRESHOLD = /\b(VMAF|XPSNR|PSNR|SSIM)\s+(\d+(?:\.\d+)?)\s*<\s*(\d+(?:\.\d+)?)/i;
const SUMMARY_MAX = 80;
const scoreFormatter = new Intl.NumberFormat("nl-BE", { maximumFractionDigits: 1 });

function clip(text: string): string {
  if (text.length <= SUMMARY_MAX) return text;
  const cut = text.slice(0, SUMMARY_MAX - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > SUMMARY_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * One line in words for a failure reason (Afwerking slice 3 review), only from the recorded text: a missed quality
 * threshold as "VMAF 94,8 onder de grens van 95", otherwise the first clause of the detail, the phase, or the code.
 * The full text stays in the dossier and in the description of the row.
 */
export function ledgerFailureSummary(reason: string): string {
  const summary = rawFailureSummary(reason);
  return KNOWN_ENGLISH_ERRORS.find(([pattern]) => pattern.test(summary))?.[1] ?? summary;
}

/** Known English error texts from the server or the Flow, in Dutch for the row; the dossier keeps the raw text. */
const KNOWN_ENGLISH_ERRORS: Array<[RegExp, string]> = [
  [/^Quality retry not admitted\b/i, "Nieuwe kwaliteitspoging niet toegelaten"],
];

function rawFailureSummary(reason: string): string {
  const text = reason.trim();
  const match = FAILURE.exec(text);
  if (!match) return clip(text.split(/;\s*/)[0]!);
  const [, code, phase, detail] = match;
  const threshold = detail ? THRESHOLD.exec(detail) : null;
  if (threshold) return `${threshold[1]!.toUpperCase()} ${scoreFormatter.format(Number(threshold[2]))} onder de grens van ${scoreFormatter.format(Number(threshold[3]))}`;
  // A detail over several lines is a tool log (ffmpeg output), not a sentence: the phase says more.
  const first = detail && !detail.trim().includes("\n") ? detail.split(/;\s*/)[0]?.trim() : undefined;
  if (first) return clip(first);
  if (phase) return clip(`Mislukt in fase ${phase.trim()}`);
  return clip(`Mislukt: ${code}`);
}

/**
 * The lines of the Toelichting cell: the explanation without the reason the list already says once above the rows,
 * and a failure as its one-line summary.
 */
export function ledgerRowLines(item: LedgerItem, sharedReason: string | null): string[] {
  if (item.outcome === "failed") return [ledgerFailureSummary(item.reason)];
  const { detail, lead } = getLedgerExplanation(item);
  const moved = sharedReason !== null && ledgerRowReason(item) === sharedReason ? sharedReason : null;
  return [lead, detail].filter((line): line is string => line !== null && line !== moved);
}

export const LEDGER_UNKNOWN_DAY = "unknown";

/** The local calendar day of completion, with the same boundaries as the period filter. */
export function ledgerDayKey(completedAt: string | null | undefined): string | null {
  return ledgerDateInput(completedAt ?? undefined) || null;
}

const dayFormatter = new Intl.DateTimeFormat("nl-BE", { day: "numeric", month: "long", weekday: "long" });
const dayWithYearFormatter = new Intl.DateTimeFormat("nl-BE", { day: "numeric", month: "long", weekday: "long", year: "numeric" });

/** "Woensdag 11 november"; the year is added for any other year than the current one. */
export function ledgerDayHeading(dayKey: string, now = new Date()): string {
  const [year, month, day] = dayKey.split("-").map(Number);
  // Noon avoids any doubt on the days the clock changes.
  const date = new Date(year!, month! - 1, day!, 12);
  return formatTitleCase((year === now.getFullYear() ? dayFormatter : dayWithYearFormatter).format(date));
}

const timeFormatter = new Intl.DateTimeFormat("nl-BE", { hour: "2-digit", minute: "2-digit" });

export const LEDGER_NOT_COMPLETED = "Nog niet afgerond";

/** The hour within a day group; the full date when the list has no day headings; `null` when there is no completion time to show. */
export function getLedgerCompletedCell(item: LedgerItem, byDay: boolean): string | null {
  if (!item.completedAt || ledgerDayKey(item.completedAt) === null) return item.outcome === "processing" ? "Nu actief" : null;
  return byDay ? timeFormatter.format(new Date(item.completedAt)) : formatDateTime(item.completedAt);
}

export type LedgerDayGroup = { key: string; rows: LedgerItem[]; title?: string };

/**
 * Day headings for a page that is sorted by completion: days in the order the
 * server returned them, rows without a readable completion time (running or
 * never offered) in a final group. For any other sorting the rows stay in one untitled group, because day
 * headings would then repeat between the rows.
 */
export function groupLedgerByDay(items: LedgerItem[], byDay: boolean, now = new Date()): LedgerDayGroup[] {
  if (items.length === 0) return [];
  if (!byDay) return [{ key: "all", rows: items }];
  const days = new Map<string, LedgerItem[]>();
  const unknown: LedgerItem[] = [];
  for (const item of items) {
    const key = ledgerDayKey(item.completedAt);
    if (key === null) unknown.push(item);
    else days.set(key, [...(days.get(key) ?? []), item]);
  }
  const groups: LedgerDayGroup[] = [...days].map(([key, rows]) => ({ key, rows, title: ledgerDayHeading(key, now) }));
  if (unknown.length > 0) groups.push({ key: LEDGER_UNKNOWN_DAY, rows: unknown, title: LEDGER_NOT_COMPLETED });
  return groups;
}
