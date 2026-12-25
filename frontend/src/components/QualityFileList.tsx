import { useId } from "react";
import { CircleAlert } from "lucide-react";

import { formatBytes, formatCodec, formatCount, titleWithEpisode } from "../lib/formatters";
import { toArtworkProxyUrl } from "../lib/artwork";
import { commonReason } from "../lib/libraryRegiePresentation";
import { getPreservationReasonLabel } from "../lib/statusDictionary";
import type { QualityAuditItem } from "../lib/types";
import { DataRows, PosterThumb, Tag, type DataColumn, type TagTone } from "./ui";

const TAG_TONES: Record<string, TagTone | undefined> = { danger: "danger", review: "warning", warning: "warning" };

/** The facts of a file that the scan really has, in the order codec, size on screen, image type, file size. */
export function fileFacts(item: QualityAuditItem): string {
  return [
    item.codec ? formatCodec(item.codec) : null,
    item.width > 0 && item.height > 0 ? `${item.width}×${item.height}` : null,
    item.hdrType ? `${item.hdrType}${item.bitDepth > 0 ? ` · ${item.bitDepth}-bit` : ""}` : null,
    formatBytes(item.sizeBytes),
  ].filter((fact) => fact !== null).join(" · ");
}

const sourceReason = (item: QualityAuditItem): string => item.sourceDisposition.reasonLabel ?? "Geen exacte bronreden";
const codecAction = (item: QualityAuditItem): string => item.preservationReason ? getPreservationReasonLabel(item.preservationReason, "short") : item.codecDisposition.label;

/**
 * The files of the current selection as hairline rows; choosing one shows its dossier. A source reason or codec
 * action that several files share is said once above the rows; a row keeps only the ones that differ (Afwerking
 * slice 3). The row button is described by its decision cell and, where it applies, by the shared line.
 */
export function QualityFileList({ items, onSelect, selectedId }: {
  items: QualityAuditItem[];
  onSelect: (item: QualityAuditItem) => void;
  selectedId: string | null;
}) {
  const id = useId();
  const sharedReason = commonReason(items.map((item) => ({ reason: sourceReason(item) })));
  const sharedCodec = commonReason(items.map((item) => ({ reason: codecAction(item) })));
  const ownReason = (item: QualityAuditItem) => sourceReason(item) !== sharedReason?.reason;
  const ownCodec = (item: QualityAuditItem) => codecAction(item) !== sharedCodec?.reason;
  const columns: DataColumn<QualityAuditItem>[] = [
    {
      header: "Bestand",
      key: "file",
      render: (item) => <>
        <PosterThumb src={toArtworkProxyUrl(item.library?.posterUrl ?? null, "thumb")} title={item.collectionTitle} />
        <span className="kw-cell"><span className="kw-cell__name">{titleWithEpisode(item.collectionTitle, item.path)}</span><span className="kw-cell__text ds-reveal-row">{fileFacts(item)}</span></span>
      </>,
      width: "42%",
    },
    {
      header: "Bronbesluit en reden",
      key: "decision",
      render: (item) => <span className="kw-cell" id={`${id}-decision-${item.id}`}>
        {item.playbackCompatibility?.status === "dolby-vision-only" ? <span><Tag icon={CircleAlert} tone="danger">Dolby Vision zonder HDR10</Tag></span> : null}
        <span><Tag tone={TAG_TONES[item.sourceDisposition.tone]}>{item.sourceDisposition.label}</Tag></span>
        {/* The spaces keep the lines apart in the description of the row; the grid ignores them. */}
        {ownReason(item) ? <>{" "}<span className="kw-cell__text">{sourceReason(item)}</span></> : null}
        {ownCodec(item) ? <>{" "}<span className="kw-cell__text">Codec: {codecAction(item)}</span></> : null}
      </span>,
    },
    {
      align: "end",
      header: "Bronrisico",
      key: "risk",
      render: (item) => <span className="kw-cell kw-cell--end ds-reveal-row"><span><span className="ds-visually-hidden">Bronrisico </span>{item.redownloadPriority}/100</span></span>,
    },
  ];
  const description = (item: QualityAuditItem): string => [
    `${id}-decision-${item.id}`,
    sharedReason && !ownReason(item) ? `${id}-reason` : null,
    sharedCodec && !ownCodec(item) ? `${id}-codec` : null,
  ].filter((part) => part !== null).join(" ");
  return (
    <>
      {sharedReason || sharedCodec ? (
        <div className="kw-list__legend ds-reveal-sec">
          {sharedReason ? <p>Bronreden bij {formatCount(sharedReason.count)} van de {formatCount(sharedReason.total)} getoonde bestanden: <span className="kw-list__legend-value" id={`${id}-reason`}>{sharedReason.reason}</span></p> : null}
          {sharedCodec ? <p>Codecactie bij {formatCount(sharedCodec.count)} van de {formatCount(sharedCodec.total)} getoonde bestanden: <span className="kw-list__legend-value" id={`${id}-codec`}>{sharedCodec.reason}</span></p> : null}
        </div>
      ) : null}
      <DataRows
        caption="Kwaliteit per bestand"
        columns={columns}
        groups={[{ key: "files", rows: items }]}
        onSelect={onSelect}
        rowOpens
        rowKey={(item) => item.id}
        selectProps={(item) => ({ "aria-describedby": description(item) })}
        selectedKey={selectedId}
      />
    </>
  );
}
