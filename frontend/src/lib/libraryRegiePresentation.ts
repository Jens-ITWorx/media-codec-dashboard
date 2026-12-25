// Pure presentation for the Bibliotheek (Regiekamer spec 6.2): the one line under a
// poster, the AV1 share, the reason of a codec chance and the kind of empty state.
// The existing entry builders stay the source of every other field. De plank adds the
// views, the spines and the shelves of a page.
import type { ShelfItem } from "../components/ui/Shelf";
import { toArtworkProxyUrl } from "./artwork";
import { buildFilmEntries, buildPriorityEntries, buildSeriesEntries } from "./dashboardPresentation";
import { formatBytes, formatCodec, formatCount } from "./formatters";
import { ownReasons } from "./priorityReasons";
import { chunkShelves } from "./spine";
import type { DashboardFilters, DashboardItem, DashboardStatus, SeriesLibrarySummary } from "./types";

export type Av1Share = { done: number; percent: number; total: number };
export type LibraryLineTone = "ok" | "unknown";
export type LibraryCard = ReturnType<typeof buildFilmEntries>[number] & {
  /** The real file size; null when it is not known (a series has none). */
  bytes?: number | null;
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

/** Use the original counts for geometry and filtering, never a rounded display percentage. */
export function getAv1Share(series: Pick<SeriesLibrarySummary, "av1Count" | "episodeCount">): number | null {
  const share = av1Share(series.av1Count, series.episodeCount);
  return share === null ? null : share.done / share.total;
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
      bytes: items[index]?.sizeBytes ?? null,
      // Hybride v3: a file that is not AV1 names its codec ("HEVC · 48,2 GB"), as the mockup does; the status word
      // stays when the codec is not known.
      line: (() => {
        const codec = entry.status === "non-av1" && items[index]?.codecNormalized ? formatCodec(items[index]!.codecNormalized!) : null;
        const word = codec ?? STATUS_LINE[entry.status];
        return mixed ? `${entry.kind ?? "Media"} · ${word}` : word;
      })(),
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

/** How a library route shows its titles: on shelves by size or by title, as covers, or as a list. */
export type LibraryView = "size" | "title" | "covers" | "list";
export const LIBRARY_VIEW_KEY = "media-fidelity:library-view";
/** Hybride v3: films and codec chances open on the 5-column poster grid (Covers); list and shelves stay one click away. */
export const FILE_VIEWS: readonly LibraryView[] = ["covers", "list", "size", "title"];
/** The API has no total size per series, so a series list has no shelves: covers first. */
export const SERIES_VIEWS: readonly LibraryView[] = ["covers", "list"];
const OLD_VIEWS: Readonly<Record<string, LibraryView>> = { lijst: "list", posters: "covers" };
export const LIBRARY_VIEW_LABELS: Readonly<Record<LibraryView, string>> = { covers: "Covers", list: "Lijst", size: "Op grootte", title: "Op titel" };

/** The stored view, read for one route: old values are mapped, anything the route does not offer falls back. */
export function normalizeLibraryView(value: string | null | undefined, views: readonly LibraryView[], fallback: LibraryView = views[0]!): LibraryView {
  const view = value == null ? null : OLD_VIEWS[value] ?? value;
  return views.find((option) => option === view) ?? fallback;
}

export const isShelfView = (view: LibraryView): boolean => view === "size" || view === "title";

/**
 * The order the shelves need, asked of the server: largest first, or by title. A sort the operator chose in the
 * filters wins; the view is not a filter, so it never shows up as one.
 */
export function withViewSort(filters: DashboardFilters, view: LibraryView): DashboardFilters {
  if (filters.sort !== "default") return filters;
  if (view === "size") return { ...filters, direction: "desc", sort: "size" };
  if (view === "title") return { ...filters, direction: "asc", sort: "title" };
  return filters;
}

/** One page of the library, as the server sends it. */
export const LIBRARY_PAGE = 100;

/**
 * The shelves of a list: every page is chunked on its own, so "Meer laden" adds shelves and never moves a title
 * of a shelf that is already there.
 */
export function libraryShelves<T>(items: readonly T[], available: number, page: number = LIBRARY_PAGE): T[][] {
  const shelves: T[][] = [];
  for (let start = 0; start < items.length; start += page) shelves.push(...chunkShelves(items.slice(start, start + page), available));
  return shelves;
}

const isKnownBytes = (bytes: number | null | undefined): bytes is number => bytes != null && Number.isFinite(bytes) && bytes > 0;

/**
 * The range of one shelf in words, largest first, with the unit on both sizes and what one spine is: "71 GB tot
 * 23,9 GB per film". Every shelf has its own scale, so it says its range.
 */
export function shelfRange(items: ReadonlyArray<{ bytes?: number | null }>, per?: string): string {
  const known = items.map((item) => item.bytes).filter(isKnownBytes);
  if (known.length === 0) return "grootte onbekend";
  const high = formatBytes(Math.max(...known));
  const low = formatBytes(Math.min(...known));
  if (high === low) return high;
  return per ? `${high} tot ${low} per ${per}` : `${high} tot ${low}`;
}

/** What a spine says after its size: "al AV1", the codec still to convert, or that the codec is unknown. */
export function spineDetail(status: DashboardStatus, codec: string | null | undefined): string {
  if (status === "av1") return "al AV1";
  if (status === "unknown") return "codec onbekend";
  return codec && codec !== "Onbekend" && codec !== "unknown" ? formatCodec(codec) : "niet-AV1";
}

/**
 * A title as a spine. The list holds only the current size: of a film that is AV1 already the source size is not
 * known here, so it is a full spine without open space, dimmed.
 */
export function entrySpine(entry: { bytes?: number | null; codec?: string; id: number | string; imageUrl?: string | null; status: DashboardStatus; title: string }): ShelfItem {
  return {
    bytes: entry.bytes ?? null,
    detail: spineDetail(entry.status, entry.codec),
    dimmed: entry.status === "av1",
    key: String(entry.id),
    posterUrl: toArtworkProxyUrl(entry.imageUrl ?? null, "thumb"),
    title: entry.title,
  };
}
