// Pure presentation for the Bibliotheek (Regiekamer spec 6.2): the one line under a
// poster, the AV1 share, the reason of a codec chance and the kind of empty state.
// The existing entry builders stay the source of every other field.
import { buildFilmEntries, buildPriorityEntries, buildSeriesEntries } from "./dashboardPresentation";
import { formatCount } from "./formatters";
import { ownReasons } from "./priorityReasons";
import type { DashboardItem, DashboardStatus, SeriesLibrarySummary } from "./types";

export type Av1Share = { done: number; percent: number; total: number };
export type LibraryLineTone = "ok" | "unknown";
export type LibraryCard = ReturnType<typeof buildFilmEntries>[number] & {
  /** The whole accessible name of the card, where the generic one (codec, resolution, size) does not fit: a series. */
  accessibleName?: string;
  /** `null`: no badge on the poster, because the numbers it would show are missing. */
  badge?: null;
  line: string;
  lineTone?: LibraryLineTone;
  reason?: string;
  share: Av1Share | null;
};
export type LibraryEmptyKind = "filters" | "unsynced" | "none";

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** The AV1 share of a title, or null when the payload does not carry two consistent numbers. Never a guess. */
export function av1Share(done: number | null | undefined, total: number | null | undefined): Av1Share | null {
  if (!isCount(done) || !isCount(total) || total <= 0 || done > total) return null;
  return { done, percent: Math.round((done / total) * 100), total };
}

const STATUS_LINE: Record<DashboardStatus, string> = { av1: "AV1", "non-av1": "Niet-AV1", unknown: "Codec onbekend" };
const statusTone = (status: DashboardStatus): LibraryLineTone | undefined => (status === "av1" ? "ok" : status === "unknown" ? "unknown" : undefined);

const BAND_LABELS: Record<string, string> = { critical: "Kritiek", high: "Hoog", low: "Laag", medium: "Gemiddeld" };
/** The band of a codec chance in words; a band this list does not know is left out, never shown as a raw value. */
export const priorityBandLabel = (band: string | null | undefined): string | null => (band ? BAND_LABELS[band] ?? null : null);

/** `mixed`: the list holds films and episodes together (Grootste besparing), so the line names the type. */
function fileCards(entries: ReturnType<typeof buildFilmEntries>, items: DashboardItem[], mixed: boolean): LibraryCard[] {
  return entries.map((entry, index) => {
    // The first reason that says more than the Status column (Afwerking slice 2 review).
    const reason = mixed ? ownReasons(items[index]?.status, items[index]?.priorityReasons)[0] : undefined;
    return {
      ...entry,
      line: mixed ? `${entry.kind ?? "Media"} · ${STATUS_LINE[entry.status]}` : STATUS_LINE[entry.status],
      lineTone: statusTone(entry.status),
      ...(reason ? { reason } : {}),
      // One file is AV1 or it is not: a state, never a bar.
      share: null,
    };
  });
}

export const filmCards = (items: DashboardItem[]): LibraryCard[] => fileCards(buildFilmEntries(items), items, false);

/** Codec chances keep the order they arrive in; the row only adds the first reason beyond the status for that position. */
export const priorityCards = (items: DashboardItem[]): LibraryCard[] => fileCards(buildPriorityEntries(items), items, true);

export function seriesCards(items: SeriesLibrarySummary[]): LibraryCard[] {
  return buildSeriesEntries(items).map((entry, index) => {
    const item = items[index]!;
    const share = av1Share(item.av1Count, item.episodeCount);
    const unknown = isCount(item.unknownCount) && item.unknownCount > 0 ? `${formatCount(item.unknownCount)} codec onbekend` : null;
    // The badge is built from both counts; without one of them there is no badge, and the list cell is a dash.
    const hasCounts = isCount(item.av1Count) && isCount(item.episodeCount);
    // Only a real zero is "no episodes"; inconsistent or missing counts are unknown, not empty.
    const counted = share
      ? `${formatCount(share.done)} van ${formatCount(share.total)} AV1`
      : hasCounts && item.episodeCount === 0 && item.av1Count === 0 ? "geen afleveringen bekend" : "aantallen onbekend";
    const allAv1 = share !== null && share.done === share.total && unknown === null;
    const backlog = isCount(item.backlogCount) && item.backlogCount > 0 ? `${formatCount(item.backlogCount)} niet-AV1` : null;
    return {
      ...entry,
      ...(hasCounts ? {} : { badge: null }),
      // A series is counted in episodes: its name says so, instead of reading the counters as codec, resolution and size.
      accessibleName: [
        entry.title, "Serie",
        share ? `${formatCount(share.done)} van ${formatCount(share.total)} ${share.total === 1 ? "aflevering" : "afleveringen"} in AV1` : counted,
        share ? backlog : null,
        unknown === null ? null : `${formatCount(item.unknownCount)} met onbekende codec`,
      ].filter((part) => part !== null).join(", "),
      // The route is Series: the line does not repeat the type. An unknown codec comes first so the ellipsis never cuts it off.
      line: [unknown, counted].filter((part) => part !== null).join(" · "),
      lineTone: unknown !== null || share === null ? "unknown" : allAv1 ? "ok" : undefined,
      share,
    };
  });
}

export type CommonReason = { count: number; reason: string; total: number };

/**
 * The reason most rows share (Afwerking slice 2): a list says it once, above the rows, instead of under every title.
 * Null when no reason is shared by at least two rows. On a tie the reason that comes first in the list wins.
 */
export function commonReason(items: ReadonlyArray<{ reason?: string }>): CommonReason | null {
  const counts = new Map<string, number>();
  for (const item of items) if (item.reason) counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1);
  let best: { count: number; reason: string } | null = null;
  for (const [reason, count] of counts) if (count >= 2 && (best === null || count > best.count)) best = { count, reason };
  return best ? { ...best, total: items.length } : null;
}

/** Why a list is empty when nothing failed: the filters, a library that never synchronised, or simply nothing there. */
export function emptyKind({ hasFilters, synced }: { hasFilters: boolean; synced: boolean }): LibraryEmptyKind {
  if (hasFilters) return "filters";
  return synced ? "none" : "unsynced";
}
