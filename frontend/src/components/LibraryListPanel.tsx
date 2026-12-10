import { useRef, useState, type KeyboardEvent } from "react";
import { LayoutGrid, List } from "lucide-react";

import { formatCodec, formatCount } from "../lib/formatters";
import { toArtworkProxySrcSet, toArtworkProxyUrl } from "../lib/artwork";
import { commonReason, priorityBandLabel, type Av1Share, type LibraryEmptyKind, type LibraryLineTone } from "../lib/libraryRegiePresentation";
import type { DashboardStatus } from "../lib/types";
import { DataRows, EmptyState, Icon, PosterThumb, Tag, type DataColumn } from "./ui";
import "./LibraryWorkspaceRegie.css";

export type LibraryListEntry = {
  /** The whole accessible name, for an entry whose counters are not codec, resolution and size (a series). */
  accessibleName?: string;
  added?: string;
  /** `null` draws no badge on the poster; absent keeps the codec or status badge. */
  badge?: null;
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
  /** Shows the Posters / Lijst switch. */
  compact?: boolean;
  defaultView?: "list" | "posters";
  emptyKind?: LibraryEmptyKind;
  emptyMessage: string;
  error?: string | null;
  hasMore?: boolean;
  items: LibraryListEntry[];
  loadMoreLabel?: string;
  loading?: boolean;
  loadingMore?: boolean;
  meta: string;
  /** A click (not the arrow keys) asks for the detail; the opener is handed over for focus return. */
  onActivate?: (trigger: HTMLElement | null) => void;
  onLoadMore?: () => void;
  onResetFilters?: () => void;
  onRetry?: () => void;
  onSelect: (id: number | string) => void;
  rememberView?: boolean;
  /** The title the operator chose; nothing is marked without a choice. */
  selectedId: number | string | null;
  title: string;
  /** A new query is pending: the previous results stay visible, dimmed, until it resolves. */
  updating?: boolean;
};

const VIEW_KEY = "media-fidelity:library-view";
const SKELETON_POSTERS = 16;
const SKELETON_ROWS = 8;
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

const EMPTY_TITLES: Record<LibraryEmptyKind, string> = {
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
  onLoadMore,
  onResetFilters,
  onRetry,
  onSelect,
  rememberView = false,
  selectedId,
  title,
  updating = false,
}: LibraryListPanelProps) {
  const [view, setView] = useState(() => {
    try {
      const saved = rememberView ? window.localStorage.getItem(VIEW_KEY) : null;
      return saved === "list" || saved === "posters" ? saved : defaultView;
    } catch { return defaultView; }
  });
  const browserRef = useRef<HTMLDivElement>(null);
  function changeView(next: "list" | "posters") {
    setView(next);
    if (rememberView) {
      try { window.localStorage.setItem(VIEW_KEY, next); }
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

    if (view === "posters" && normalizedKey === "arrowright") {
      nextIndex = Math.min(currentIndex + 1, buttons.length - 1);
    } else if (view === "posters" && normalizedKey === "arrowleft") {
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
        {item.score != null ? (
          <span className="bib-score" title={scoreLabel(item, " · ")}>
            <span className="bib-score__value">{item.score}</span>
            {priorityBandLabel(item.scoreBand) ? <span className="bib-score__band">{priorityBandLabel(item.scoreBand)}</span> : null}
          </span>
        ) : null}
      </>,
      width: "44%",
    },
    { header: "Type", key: "kind", render: (item) => item.kind ?? "Media" },
    { header: columnLabels?.codec ?? "Codec", key: "codec", render: (item) => item.codec ?? "Onbekend" },
    { header: "Status", key: "status", render: (item) => <span className={`bib-status bib-status--${item.status}`}>{statusLabel(item.status)}</span> },
    { header: columnLabels?.resolution ?? "Resolutie", key: "resolution", render: (item) => item.resolution ?? "-" },
    { align: "end", header: columnLabels?.size ?? "Grootte", key: "size", render: (item) => item.size ?? "-" },
  ];
  const showsShare = view === "posters" && items.some((item) => item.share);

  return (
    <section className="bib-list" aria-label={title}>
      <header className="bib-list__head">
        <h2>{title}</h2>
        <p className="bib-list__count">{meta}</p>
        {updating && items.length > 0 ? <p aria-live="polite" className="bib-list__updating" role="status">Bijwerken…</p> : null}
        {view === "list" && shared ? (
          <p className="bib-list__legend">Reden bij {formatCount(shared.count)} van de {formatCount(shared.total)} getoonde bestanden: <span className="bib-list__legend-reason">{shared.reason}</span></p>
        ) : null}
        {compact ? <div className="bib-seg" role="group" aria-label="Bibliotheekweergave">
          <button type="button" aria-label="Posterweergave" aria-pressed={view === "posters"} onClick={() => changeView("posters")}><Icon icon={LayoutGrid} /> Posters</button>
          <button type="button" aria-label="Lijstweergave" aria-pressed={view === "list"} onClick={() => changeView("list")}><Icon icon={List} /> Lijst</button>
        </div> : null}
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
          <div aria-busy="true" className={view === "posters" ? "bib-grid" : "bib-skeleton-rows"}>
            <span className="ds-visually-hidden" role="status">Bibliotheek laden...</span>
            {Array.from({ length: view === "posters" ? SKELETON_POSTERS : SKELETON_ROWS }, (_, index) => (
              <span aria-hidden="true" className={view === "posters" ? "bib-skeleton-poster" : "bib-skeleton-row"} key={index} />
            ))}
          </div>
        ) : (
          <EmptyState
            action={emptyKind === "filters" && onResetFilters ? <button className="ds-button" onClick={onResetFilters} type="button">Filters wissen</button> : undefined}
            title={EMPTY_TITLES[emptyKind]}
          >
            {emptyKind === "unsynced"
              ? "Er is nog geen geslaagde synchronisatie met Sonarr en Radarr geweest. Dat is niet hetzelfde als een lege bibliotheek; bekijk de synchronisatiestatus bij Instellingen."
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
          {view === "posters" ? (
            <div className="bib-grid">
              {items.map((item) => {
                const isSelected = item.id === selectedId;
                return (
                  <button
                    aria-label={toAccessibleItemLabel(item, true)}
                    aria-pressed={isSelected}
                    className="bib-card"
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
                      {item.share ? <span aria-hidden="true" className="bib-share"><span style={{ width: `${item.share.percent}%` }} /></span> : null}
                    </span>
                    {/* The title is text, so a card is recognisable while its image loads; the full title stays in `title`. */}
                    <span className="bib-card__title">{item.title}</span>
                    <span className={item.lineTone ? `bib-card__line bib-card__line--${item.lineTone}` : "bib-card__line"}>
                      {item.line ?? [item.kind, statusLabel(item.status)].filter(Boolean).join(" · ")}
                    </span>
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
      {items.length > 0 ? (
        <p className="bib-list__foot">
          {showsShare ? <span>De groene streep toont welk deel van de titel al AV1 is.</span> : null}
          <span className="bib-list__keys">Navigeer met de pijltjestoetsen · Enter opent het dossier</span>
        </p>
      ) : null}
    </section>
  );
}
