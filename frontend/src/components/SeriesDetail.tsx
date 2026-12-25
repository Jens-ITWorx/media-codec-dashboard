import { useId, useRef, useState, type KeyboardEvent } from "react";

import { toArtworkProxyUrl } from "../lib/artwork";
import { countWords, formatBytes, formatCount, formatDateTime } from "../lib/formatters";
import { shelfRange, spineDetail } from "../lib/libraryRegiePresentation";
import { episodeTech, groupEpisodesBySeason, type EpisodeTech } from "../lib/seriesSeasons";
import type { DashboardItem, SeriesLibraryItem } from "../lib/types";
import { Artwork, DetailPoster } from "./Artwork";
import { Shelf, Tag, type ShelfItem } from "./ui";
import {
  getSegmentedPanelId,
  getSegmentedTabId,
  SegmentedTabs,
  type SegmentedTabOption,
} from "./SegmentedTabs";

type SeriesDetailProps = {
  error?: string | null;
  item: SeriesLibraryItem | null;
  loading?: boolean;
};

type InventoryView = "all" | "av1" | "non-av1" | "unknown";

const TECH_ORDER: Array<keyof EpisodeTech> = ["codec", "resolution", "profile"];

type InventorySelection = {
  seriesId: string;
  view: InventoryView;
};

const EPISODE_NUMBER = /S\d{1,3}E(\d{1,3})/i;
const STATUS_WORDS = { av1: "AV1", "non-av1": "Niet-AV1", unknown: "Controleren" } as const;

const episodeTitle = (episode: DashboardItem): string => episode.secondaryTitle ?? `Aflevering ${episode.id}`;

/** An episode as a spine: its real size, its number upright on the spine, dimmed when it is AV1 already. */
function episodeSpine(episode: DashboardItem): ShelfItem {
  const number = EPISODE_NUMBER.exec(episode.secondaryTitle ?? "")?.[1];
  return {
    bytes: episode.sizeBytes ?? null,
    detail: spineDetail(episode.status, episode.codecNormalized),
    dimmed: episode.status === "av1",
    key: String(episode.id),
    ...(number ? { short: String(Number(number)) } : {}),
    title: episodeTitle(episode),
  };
}

/** The fixed block under the seasons: what the chosen episode is, in words. */
function EpisodePick({ episode, onClose }: { episode: DashboardItem; onClose: () => void }) {
  const tech = episodeTech(episode);
  return <>
    <div className="series-pick__top">
      <p className="series-pick__title">{episodeTitle(episode)}</p>
      <button aria-keyshortcuts="Escape" className="ds-button" onClick={onClose} title="Sluiten (Esc)" type="button">Sluiten</button>
    </div>
    <dl className="series-pick__facts">
      <div><dt>Status</dt><dd><Tag tone={episode.status === "av1" ? "ok" : episode.status === "non-av1" ? "warning" : "unknown"}>{STATUS_WORDS[episode.status]}</Tag></dd></div>
      <div><dt>Grootte</dt><dd>{episode.sizeBytes != null && episode.sizeBytes > 0 ? formatBytes(episode.sizeBytes) : "grootte onbekend"}</dd></div>
      <div><dt>Codec</dt><dd>{tech.codec}</dd></div>
      <div><dt>Resolutie</dt><dd>{tech.resolution}</dd></div>
      <div><dt>Profiel</dt><dd>{tech.profile}</dd></div>
    </dl>
  </>;
}

function toDefaultInventoryView(item: SeriesLibraryItem): InventoryView {
  if (item.backlogCount > 0) {
    return "non-av1";
  }

  if (item.unknownCount > 0) {
    return "unknown";
  }

  return "all";
}

function buildInventoryTabs(item: SeriesLibraryItem): Array<SegmentedTabOption<InventoryView>> {
  const options: Array<SegmentedTabOption<InventoryView>> = [];

  if (item.backlogCount > 0) {
    options.push({ label: "Niet-AV1", value: "non-av1" });
  }

  if (item.unknownCount > 0) {
    options.push({ label: "Onbekende codec", value: "unknown" });
  }

  if (item.av1Count > 0) {
    options.push({ label: "AV1 aanwezig", value: "av1" });
  }

  options.push({ label: "Alle afleveringen", value: "all" });
  return options;
}

export function SeriesDetail({ error = null, item, loading = false }: SeriesDetailProps) {
  const [inventorySelection, setInventorySelection] = useState<InventorySelection | null>(null);
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const shelvesRef = useRef<HTMLDivElement>(null);
  const tabSetId = useId();
  const inventoryTabs = item ? buildInventoryTabs(item) : [];
  const requestedInventoryView =
    item && inventorySelection?.seriesId === item.id ? inventorySelection.view : null;
  const activeInventoryView = !item
    ? "all"
    : !requestedInventoryView || !inventoryTabs.some((option) => option.value === requestedInventoryView)
      ? toDefaultInventoryView(item)
      : requestedInventoryView;

  if (!item) {
    return (
      <aside aria-live="polite" className="panel detail-panel detail-panel--series">
        {loading ? <p className="detail-empty" role="status">Afleveringen laden…</p> : null}
        {!loading && error ? <p className="detail-empty" role="alert">{error}</p> : null}
        {!loading && !error ? <p className="detail-empty">Selecteer een serie om de codecs en afleveringen te bekijken.</p> : null}
      </aside>
    );
  }

  const visibleEpisodes = item.items.filter((episode) => {
    if (activeInventoryView === "all") {
      return true;
    }

    return episode.status === activeInventoryView;
  });
  const seasons = groupEpisodesBySeason(item.items, visibleEpisodes);
  const picked = visibleEpisodes.find((episode) => String(episode.id) === pickedKey) ?? null;
  // Letting go: the block empties and focus returns to the spine that was chosen.
  const letGo = () => {
    const spine = shelvesRef.current?.querySelector<HTMLElement>('.ds-spine[aria-pressed="true"]');
    setPickedKey(null);
    spine?.focus();
  };
  // Escape with an episode chosen belongs to that choice; the block around the detail keeps it only otherwise.
  const escape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || !picked) return;
    event.preventDefault();
    letGo();
  };

  return (
    <aside className="panel detail-panel detail-panel--series" aria-label="Seriedetails">
      <div className="detail-stack">
        {error ? <p className="browser-panel__stale-warning" role="status">{error} De laatste beschikbare afleveringen blijven zichtbaar.</p> : null}
        <header className="detail-hero detail-hero--wide">
          <div className="detail-hero__artwork" aria-hidden="true"><Artwork fallback="" src={toArtworkProxyUrl(item.backdropUrl ?? item.posterUrl, "detail")} /></div>
          <DetailPoster className="detail-poster detail-poster--series" title={item.title} url={item.posterUrl} />
          <div className="detail-hero__copy">
            <div className="detail-hero__meta">
              <span className={`status-pill status-pill--${item.status}`}>
                {item.backlogCount > 0 ? "Bevat niet-AV1" : item.unknownCount > 0 ? "Codec controleren" : "AV1 aanwezig"}
              </span>
              <span className="detail-chip">Seriebibliotheek</span>
            </div>
            <h2>{item.title}</h2>
          </div>
        </header>
        <section className="series-stats" aria-label="Codecs in deze serie">
          <article className="series-stats__card">
            <span>Afleveringen</span>
            <strong>{item.episodeCount}</strong>
          </article>
          <article className="series-stats__card">
            <span>AV1</span>
            <strong>{item.av1Count}</strong>
          </article>
          <article className="series-stats__card">
            <span>Niet-AV1</span>
            <strong>{item.backlogCount}</strong>
          </article>
          <article className="series-stats__card">
            <span>Onbekend</span>
            <strong>{item.unknownCount}</strong>
          </article>
        </section>
        <section className="panel panel--subtle series-inventory">
          <div className="panel__header panel__header--stacked">
            <div>
              <h3>Afleveringen</h3>
              <p className="panel__support">
                Laatste import: {formatDateTime(item.latestImportedAt)}
                <span> | </span>
                {visibleEpisodes.length} van {item.episodeCount} afleveringen getoond
              </p>
            </div>
          </div>
          <SegmentedTabs
            activeValue={activeInventoryView}
            ariaLabel="Afleveringenweergave"
            idPrefix={tabSetId}
            onChange={(view) => setInventorySelection({ seriesId: item.id, view })}
            options={inventoryTabs}
            variant="inventory"
          />
          <div
            aria-labelledby={getSegmentedTabId(tabSetId, activeInventoryView)}
            className="episode-list episode-list--scrollable"
            id={getSegmentedPanelId(tabSetId, activeInventoryView)}
            role="tabpanel"
            tabIndex={0}
          >
            <div className="series-seasons" onKeyDown={escape} ref={shelvesRef}>
              {seasons.map((season) => {
                const sharedTech = TECH_ORDER.map((key) => season.shared[key]).filter((value): value is string => value !== undefined);
                const spines = season.visible.map(episodeSpine);
                const range = shelfRange(spines, "aflevering");
                return (
                  <section className="series-season" key={`${item.id}:${season.key}`}>
                    <h4 className="series-season__title">
                      {[
                        season.label,
                        countWords(season.total, "aflevering", "afleveringen"),
                        `${formatCount(season.av1)} AV1`,
                        season.visible.length !== season.total ? `${formatCount(season.visible.length)} getoond` : null,
                      ].filter(Boolean).join(" · ")}
                    </h4>
                    <p className="series-season__meta">
                      <span aria-hidden="true">{range}</span>
                      {sharedTech.length > 0 ? <span>{sharedTech.join(" · ")}</span> : null}
                    </p>
                    <Shelf
                      items={spines}
                      label={`${season.label}: ${range}`}
                      onSelect={(key) => (key === null ? letGo() : setPickedKey(key))}
                      selectedKey={picked ? String(picked.id) : null}
                      size="season"
                    />
                  </section>
                );
              })}
            </div>
          </div>
          <section aria-label="Gekozen aflevering" className={picked ? "series-pick series-pick--open" : "series-pick"} onKeyDown={escape}>
            {picked ? <EpisodePick episode={picked} onClose={letGo} /> : <p className="series-pick__empty">Kies een rug om de aflevering te bekijken.</p>}
          </section>
        </section>
      </div>
    </aside>
  );
}
