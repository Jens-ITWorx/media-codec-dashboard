import { useId, useState } from "react";

import { SeverityMark } from "./ui/Tag";
import type { CollectionUrgency } from "../lib/qualityAuditPresentation";
import type { QualityCollection } from "../lib/types";
import { formatBytes, formatCount } from "../lib/formatters";
import { toArtworkProxyUrl } from "../lib/artwork";
import { collectionDecisionTags, deepMeasuredSummary, groupDecisionTags, type CollectionGroup, type DecisionTag } from "../lib/qualityRegiePresentation";
import { DataRows, PosterThumb, Shelf, Tag, type DataColumn, type ShelfItem } from "./ui";

const plural = (count: number, one: string, many: string): string => `${formatCount(count)} ${count === 1 ? one : many}`;

/** A group's titles and files over all its titles, with how many are loaded when that is fewer. */
const groupCount = (group: CollectionGroup): string => `${plural(group.titles, "titel", "titels")} · ${plural(group.files, "bestand", "bestanden")}${group.collections.length < group.titles ? ` · ${formatCount(group.collections.length)} geladen` : ""}`;

const PILOT_FULL = "Een pilot is beperkt tot 10 bestanden. Verwijder eerst een bestand om ruimte te maken.";

/** What has to happen, as tags; with `onFilter` every tag is a button that shows only the titles with that decision. */
export function DecisionTags({ onFilter, tags }: { onFilter?: (tag: DecisionTag) => void; tags: DecisionTag[] }) {
  if (tags.length === 0) return null;
  return (
    <span className="kw-next">
      {tags.map((tag) => onFilter
        ? <button key={tag.key} onClick={() => onFilter(tag)} title="Alleen titels met deze beslissing" type="button"><Tag tone={tag.tone}>{tag.text}</Tag></button>
        : <Tag key={tag.key} tone={tag.tone}>{tag.text}</Tag>)}
    </span>
  );
}

/** Heading of one urgency group: its name, how much it holds and what it means. */
export function QualityGroupHeading({ group, filtered, onFilter }: { group: CollectionGroup; filtered?: boolean; onFilter?: () => void }) {
  const critical = group.urgency === "source-required" || group.urgency === "proven-playback";
  return (
    <div className="kw-group">
      <div className="kw-group__head">
        <SeverityMark severity={critical ? "danger" : group.urgency === "review" ? "warning" : "info"} />
        <h3>{onFilter ? <button type="button" onClick={onFilter} aria-pressed={filtered}
          title={filtered ? "Alle groepen tonen" : "Alleen deze groep tonen"}>{group.label}</button> : group.label}</h3>
        {filtered ? <button className="kw-group__reset" type="button" onClick={onFilter}>Alle groepen</button> : null}
        <span>{groupCount(group)}</span>
      </div>
      <p className="ds-reveal-sec">{group.explanation}</p>
    </div>
  );
}

/**
 * Titles and seasons as hairline rows, one heading per urgency group. Choosing a row opens its files. What would be
 * the same in every row (what the risk score means, a deep-measured state shared by all titles, the pilot limit) is
 * said once above the rows (Afwerking slice 3); the counts that differ are compact columns.
 */
export function QualityCollectionList({ groups, onAddPilot, onFilterDecision, onOpen, pilotFull, selectedId }: {
  groups: CollectionGroup[];
  onAddPilot?: (collection: QualityCollection) => void;
  onFilterDecision?: (tag: DecisionTag) => void;
  onOpen: (collection: QualityCollection) => void;
  pilotFull: (collection: QualityCollection) => boolean;
  selectedId?: string | null;
}) {
  const pilotNoteId = useId();
  const [focus, setFocus] = useState<CollectionGroup["urgency"] | null>(null);
  const chosen = groups.find((group) => group.urgency === focus);
  const visible = chosen ? [chosen] : groups;
  const collections = visible.flatMap((group) => group.collections);
  const deep = deepMeasuredSummary(collections);
  const anyPilotFull = onAddPilot !== undefined && collections.some((collection) => collection.pilotItems.length > 0 && pilotFull(collection));
  const columns: DataColumn<QualityCollection>[] = [
    {
      header: "Titel",
      key: "title",
      render: (collection) => <>
        <PosterThumb src={toArtworkProxyUrl(collection.library?.posterUrl ?? null, "thumb")} title={collection.title} />
        <span className="kw-cell">
          <span className="kw-cell__name">{collection.title}</span><span className="kw-cell__text">{collection.subtitle}</span>
          {/* The tags stand in their own cell (a button holds no buttons); the name of the row still says what to do. */}
          {collection.decisions.length > 0 ? <span className="ds-visually-hidden">, te doen: {collectionDecisionTags(collection).map((tag) => tag.text).join(", ")}</span> : null}
        </span>
      </>,
      width: "34%",
    },
    {
      // What has to happen, always in view: the group says why, this says what, per title.
      header: "Te doen",
      key: "next",
      render: (collection) => <DecisionTags onFilter={onFilterDecision} tags={collectionDecisionTags(collection)} />,
    },
  ];
  if (deep === "mixed") {
    columns.push({
      align: "end",
      header: "Diep gemeten",
      key: "deep",
      render: (collection) => <span className="kw-num ds-reveal-row" data-label="Diep gemeten">{formatCount(collection.deepAnalyzed)} van {formatCount(collection.total)}</span>,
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
      render: (collection) => <span className="kw-cell kw-cell--end"><span><Tag>{plural(collection.total, "bestand", "bestanden")}</Tag></span><span className="kw-cell__text ds-reveal-row">{formatBytes(collection.sizeBytes)}</span></span>,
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
      <p className={anyPilotFull ? "kw-list__legend" : "kw-list__legend ds-reveal-sec"}>
        Bronrisico (0–100) is indicatief: de hoogste score van de bestanden in de titel.
        {deep === "none" ? " Geen van deze titels is diep gemeten." : deep === "all" ? " Alle bestanden van deze titels zijn diep gemeten." : null}
        {anyPilotFull ? <> <span id={pilotNoteId}>{PILOT_FULL}</span></> : null}
      </p>
      <DataRows
        caption="Kwaliteit per titel"
        columns={columns}
        groups={visible.map((group) => ({
          key: group.urgency, rows: group.collections,
          title: <QualityGroupHeading group={group} filtered={chosen === group}
            onFilter={groups.length > 1 ? () => setFocus(chosen === group ? null : group.urgency) : undefined} />,
        }))}
        onSelect={onOpen}
        rowOpens
        rowKey={(collection) => collection.id}
        selectedKey={selectedId}
      />
    </>
  );
}

/** A title as a spine: its total size is the width; the label adds what it is and how many files it holds. */
function collectionSpine(collection: QualityCollection): ShelfItem {
  return {
    bytes: collection.sizeBytes,
    detail: [collection.subtitle, plural(collection.total, "bestand", "bestanden"), collection.decisions.length > 0 ? `te doen: ${collectionDecisionTags(collection)[0]!.label}` : ""].filter((part) => part !== "").join(", "),
    key: collection.id,
    posterUrl: toArtworkProxyUrl(collection.library?.posterUrl ?? null, "thumb"),
    title: collection.title,
  };
}

/**
 * De plank op Kwaliteit: the titles of one reason, each a spine as wide as its files together. Choosing a spine opens
 * its dossier in the block under the shelf; Escape or a second click lets go (null). Without a reason the shelf
 * stays, with `empty` in words.
 */
export function QualityShelf({ empty, group, onFilterDecision, onSelect, selectedId }: {
  empty?: string;
  group: CollectionGroup | null;
  onFilterDecision?: (tag: DecisionTag) => void;
  onSelect: (collection: QualityCollection | null) => void;
  selectedId: string | null;
}) {
  const collections = group?.collections ?? [];
  return (
    <div className="kw-shelf">
      <Shelf
        empty={empty}
        items={collections.map(collectionSpine)}
        label={group ? `${group.label}: ${plural(group.collections.length, "titel", "titels")}` : "Plank"}
        onSelect={(key) => onSelect(key === null ? null : collections.find((collection) => collection.id === key) ?? null)}
        selectedKey={selectedId}
      />
      {group ? <p className="kw-shelf__caption">
        <strong>{group.label}</strong> · {groupCount(group)}
        <span>{group.explanation}</span>
        <DecisionTags onFilter={onFilterDecision} tags={groupDecisionTags(group.collections)} />
      </p> : null}
    </div>
  );
}

/** What waits for a decision: one button per reason, most urgent first, with how many titles it holds. */
export function QualityReasons({ chosen, groups, onChoose }: {
  chosen: CollectionUrgency | null;
  groups: CollectionGroup[];
  onChoose: (urgency: CollectionUrgency) => void;
}) {
  const headingId = useId();
  if (groups.length === 0) return null;
  return (
    <section aria-labelledby={headingId} className="kw-reasons">
      <h3 id={headingId}>Wat wacht op een oordeel</h3>
      <ul>
        {groups.map((group) => {
          const stop = group.urgency === "source-required" || group.urgency === "proven-playback";
          return (
            <li key={group.urgency}>
              <button
                aria-label={`${group.label}, ${plural(group.titles, "titel", "titels")}, ${plural(group.files, "bestand", "bestanden")}`}
                aria-pressed={group.urgency === chosen}
                onClick={() => onChoose(group.urgency)}
                type="button"
              >
                <span className={stop ? "kw-reasons__stop" : undefined}>{group.label}</span>
                <b>{formatCount(group.titles)}</b>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
