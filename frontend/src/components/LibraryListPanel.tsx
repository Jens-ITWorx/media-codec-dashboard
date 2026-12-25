import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { formatBytes, formatCodec, formatCount } from "../lib/formatters";
import { toArtworkProxySrcSet, toArtworkProxyUrl } from "../lib/artwork";
import {
  commonReason, isShelfView, LIBRARY_VIEW_KEY, LIBRARY_VIEW_LABELS, normalizeLibraryView, priorityBandLabel,
  type Av1Share, type LibraryEmptyKind, type LibraryLineTone, type LibraryView,
} from "../lib/libraryRegiePresentation";
import type { DashboardStatus } from "../lib/types";
import { LibraryShelves } from "./LibraryShelves";
import { DataRows, EmptyState, PosterThumb, Tag, type DataColumn } from "./ui";
import "./LibraryWorkspaceRegie.css";

export type LibraryListEntry = {
  /** The whole accessible name, for an entry whose counters are not codec, resolution and size (a series). */
  accessibleName?: string;
  added?: string;
  /** `null` draws no badge on the poster; absent keeps the codec or status badge. */
  badge?: null;
  /** The real file size, the width of the spine; null or absent is unknown. */
  bytes?: number | null;
  codec?: string;
  id: number | string;
  imageUrl?: string | null;
  kind?: string;
  /** The line under the title of a poster: the most important status, with the type where the list mixes types. */
  line?: string;
  lineTone?: LibraryLineTone;
  /** Why a codec chance holds its position; a reason most rows share is said once above the list, any other one on its row. */
  reason?: string;
  resolution?: string;
  score?: number | null;
  scoreBand?: string | null;
  /** AV1 share from the payload; absent or null draws no bar. */
  share?: Av1Share | null;
  size?: string;
  status: DashboardStatus;
  title: string;
  /** A new query is pending: the previous results stay visible, dimmed, until it resolves. */
  updating?: boolean;
};

type LibraryListPanelProps = {
  /** Other headings for the three counters of a row, where they are not codec, resolution and size (a series). */
  columnLabels?: { codec: string; resolution: string; size: string };
  /** Shows the switch between the views. */
  compact?: boolean;
  /** The view before the operator chose one; "posters" is the old name of covers. */
  defaultView?: LibraryView | "posters";
  emptyKind?: LibraryEmptyKind;
  emptyMessage: string;
  error?: string | null;
  hasMore?: boolean;
  items: LibraryListEntry[];
  loadMoreLabel?: string;
  loading?: boolean;
  loadingMore?: boolean;
  meta: string;
  /** A click (not the arrow keys) asks for the detail; the opener is handed over for focus return. On a shelf every choice does. */
  onActivate?: (trigger: HTMLElement | null) => void;
  /** A chosen spine was let go: Escape or a second click. */
  onDeselect?: () => void;
  /** The view is held by the caller: the view to show and where a choice goes. Without it the panel keeps its own. */
  onViewChange?: (view: LibraryView) => void;
  view?: LibraryView;
  /** The views this list offers, in the order of the switch. */
  views?: readonly LibraryView[];
  /** One line under the switch, about what the views can show. */
  viewNote?: string;
  onLoadMore?: () => void;
  onResetFilters?: () => void;
  onRetry?: () => void;
  onSelect: (id: number | string) => void;
  rememberView?: boolean;
  /** What one spine on a shelf is: "film" (the default) or "bestand" where films and episodes mix. */
  shelfUnit?: string;
  /** On the shelves: the block with the chosen title, placed in the flow under the shelf of the chosen spine. */
  shelfPick?: ReactNode;
  viewSlot?: HTMLElement | null;
  /** The title the operator chose; nothing is marked without a choice. */
  selectedId: number | string | null;
  title: string;
  /** A new query is pending: the previous results stay visible, dimmed, until it resolves. */
  updating?: boolean;
};

const SKELETON_POSTERS = 16;
const SKELETON_ROWS = 8;
const SKELETON_SHELVES = 3;
const COVER_VIEWS: readonly LibraryView[] = ["covers", "list"];
/** How wide a grid cell is drawn: three per row on a phone, five up to 1180 px, a narrower cell beside the detail. */
const GRID_SIZES = "(max-width: 780px) 33vw, (max-width: 1180px) 20vw, 160px";

function statusLabel(status: DashboardStatus): string {
  if (status === "av1") {
    return "AV1";
  }

  if (status === "non-av1") {
    return "Niet-AV1";
  }

  return "Onbekend";
}

/** "Codeckans 92, Kritiek": the band in words, left out when it is not a known band. */
function scoreLabel(item: LibraryListEntry, separator: string): string {
  const band = priorityBandLabel(item.scoreBand);
  return `Codeckans ${item.score}${band ? `${separator}${band}` : ""}`;
}

/**
 * `withLine` adds what the line under a poster says and the name does not say yet, so what is shown there is
 * also announced, once. An unknown codec is said once, as "Codec onbekend".
 */
function toAccessibleItemLabel(item: LibraryListEntry, withLine = false): string {
  if (item.accessibleName) return item.accessibleName;
  const parts = [
    item.title,
    item.kind,
    item.codec && item.codec !== "Onbekend" ? `Codec ${item.codec}` : undefined,
    item.status === "unknown" ? "Codec onbekend" : statusLabel(item.status),
    item.resolution ? `Resolutie ${item.resolution}` : undefined,
    item.size ? `Grootte ${item.size}` : undefined,
    item.score != null ? scoreLabel(item, ", ") : undefined,
  ].filter((part): part is string => Boolean(part));
  const said = new Set(parts.map((part) => part.toLocaleLowerCase("nl-BE")));
  const fromLine = withLine && item.line ? item.line.split(" · ").filter((part) => !said.has(part.toLocaleLowerCase("nl-BE"))) : [];
  return [...parts, ...fromLine].join(", ");
}

/** What the library says before its first successful sync (also on the wall). */
export const UNSYNCED_LIBRARY_TEXT = "Er is nog geen geslaagde synchronisatie met Sonarr en Radarr geweest. Dat is niet hetzelfde als een lege bibliotheek; bekijk de synchronisatiestatus bij Instellingen.";

export const EMPTY_TITLES: Record<LibraryEmptyKind, string> = {
  filters: "Geen titels voor deze filters",
  none: "Geen titels in deze bibliotheek",
  unsynced: "De bibliotheek is nog niet gesynchroniseerd",
};

export function LibraryListPanel({
  columnLabels,
  compact = false,
  defaultView = "list",
  emptyKind = "none",
  emptyMessage,
  error = null,
  hasMore = false,
  items,
  loadMoreLabel = "Meer laden",
  loading = false,
  loadingMore = false,
  meta,
  onActivate,
  onDeselect,
  onLoadMore,
  onResetFilters,
  onRetry,
  onSelect,
  onViewChange,
  rememberView = false,
  view: heldView,
  viewNote,
  views = COVER_VIEWS,
  viewSlot,
  selectedId,
  shelfPick,
  shelfUnit,
  title,
  updating = false,
}: LibraryListPanelProps) {
  const [ownView, setOwnView] = useState(() => {
    const fallback = normalizeLibraryView(defaultView, views);
    try {
      return normalizeLibraryView(rememberView ? window.localStorage.getItem(LIBRARY_VIEW_KEY) : null, views, fallback);
    } catch { return fallback; }
  });
  const view = heldView ?? ownView;
  const onShelf = isShelfView(view);
  const browserRef = useRef<HTMLDivElement>(null);
  function changeView(next: LibraryView) {
    if (onViewChange) {
      onViewChange(next);
      return;
    }
    setOwnView(next);
    if (rememberView) {
      try { window.localStorage.setItem(LIBRARY_VIEW_KEY, next); }
      catch { /* The view remains usable when browser storage is unavailable. */ }
    }
  }
  const hasVisibleSelection = items.some((item) => item.id === selectedId);
  const tabIndexFor = (item: LibraryListEntry): number => (item.id === selectedId || (!hasVisibleSelection && item.id === items[0]?.id) ? 0 : -1);

  function handleListKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }

    const target = event.target;

    if (!(target instanceof HTMLButtonElement) || !target.matches("[data-library-item]")) {
      return;
    }

    const normalizedKey = event.key.toLowerCase();
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-library-item]"));
    const currentIndex = buttons.indexOf(target);
    let nextIndex: number | null = null;

    if (view === "covers" && normalizedKey === "arrowright") {
      nextIndex = Math.min(currentIndex + 1, buttons.length - 1);
    } else if (view === "covers" && normalizedKey === "arrowleft") {
      nextIndex = Math.max(currentIndex - 1, 0);
    } else if (normalizedKey === "arrowdown" || normalizedKey === "j") {
      nextIndex = Math.min(currentIndex + 1, buttons.length - 1);
    } else if (normalizedKey === "arrowup" || normalizedKey === "k") {
      nextIndex = Math.max(currentIndex - 1, 0);
    } else if (normalizedKey === "home") {
      nextIndex = 0;
    } else if (normalizedKey === "end") {
      nextIndex = buttons.length - 1;
    }

    if (nextIndex === null || nextIndex === currentIndex) {
      return;
    }

    event.preventDefault();
    const nextButton = buttons[nextIndex];
    const nextItem = items[nextIndex];
    nextButton.focus();
    nextButton.scrollIntoView?.({ block: "nearest" });
    onSelect(nextItem.id);
  }

  function choose(item: LibraryListEntry) {
    onSelect(item.id);
    const index = items.indexOf(item);
    onActivate?.(browserRef.current?.querySelectorAll<HTMLElement>("[data-library-item]")[index] ?? null);
  }

  // A shelf moves focus before it chooses: the spine that has focus is the opener. Escape and a second click let go.
  function chooseSpine(item: LibraryListEntry | null) {
    if (item === null) {
      onDeselect?.();
      return;
    }
    onSelect(item.id);
    const active = document.activeElement;
    onActivate?.(active instanceof HTMLElement && browserRef.current?.contains(active) ? active : null);
  }

  // The reason most rows share is said once, above the rows; a row only shows a reason that differs from it.
  const shared = commonReason(items);
  const rowReason = (item: LibraryListEntry): string | undefined => (item.reason && item.reason !== shared?.reason ? item.reason : undefined);
  const retry = onRetry ? <button className="ds-button" onClick={onRetry} type="button">Opnieuw</button> : null;
  const columns: DataColumn<LibraryListEntry>[] = [
    {
      header: "Titel",
      key: "title",
      render: (item) => <>
        <PosterThumb src={toArtworkProxyUrl(item.imageUrl, "thumb")} title={item.title} />
        <span className="bib-cell">
          <span className="bib-cell__name">{item.title}</span>
          {rowReason(item) ? <span className="bib-cell__tag"><Tag>{rowReason(item)}</Tag></span> : null}
        </span>
      </>,
      width: "44%",
    },
    // Grootste besparing ranks its files: the score has a column of its own, with its name above it.
    ...(items.some((item) => item.score != null) ? [{
      header: "Codeckans",
      key: "score",
      render: (item: LibraryListEntry) => item.score == null ? "-" : (
        <span className="bib-score" title={scoreLabel(item, " · ")}>
          <span className="bib-score__value">{item.score}</span>{" "}
          {priorityBandLabel(item.scoreBand) ? <span className="bib-score__band">{priorityBandLabel(item.scoreBand)}</span> : null}
        </span>
      ),
    }] : []),
    { header: "Type", key: "kind", render: (item) => item.kind ?? "Media" },
    // The codec already says AV1 or not; its colour carries the status, so no second column repeats it.
    { header: columnLabels?.codec ?? "Codec", key: "codec", render: (item) => <span className={`bib-status bib-status--${item.status}`} title={statusLabel(item.status)}>{item.codec ?? "Onbekend"}</span> },
    { header: columnLabels?.resolution ?? "Resolutie", key: "resolution", render: (item) => item.resolution ?? "-" },
    { align: "end", header: columnLabels?.size ?? "Grootte", key: "size", render: (item) => item.size ?? "-" },
  ];
  const viewSwitch = compact ? <div className="bib-seg" role="group" aria-label="Bibliotheekweergave">
          {views.map((option) => (
            <button aria-pressed={view === option} key={option} onClick={() => changeView(option)} type="button">{LIBRARY_VIEW_LABELS[option]}</button>
          ))}
        </div> : null;
  const showsShare = view === "covers" && items.some((item) => item.share);
  const skeleton = onShelf
    ? { className: "bib-skeleton-shelves", count: SKELETON_SHELVES, item: "bib-skeleton-shelf" }
    : view === "covers"
      ? { className: "bib-grid", count: SKELETON_POSTERS, item: "bib-skeleton-poster" }
      : { className: "bib-skeleton-rows", count: SKELETON_ROWS, item: "bib-skeleton-row" };

  return (
    <section className="bib-list" aria-label={title}>
      <header className="bib-list__head">
        <h2 className="ds-visually-hidden">{title}</h2>
        <p className="bib-list__count ds-visually-hidden">{meta}</p>
        {updating && items.length > 0 ? <p aria-live="polite" className="bib-list__updating" role="status">Bijwerken…</p> : null}
        {view === "list" && shared ? (
          <p className="bib-list__legend">Reden bij {formatCount(shared.count)} van de {formatCount(shared.total)} getoonde bestanden: <span className="bib-list__legend-reason">{shared.reason}</span></p>
        ) : null}
        {viewSlot ? createPortal(viewSwitch, viewSlot) : viewSwitch}
        {viewNote ? <p className="bib-list__note">{viewNote}</p> : null}
      </header>
      {error && items.length > 0 ? (
        <div className="bib-stale">
          <p role="status">{error} De laatste beschikbare resultaten blijven zichtbaar.</p>
          {retry}
        </div>
      ) : null}
      {items.length === 0 ? (
        error ? (
          <div className="bib-error">
            <p role="alert">{error}</p>
            {retry}
          </div>
        ) : loading ? (
          // Placeholders in the final layout; one announcement, the shapes are decoration.
          <div aria-busy="true" className={skeleton.className}>
            <span className="ds-visually-hidden" role="status">Bibliotheek laden...</span>
            {Array.from({ length: skeleton.count }, (_, index) => <span aria-hidden="true" className={skeleton.item} key={index} />)}
          </div>
        ) : (
          <EmptyState
            action={emptyKind === "filters" && onResetFilters ? <button className="ds-button" onClick={onResetFilters} type="button">Filters wissen</button> : undefined}
            title={EMPTY_TITLES[emptyKind]}
          >
            {emptyKind === "unsynced"
              ? UNSYNCED_LIBRARY_TEXT
              : emptyMessage}
          </EmptyState>
        )
      ) : (
        <div
          aria-busy={updating || undefined}
          aria-label={`${title} titels`}
          className={updating ? "bib-browser bib-browser--updating" : "bib-browser"}
          onKeyDown={handleListKeyDown}
          ref={browserRef}
          role="group"
        >
          {onShelf ? (
            <LibraryShelves items={items} onSelect={chooseSpine} per={shelfUnit} pick={shelfPick} selectedId={selectedId} />
          ) : view === "covers" ? (
            <div className="bib-grid">
              {items.map((item) => {
                const isSelected = item.id === selectedId;
                return (
                  <button
                    aria-label={toAccessibleItemLabel(item, true)}
                    aria-pressed={isSelected}
                    className="bib-card ds-reveal-host"
                    data-library-item
                    key={item.id}
                    onClick={() => choose(item)}
                    tabIndex={tabIndexFor(item)}
                    title={item.title}
                    type="button"
                  >
                    <span className="bib-card__poster">
                      <PosterThumb
                        badge={item.badge === null ? undefined : formatCodec(item.codec) ?? statusLabel(item.status)}
                        size="grid"
                        sizes={GRID_SIZES}
                        src={toArtworkProxyUrl(item.imageUrl, "card")}
                        srcSet={toArtworkProxySrcSet(item.imageUrl)}
                        title={item.title}
                        titled
                      />
                      {item.share ? <span aria-hidden="true" className="bib-share"><span style={{ width: `${100 * item.share.done / item.share.total}%` }} /></span> : null}
                    </span>
                    {/* The title is text, so a card is recognisable while its image loads; the full title stays in `title`. */}
                    <span className="bib-card__title ds-reveal-row">{item.title}</span>
                    <span className={`bib-card__line ds-reveal-row bib-card__line--${item.lineTone ?? "normal"}`}>
                      {item.line ?? [item.kind, statusLabel(item.status)].filter(Boolean).join(" · ")}
                      {/* Hybride v3: the size of the file beside its state, as on the mockup ("AV1 · 21,4 GB"). */}
                      {item.bytes != null ? <span className="bib-card__size"> · {formatBytes(item.bytes)}</span> : null}
                    </span>
                    {item.share ? <span className="bib-card__share ds-reveal-row" aria-hidden="true">
                      {item.share.done < item.share.total && item.share.percent === 100 ? ">99" : item.share.done > 0 && item.share.percent === 0 ? "<1" : item.share.percent}%
                    </span> : null}
                  </button>
                );
              })}
            </div>
          ) : (
            <DataRows
              caption={`${title} titels`}
              columns={columns}
              groups={[{ key: "all", rows: items }]}
              onSelect={choose}
              rowOpens
              rowKey={(item) => String(item.id)}
              // The row's own reason is part of its name, also where the shared reason is said once above the list.
              selectProps={(item) => ({ "aria-label": [toAccessibleItemLabel(item), item.reason ? `Reden: ${item.reason}` : null].filter(Boolean).join(", "), "data-library-item": "", tabIndex: tabIndexFor(item) })}
              selectedKey={selectedId === null ? null : String(selectedId)}
            />
          )}
          {hasMore && onLoadMore ? (
            <button
              className="ds-button bib-more"
              disabled={loadingMore}
              onClick={onLoadMore}
              type="button"
            >
              {loadingMore ? "Meer laden…" : loadMoreLabel}
            </button>
          ) : null}
        </div>
      )}
      {/* No shelf to stand under (an empty or failed page): the chosen title still has its block. */}
      {items.length === 0 && onShelf ? shelfPick : null}
      {items.length > 0 ? (
        <p className="bib-list__foot ds-reveal-sec">
          {showsShare ? <span>De koperen streep toont welk deel van de titel al AV1 is.</span> : null}
          <span className="bib-list__keys">{onShelf ? "Navigeer met de pijltjestoetsen · Esc laat de gekozen rug los" : "Navigeer met de pijltjestoetsen · Enter opent het dossier"}</span>
        </p>
      ) : null}
    </section>
  );
}
