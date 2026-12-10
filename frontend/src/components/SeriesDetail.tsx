import { useId, useState } from "react";

import { toArtworkProxyUrl } from "../lib/artwork";
import { countWords, formatCount, formatDateTime, toInitials } from "../lib/formatters";
import { defaultOpenSeason, episodeTech, groupEpisodesBySeason, type EpisodeTech } from "../lib/seriesSeasons";
import type { SeriesLibraryItem } from "../lib/types";
import { Artwork } from "./Artwork";
import { Tag } from "./ui";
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
  const openSeason = defaultOpenSeason(seasons);
  const posterUrl = toArtworkProxyUrl(item.posterUrl, "detail");

  return (
    <aside className="panel detail-panel detail-panel--series" aria-label="Seriedetails">
      <div className="detail-stack">
        {error ? <p className="browser-panel__stale-warning" role="status">{error} De laatste beschikbare afleveringen blijven zichtbaar.</p> : null}
        <header className="detail-hero detail-hero--wide">
          <div className="detail-hero__artwork" aria-hidden="true"><Artwork fallback="" src={toArtworkProxyUrl(item.backdropUrl ?? item.posterUrl, "detail")} /></div>
          <div className="detail-poster detail-poster--series" aria-hidden="true">
            <Artwork fallback={toInitials(item.title)} src={posterUrl} />
          </div>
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
            {seasons.map((season) => {
              const sharedTech = TECH_ORDER.map((key) => season.shared[key]).filter((value): value is string => value !== undefined);
              return (
                <details className="episode-season" key={`${item.id}:${season.key}`} open={season.key === openSeason}>
                  <summary>
                    <span className="episode-season__title">
                      <strong>
                        {[
                          season.label,
                          countWords(season.total, "aflevering", "afleveringen"),
                          `${formatCount(season.av1)} AV1`,
                          season.visible.length !== season.total ? `${formatCount(season.visible.length)} getoond` : null,
                        ].filter(Boolean).join(" · ")}
                      </strong>
                      {sharedTech.length > 0 ? <small>{sharedTech.join(" · ")}</small> : null}
                    </span>
                    <span aria-hidden="true" className="episode-season__bar"><span style={{ inlineSize: `${season.total > 0 ? Math.round((season.av1 / season.total) * 100) : 0}%` }} /></span>
                  </summary>
                  <ul className="episode-season__rows">
                    {season.visible.map((episode) => {
                      const tech = episodeTech(episode);
                      const own = TECH_ORDER.filter((key) => season.shared[key] === undefined).map((key) => tech[key]);
                      return (
                        <li key={episode.id} className="episode-list__row">
                          <strong>{episode.secondaryTitle ?? `Aflevering ${episode.id}`}</strong>
                          <Tag tone={episode.status === "av1" ? "ok" : episode.status === "non-av1" ? "warning" : "unknown"}>
                            {episode.status === "av1" ? "AV1" : episode.status === "non-av1" ? "Niet-AV1" : "Controleren"}
                          </Tag>
                          {own.length > 0 ? <span className="episode-list__tech">{own.join(" · ")}</span> : null}
                        </li>
                      );
                    })}
                  </ul>
                </details>
              );
            })}
          </div>
        </section>
      </div>
    </aside>
  );
}
