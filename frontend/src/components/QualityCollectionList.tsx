import { useId } from "react";

import type { QualityCollection } from "../lib/types";
import { formatBytes, formatCount } from "../lib/formatters";
import { toArtworkProxyUrl } from "../lib/artwork";
import { collectionReason, deepMeasuredSummary, type CollectionGroup } from "../lib/qualityRegiePresentation";
import { DataRows, PosterThumb, Tag, type DataColumn } from "./ui";

const plural = (count: number, one: string, many: string): string => `${formatCount(count)} ${count === 1 ? one : many}`;

const PILOT_FULL = "Een pilot is beperkt tot 10 bestanden. Verwijder eerst een bestand om ruimte te maken.";

/** Heading of one urgency group: its name, how much it holds and what it means. */
export function QualityGroupHeading({ group }: { group: CollectionGroup }) {
  return (
    <div className="kw-group">
      <div className="kw-group__head">
        <h3>{group.label}</h3>
        <span>{plural(group.collections.length, "titel", "titels")} · {plural(group.files, "bestand", "bestanden")}</span>
      </div>
      <p>{group.explanation}</p>
    </div>
  );
}

/**
 * Titles and seasons as hairline rows, one heading per urgency group. Choosing a row opens its files. What would be
 * the same in every row (what the risk score means, a deep-measured state shared by all titles, the pilot limit) is
 * said once above the rows (Afwerking slice 3); the counts that differ are compact columns.
 */
export function QualityCollectionList({ groups, onAddPilot, onOpen, pilotFull, selectedId }: {
  groups: CollectionGroup[];
  onAddPilot?: (collection: QualityCollection) => void;
  onOpen: (collection: QualityCollection) => void;
  pilotFull: (collection: QualityCollection) => boolean;
  selectedId?: string | null;
}) {
  const pilotNoteId = useId();
  const collections = groups.flatMap((group) => group.collections);
  const deep = deepMeasuredSummary(collections);
  const anyPilotFull = onAddPilot !== undefined && collections.some((collection) => collection.pilotItems.length > 0 && pilotFull(collection));
  const columns: DataColumn<QualityCollection>[] = [
    {
      header: "Titel",
      key: "title",
      render: (collection) => <>
        <PosterThumb src={toArtworkProxyUrl(collection.library?.posterUrl ?? null, "thumb")} title={collection.title} />
        <span className="kw-cell"><span className="kw-cell__name">{collection.title}</span><span className="kw-cell__text">{collection.subtitle}</span></span>
      </>,
      width: "38%",
    },
    {
      header: "Besluit in de scan",
      key: "reason",
      render: (collection) => {
        const reason = collectionReason(collection);
        return reason ? <span className="kw-cell">{reason}</span> : null;
      },
    },
  ];
  if (deep === "mixed") {
    columns.push({
      align: "end",
      header: "Diep gemeten",
      key: "deep",
      render: (collection) => <span className="kw-num" data-label="Diep gemeten">{formatCount(collection.deepAnalyzed)} van {formatCount(collection.total)}</span>,
    });
  }
  columns.push(
    {
      align: "end",
      header: "Bronrisico",
      key: "risk",
      render: (collection) => <span className="kw-num" data-label="Bronrisico">{collection.maxPriority}/100</span>,
    },
    {
      align: "end",
      header: "Omvang",
      key: "size",
      render: (collection) => <span className="kw-cell kw-cell--end"><span><Tag>{plural(collection.total, "bestand", "bestanden")}</Tag></span><span className="kw-cell__text">{formatBytes(collection.sizeBytes)}</span></span>,
    },
  );
  if (onAddPilot) {
    columns.push({
      header: "Pilot",
      key: "pilot",
      render: (collection) => collection.pilotItems.length === 0 ? null : pilotFull(collection)
        ? <button aria-describedby={pilotNoteId} className="ds-button" disabled type="button">Pilot vol (10/10)</button>
        : <button className="ds-button" onClick={() => onAddPilot(collection)} type="button">Voeg staal toe</button>,
    });
  }
  return (
    <>
      <p className="kw-list__legend">
        Bronrisico (0–100) is indicatief: de hoogste score van de bestanden in de titel.
        {deep === "none" ? " Geen van deze titels is diep gemeten." : deep === "all" ? " Alle bestanden van deze titels zijn diep gemeten." : null}
        {anyPilotFull ? <> <span id={pilotNoteId}>{PILOT_FULL}</span></> : null}
      </p>
      <DataRows
        caption="Kwaliteit per titel"
        columns={columns}
        groups={groups.map((group) => ({ key: group.urgency, rows: group.collections, title: <QualityGroupHeading group={group} /> }))}
        onSelect={onOpen}
        rowKey={(collection) => collection.id}
        selectedKey={selectedId}
      />
    </>
  );
}
