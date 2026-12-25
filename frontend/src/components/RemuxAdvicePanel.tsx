import { useEffect, useState } from "react";
import { fetchRemuxAdvice, type RemuxAdviceItem, type RemuxAdvicePayload } from "../lib/api";
import { formatBytes, formatCodec, formatDateTime } from "../lib/formatters";

/** The advice in words; a status without a measurement says what is still missing. */
export const REMUX_STATUS_LABELS: Record<RemuxAdviceItem["status"], string> = {
  replace: "Vervangen loont",
  "better-but-larger": "Beter, maar groter",
  "higher-resolution": "Hogere resolutie",
  "adds-hdr": "Voegt HDR toe",
  differs: "Verschilt, zelf bekijken",
  keep: "Houd je huidige versie",
  "not-comparable": "Niet vergelijkbaar",
  unmatched: "Niet gekoppeld",
  incomplete: "Nog aan het downloaden",
  queued: "Wacht op meting",
  failed: "Meting mislukt",
  unreadable: "Torrent niet leesbaar",
};

export const SOURCE_KIND_LABELS: Record<NonNullable<RemuxAdviceItem["sourceKind"]>, string> = {
  remux: "Remux",
  bluray: "Blu-ray-encode",
  web: "WEB-DL",
  hdtv: "HDTV",
  unknown: "Download",
};

const number = (value: number, digits: number) => value.toLocaleString("nl-BE", { maximumFractionDigits: digits });
const vmaf = (value: number | null | undefined) => value == null ? "VMAF niet gemeten" : `VMAF ${number(value, 1)}`;
const bytes = (value: number | null | undefined) => value == null ? "niet gemeten" : formatBytes(value);
/** The resolution class: a 1920x800 frame (black bars cropped) is 1080p, the way the advisor compares it. */
const height = (resolution: string | null | undefined) => {
  const match = /^(\d+)x(\d+)$/.exec(resolution ?? "");
  return match ? `${Math.max(Number(match[2]), Math.round(Number(match[1]) * 9 / 16))}p` : null;
};

const ACTIONABLE: ReadonlySet<RemuxAdviceItem["status"]> = new Set(["replace", "better-but-larger", "higher-resolution", "adds-hdr", "differs"]);

/** States whose own label already says what the detail line would repeat. */
const QUIET_DETAIL: ReadonlySet<RemuxAdviceItem["status"]> = new Set(["incomplete", "queued"]);

/** Downloads whose advice asks for a look or a step: replacing, a better picture, or a difference to judge. */
export function actionableRemuxCount(payload: RemuxAdvicePayload | null | undefined): number {
  return payload?.available ? payload.items.filter((item) => ACTIONABLE.has(item.status)).length : 0;
}

/** One version in words: size, resolution, codec, HDR, bitrate and (when measured) its score. */
function versionLine(parts: { size: number | null | undefined; resolution?: string | null; codec?: string | null; hdr?: string | null; bitrate?: number | null; score?: string | null }) {
  const resolution = height(parts.resolution);
  return [
    bytes(parts.size),
    resolution,
    formatCodec(parts.codec) ?? null,
    resolution ? parts.hdr ?? "SDR" : null,
    parts.bitrate != null ? `${number(parts.bitrate / 1e6, 1)} Mbit/s` : null,
    parts.score ?? null,
  ].filter((part): part is string => part != null).join(" · ");
}

/** A found shift between the two versions, in words: which one starts later, by how much. */
export function offsetLine(seconds: number): string {
  const amount = `${number(Math.abs(seconds), 1)} s`;
  return seconds > 0
    ? `De download begint ${amount} later (andere intro of logo); gemeten op dezelfde beelden`
    : `Je huidige versie begint ${amount} later (andere intro of logo); gemeten op dezelfde beelden`;
}

function RemuxRow({ item }: { item: RemuxAdviceItem }) {
  const name = item.title ? `${item.title}${item.secondaryTitle ? ` · ${item.secondaryTitle}` : ""}` : item.release ?? item.file ?? item.torrent;
  const kind = SOURCE_KIND_LABELS[item.sourceKind ?? "unknown"];
  const remux = item.sourceKind === "remux";
  const probed = item.libraryResolution != null || item.downloadResolution != null;
  const scored = item.libraryVmaf != null || item.downloadVmaf != null || item.av1Vmaf != null || item.status === "not-comparable" || item.status === "differs";
  const replacement = remux ? item.av1PredictedBytes : item.downloadBytes;
  const saved = item.status === "replace" && item.libraryBytes != null && replacement != null && item.libraryBytes > replacement ? item.libraryBytes - replacement : null;
  // The file name only adds something when it differs from the release shown as the row's name.
  const file = item.file && item.file.replace(/\.(mkv|m2ts|mp4|ts)$/i, "") !== name ? item.file : null;
  return <li className={`remux-row remux-row--${item.status}${ACTIONABLE.has(item.status) ? " remux-row--act" : ""}`}>
    <div className="remux-row__head"><strong>{name}</strong><span className="remux-row__status">{REMUX_STATUS_LABELS[item.status]}{saved != null ? ` · ${formatBytes(saved)} kleiner` : ""}</span></div>
    {probed ? <dl className="remux-row__figures">
      <div><dt>Huidige versie</dt><dd>{versionLine({ size: item.libraryBytes, resolution: item.libraryResolution, codec: item.libraryCodec, hdr: item.libraryHdr, bitrate: item.libraryBitrate, score: scored ? vmaf(item.libraryVmaf) : null })}</dd></div>
      <div><dt>{kind}</dt><dd>{versionLine({ size: item.downloadBytes, resolution: item.downloadResolution, codec: item.downloadCodec, hdr: item.downloadHdr, bitrate: item.downloadBitrate, score: scored && !remux ? vmaf(item.downloadVmaf) : null })}</dd></div>
      {remux ? <div><dt>AV1 uit de remux</dt><dd>{bytes(item.av1PredictedBytes)} · {vmaf(item.av1Vmaf)}{item.av1CopiedBytes ? ` · waarvan ${formatBytes(item.av1CopiedBytes)} audio en ondertitels, ongewijzigd overgenomen` : ""}</dd></div> : null}
    </dl> : null}
    {item.detail && !QUIET_DETAIL.has(item.status) ? <p className="remux-row__detail">{item.detail}</p> : null}
    {item.offsetSeconds ? <p className="remux-row__detail">{offsetLine(item.offsetSeconds)}</p> : null}
    {!probed || file ? <small className="remux-row__file" title={item.libraryPath ?? undefined}>{[probed ? null : kind, file].filter(Boolean).join(" · ")}</small> : null}
  </li>;
}

/**
 * Vergelijkingen: downloads with the comparison label in Deluge, measured against the version in the library.
 * The advice is read-only; replacing is the operator's step, nothing here touches a file.
 */
export function RemuxAdvicePanel({ initial }: { initial?: RemuxAdvicePayload }) {
  const [payload, setPayload] = useState<RemuxAdvicePayload | null>(initial ?? null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (initial) return;
    const controller = new AbortController();
    fetchRemuxAdvice(controller.signal).then(setPayload).catch((failure: unknown) => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Vergelijkingen niet beschikbaar");
    });
    return () => controller.abort();
  }, [initial]);
  if (error) return <p className="remux-advice__state" role="alert">{error}</p>;
  if (!payload) return <p className="remux-advice__state" role="status">Vergelijkingen laden…</p>;
  if (!payload.available) return <p className="remux-advice__state">De vergelijking draait nog niet op deze server.</p>;
  const order = Object.keys(REMUX_STATUS_LABELS);
  const items = [...payload.items].sort((left, right) => order.indexOf(left.status) - order.indexOf(right.status));
  return <section aria-label="Vergelijkingen" className="remux-advice">
    <p className="remux-advice__intro">Geef een download in Deluge het label <code>{payload.label}</code>, buiten Radarr en Sonarr om. Een remux wordt als AV1 gemeten (doel VMAF {payload.targetVmaf}), een encode of WEB-DL tegen je huidige versie. Vervangen doe je zelf.</p>
    {items.length === 0 ? <p className="remux-advice__state">Nog geen download met dit label.</p> : <ul className="remux-advice__list">{items.map((item) => <RemuxRow item={item} key={`${item.torrent}:${item.file ?? ""}`} />)}</ul>}
    <small className="remux-advice__stamp">Laatst bijgewerkt {formatDateTime(payload.generatedAt)}</small>
  </section>;
}
