import { useEffect, useId, useState } from "react";

import { useMediaOutcome } from "../hooks/useMediaOutcome";
import { toArtworkProxyUrl } from "../lib/artwork";
import { formatBytes, formatDateTime, formatTitleCase, formatCodec } from "../lib/formatters";
import { ownReasons } from "../lib/priorityReasons";
import type { DashboardItem } from "../lib/types";
import { Artwork, DetailPoster } from "./Artwork";
import { LedgerEvidence } from "./LedgerEvidence";
import { MediaTimeline } from "./MediaTimeline";
import { MediaEvidenceHeader } from "./MediaEvidenceHeader";
import { QueueDecisionControl } from "./QueueDecisionControl";
import { getSegmentedPanelId, getSegmentedTabId, SegmentedTabs } from "./SegmentedTabs";

type MediaDetailProps = {
  item: DashboardItem | null;
  onOpenQuality?: () => void;
  /** After a local queue decision is stored: read the library and the signal again. */
  onDecisionSaved?: () => void;
};

function toConversionReadiness(item: DashboardItem): string {
  if (item.status === "av1") {
    return "Al AV1, geen omzetting nodig. Geverifieerd is het pas na een kwaliteitscontrole.";
  }

  if (item.status === "non-av1") {
    return "Deze codec kan mogelijk kleiner. Alleen goedgekeurd bronbewijs geeft toegang tot AV1-verwerking.";
  }

  return "Controleer eerst de onbekende codec voordat je verwerking beoordeelt.";
}

function statusLabel(status: DashboardItem["status"]): string {
  if (status === "av1") {
    return "AV1 aanwezig";
  }

  if (status === "non-av1") {
    return "Niet-AV1";
  }

  return "Onbekende codec";
}

function priorityBandLabel(item: DashboardItem): string {
  if (!item.priorityBand) {
    return "Niet beoordeeld";
  }

  return { low: "Laag", medium: "Gemiddeld", high: "Hoog", critical: "Kritiek" }[item.priorityBand];
}

const HERO_REASONS = 3;

type DetailView = "details" | "conversion" | "evidence";

// Codecinfo is folded into Details (Afwerking slice 2): everything else it said already stands in the hero.
const MEDIA_DETAIL_TABS = [
  { label: "Details", value: "details" },
  { label: "Besluit", value: "conversion" },
  { label: "Geschiedenis", value: "evidence" },
] satisfies Array<{ label: string; value: DetailView }>;

export function MediaDetail({ item, onDecisionSaved, onOpenQuality }: MediaDetailProps) {
  const [activeView, setActiveView] = useState<DetailView>("details");
  const tabSetId = useId();
  // The status pill and the readiness line already say what the codec status means; a reason that only restates
  // it is left out (an AV1 file needs no conversion, a known codec other than AV1 may be smaller, an unknown one needs a check).
  const priorityReasons = ownReasons(item?.status, item?.priorityReasons);
  // The hero shows the first reasons; the Besluit tab lists only the ones the hero does not show.
  const heroReasons = priorityReasons.slice(0, HERO_REASONS);
  const moreReasons = priorityReasons.slice(HERO_REASONS);
  // Hybride v3: what the conversion of this file proved, from its bewijsdossier; nothing is shown that is not measured.
  const outcome = useMediaOutcome(item?.id);
  const art = item ? toArtworkProxyUrl(item.backdropUrl ?? item.posterUrl, "detail") : null;

  useEffect(() => {
    setActiveView("details");
  }, [item?.id]);

  return (
    <aside className="panel detail-panel detail-panel--media library-workspace__media-detail" aria-label="Mediadetails">
      {item ? (
        <div className="detail-stack">
          <header className="detail-hero detail-hero--wide">
            <div className="detail-hero__artwork" aria-hidden="true">
              {art ? <img alt="" className="detail-hero__glow" src={art} /> : null}
              <Artwork fallback="" src={art} />
            </div>
            <DetailPoster title={item.title} url={item.posterUrl} />
            <div className="detail-hero__copy">
              <div className="detail-hero__meta">
                <span className={`status-pill status-pill--${item.status}`}>{statusLabel(item.status)}</span>
                <span className="detail-chip">{item.mediaType === "movie" ? "Film" : "Aflevering"}</span>
                <span className="detail-chip">{formatTitleCase(item.source)}</span>
              </div>
              <h2>{item.title}</h2>
              {/* The resolution stands in the strip below; the lead keeps the title context and the profile. */}
              <p className="detail-lead">
                <span>{item.secondaryTitle ?? "Hoofdbestand"}</span>
                <span aria-hidden="true"> | </span>
                <span>{item.qualityProfile ?? "Onbekend profiel"}</span>
              </p>
              <dl className="decision-strip" aria-label="Bestand in het kort">
                <div>
                  <dt>Codec</dt>
                  <dd>{formatCodec(item.codecNormalized) ?? "Onbekend"}</dd>
                </div>
                <div>
                  <dt>Grootte</dt>
                  <dd>{formatBytes(item.sizeBytes)}{outcome?.sourceBytes && outcome.savingPercent != null ? <small> (was {formatBytes(outcome.sourceBytes)})</small> : null}</dd>
                </div>
                {outcome?.savingPercent != null ? <div className="decision-strip__saving">
                  <dt>Besparing</dt>
                  <dd>−{outcome.savingPercent}{"\u202f"}%</dd>
                </div> : null}
                {outcome?.score != null ? <div className="decision-strip__quality">
                  <dt>Kwaliteit</dt>
                  <dd>{(outcome.metric ?? "VMAF").toUpperCase()} {outcome.score.toLocaleString("nl-BE", { maximumFractionDigits: 1 })}{outcome.passed && outcome.streamsPassed !== false ? <span className="decision-strip__verified"> · Geverifieerd</span> : outcome.passed === false ? <span className="decision-strip__failed"> · Afgekeurd</span> : null}</dd>
                </div> : null}
                <div>
                  <dt>Resolutie</dt>
                  <dd>{item.resolution ?? "Onbekend"}</dd>
                </div>
                <div>
                  <dt>Codeckans</dt>
                  <dd>
                    <strong>{item.priorityScore ?? "-"}</strong>
                    {item.priorityScore != null ? <small>{priorityBandLabel(item)}</small> : null}
                  </dd>
                </div>
              </dl>
              <div className="detail-readiness">
                <p className="detail-readiness__label">Verwerkingsstatus</p>
                <p className="detail-readiness__text">{toConversionReadiness(item)}</p>
              </div>
              <div className="detail-hero__actions">
                {onOpenQuality ? (
                  <button className="detail-quality-action" onClick={onOpenQuality} type="button">
                    Open kwaliteitsrapport
                  </button>
                ) : null}
                <button className="detail-history-action" onClick={() => setActiveView("evidence")} type="button">Geschiedenis</button>
              </div>
              {heroReasons.length > 0 ? (
                <div className="decision-reasons" aria-label="Redenen voor prioriteit">
                  {heroReasons.map((reason) => <span key={reason}>{reason}</span>)}
                </div>
              ) : null}
            </div>
          </header>
          <MediaEvidenceHeader
            identity={{ mediaId: item.id, reportItemId: item.qualityEvidence?.reportItemId ?? null, title: item.title, path: item.path ?? null }}
            source={item.qualityEvidence?.source ?? null}
            decision={item.qualityEvidence?.decision ?? null}
            playbackStatus={item.qualityEvidence?.playbackStatus ?? null}
            attempt={item.qualityEvidence?.attempt ?? null}
          />
          <SegmentedTabs
            activeValue={activeView}
            ariaLabel="Mediaweergaven"
            idPrefix={tabSetId}
            onChange={setActiveView}
            options={MEDIA_DETAIL_TABS}
          />
          {activeView === "details" ? (
            <dl
              aria-labelledby={getSegmentedTabId(tabSetId, "details")}
              className="detail-grid"
              id={getSegmentedPanelId(tabSetId, "details")}
              role="tabpanel"
              tabIndex={0}
            >
              <div>
                <dt>Pad</dt>
                <dd>{item.path ?? "Geen bestandspad beschikbaar."}</dd>
              </div>
              <div>
                <dt>Codec zoals gemeld</dt>
                <dd>{item.codecRaw ?? item.codecNormalized ?? "Onbekend"}</dd>
              </div>
              <div>
                <dt>Geïmporteerd</dt>
                <dd>{formatDateTime(item.lastImportedAt)}</dd>
              </div>
              <div>
                <dt>Media-ID</dt>
                <dd>{item.id}</dd>
              </div>
            </dl>
          ) : null}
          {activeView === "evidence" ? <div role="tabpanel" tabIndex={0} id={getSegmentedPanelId(tabSetId, "evidence")} aria-labelledby={getSegmentedTabId(tabSetId, "evidence")}><MediaTimeline key={`timeline-${item.id}`} mediaId={item.id} /><LedgerEvidence
            key={item.id}
            mediaId={item.id}
            expectedExternalRunId={item.qualityEvidence?.attempt?.id}
            identity={{ title: item.title, path: item.path ?? null, reportItemId: item.qualityEvidence?.reportItemId ?? null }}
            source={item.qualityEvidence?.attempt ? item.qualityEvidence.source : null}
            decision={item.qualityEvidence?.attempt ? item.qualityEvidence.decision : null}
            playbackStatus={item.qualityEvidence?.attempt ? item.qualityEvidence.playbackStatus : null}
          /></div> : null}
          {activeView === "conversion" ? (
            <div
              aria-labelledby={getSegmentedTabId(tabSetId, "conversion")}
              className="detail-conversion"
              id={getSegmentedPanelId(tabSetId, "conversion")}
              role="tabpanel"
              tabIndex={0}
            >
              {/* The processing status stands in the hero right above, codec and path on Details; none is repeated here. */}
              <QueueDecisionControl mediaId={item.id} onSaved={onDecisionSaved} />
              {moreReasons.length > 0 ? (
                <ul className="detail-list">{moreReasons.map((reason) => <li key={reason}>{reason}.</li>)}</ul>
              ) : priorityReasons.length > 0 ? null : (
                <ul className="detail-list"><li>De codec alleen geeft geen toestemming voor verwerking; beoordeel eerst de bron.</li></ul>
              )}
            </div>
          ) : null}
        </div>
      ) : (
        <p className="detail-empty">Selecteer een titel om het bestand, bronbewijs en de verwerkingsstatus te bekijken.</p>
      )}
    </aside>
  );
}
