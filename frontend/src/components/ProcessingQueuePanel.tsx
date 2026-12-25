import { useCallback, useEffect, useRef, useState } from "react";

import { useEscapeClose } from "../hooks/useEscapeClose";
import { workerPhase, workerTiming } from "../lib/workerPresentation";
import { formatBytes, formatDateTime, formatCodec } from "../lib/formatters";
import {
  getProcessingQueueRows,
  normalizeOperationalPath,
  type ProcessingActiveWorker,
  type ProcessingQueueGroups,
  type ProcessingQueueRow,
} from "../lib/processingProjection";
import type { QualityControlWorkspace, TdarrWorkspace } from "../lib/types";
import { Artwork } from "./Artwork";
import { toArtworkProxyUrl } from "../lib/artwork";
import { LedgerEvidence } from "./LedgerEvidence";
import { MediaEvidenceHeader } from "./MediaEvidenceHeader";
import { DataRows, EmptyState, PosterThumb, Tag, type DataColumn, type DataDetail, type TagTone } from "./ui";

/** The details of the chosen task open in place, under its row (like Geschiedenis). */
const DETAIL_ID = "processing-queue-detail";

function mediaMetadata(row: ProcessingQueueRow): string[] {
  const metadata: string[] = [];
  const codec = row.item.sourceCodec ?? row.qualityItem?.codec ?? null;
  if (codec && !/^(unknown|onbekend)$/i.test(codec)) metadata.push(formatCodec(codec));
  if (row.qualityItem?.resolution && !/^(unknown|onbekend)$/i.test(row.qualityItem.resolution)) {
    metadata.push(row.qualityItem.resolution);
  }
  if (row.qualityItem?.hdrType && !/^(unknown|onbekend|sdr)$/i.test(row.qualityItem.hdrType)) {
    metadata.push(row.qualityItem.hdrType);
  }
  if (row.item.sourceSizeBytes != null && row.item.sourceSizeBytes > 0) {
    metadata.push(formatBytes(row.item.sourceSizeBytes));
  }
  return metadata;
}

function progressDescription(worker: ProcessingActiveWorker): string {
  if (worker.progress != null && worker.progress > 0) {
    return `${worker.progress.toLocaleString("nl-BE", { maximumFractionDigits: 1 })}%${worker.fps != null && worker.fps > 0 ? ` · ${worker.fps} fps` : ""}`;
  }
  if (worker.fps != null && worker.fps > 0) return `Encode actief · ${worker.fps} fps`;
  // Tdarr's remaining time is not trustworthy (De plank): only the elapsed time.
  return `${workerPhase(worker)} · ${workerTiming({ eta: null, startedAt: worker.startedAt })}`;
}

function formatDuration(seconds: number | null | undefined): string | null {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return null;
  const totalMinutes = Math.max(1, Math.ceil(seconds / 60));
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours} u` : `${hours} u ${minutes} min`;
}

function waitingLabel(groups: ProcessingQueueGroups) {
  return groups.unknown.length ? "—" : groups.waiting.length;
}

function QueueActivityRail({
  groups,
  tdarr,
  workers,
}: {
  groups: ProcessingQueueGroups;
  tdarr: TdarrWorkspace | null | undefined;
  workers: ProcessingActiveWorker[];
}) {
  const handoff = groups.handoff.length;
  const waiting = waitingLabel(groups);
  const processing = groups.processing.length;
  const inFlight = [...groups.handoff, ...groups.waiting, ...groups.processing];
  const trackedPaths = new Set(inFlight.map((item) => normalizeOperationalPath(item.tdarrPath)).filter((path): path is string => path !== null));
  const untrackedWorkers = workers.filter((worker) => {
    const workerPath = normalizeOperationalPath(worker.file);
    return workerPath === null || !trackedPaths.has(workerPath);
  }).length;
  const observedActive = inFlight.length + untrackedWorkers;
  const maxActive = tdarr?.automation?.maxActive ?? null;
  const freeCapacity = maxActive == null || groups.unknown.length ? null : Math.max(0, maxActive - observedActive);
  const forecast = tdarr?.automation?.forecast ?? null;
  const drain = formatDuration(forecast?.estimatedDrainSeconds);
  const moving = observedActive > 0;
  const tone = processing > 0 || workers.length > 0 ? "active" : moving ? "queued" : "idle";

  return (
    <section className={`processing-queue-pulse processing-queue-pulse--${tone}`} aria-label="Actueel verwerkingsbeeld">
      <div className="processing-queue-pulse__flow">
        <div className="processing-queue-pulse__track" aria-hidden="true">
          {moving ? <><i /><i /><i /></> : null}
        </div>
        <div className="processing-queue-pulse__stages">
          <div><span>Overdracht</span><strong>{handoff}</strong><small>Tdarr bevestigt</small></div>
          <div><span>Wachtrij</span><strong>{waiting}</strong><small>Wacht op capaciteit</small></div>
          <div><span>Bezig</span><strong>{processing}</strong><small>Actief gemeld</small></div>
        </div>
      </div>
      <div className="processing-queue-pulse__facts">
        <small>Live groepsbeeld · geen Tdarr-wachtrijpositie</small>
        <dl>
          {freeCapacity != null && maxActive != null ? <div><dt>Toelatingsruimte</dt><dd>{freeCapacity} van {maxActive} vrij</dd></div> : null}
          {untrackedWorkers > 0 ? <div><dt>Extra workeractiviteit</dt><dd>{untrackedWorkers} niet aan platformtaak gekoppeld</dd></div> : null}
          {forecast ? <div><dt>Laatste 24 u</dt><dd>{forecast.completed24h} afgerond</dd></div> : null}
          {forecast ? <div><dt>Geschatte werkvoorraad</dt><dd>{drain ?? "Nog onvoldoende timinggegevens"}</dd></div> : null}
          {forecast && forecast.savedBytes > 0 ? <div><dt>Geverifieerde totale besparing</dt><dd>{formatBytes(forecast.savedBytes)} · {forecast.verifiedConversions} bestanden</dd></div> : null}
        </dl>
        {drain ? <small>Ruwe raming op basis van recente encodes; analyses, kwaliteitsproeven en pauzes kunnen langer duren.</small> : null}
      </div>
    </section>
  );
}

const STATUS_TONES: Record<ProcessingQueueRow["status"]["tone"], TagTone | undefined> = {
  active: "accent", attention: "warning", complete: "ok", handoff: undefined, queue: undefined, unknown: "unknown",
};

/** The media cell: one button that opens the task's details under its row, exactly as the former row did. */
function QueueRowButton({
  onOpen,
  open,
  row,
}: {
  onOpen: (row: ProcessingQueueRow, trigger: HTMLButtonElement) => void;
  open: boolean;
  row: ProcessingQueueRow;
}) {
  const worker = row.worker;
  const determinate = worker?.progress != null && worker.progress > 0;
  const title = row.qualityItem?.title ?? row.item.title;
  const activate = (trigger: HTMLButtonElement) => onOpen(row, trigger);

  return (
    <button
      aria-controls={open ? DETAIL_ID : undefined}
      aria-expanded={open}
      aria-label={`${row.status.label}: ${title}. Details openen`}
      className="pw-queue-row"
      onClick={(event) => activate(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        activate(event.currentTarget);
      }}
      type="button"
    >
      <PosterThumb src={toArtworkProxyUrl(row.posterUrl, "thumb")} title={title} />
      <span className="pw-cell">
        <span className="pw-cell__name">{title}</span>
        <span className="pw-cell__mono">{row.item.sourcePath.split(/[\\/]/).pop()}</span>
        {worker ? (
          <span className="pw-queue-row__activity">
            <span
              aria-label={
                determinate
                  ? `Voortgang ${worker.progress}%`
                  : "Actieve verwerking zonder betrouwbaar tijdspercentage"
              }
              aria-valuemax={determinate ? 100 : undefined}
              aria-valuemin={determinate ? 0 : undefined}
              aria-valuenow={determinate ? worker.progress ?? undefined : undefined}
              className={`pw-progress${determinate ? "" : " pw-progress--indeterminate"}`}
              role="progressbar"
            >
              <span style={determinate ? { width: `${Math.min(100, Math.max(0, worker.progress ?? 0))}%` } : undefined} />
            </span>
            <span className="pw-cell__text">{progressDescription(worker)} · {worker.nodeName}</span>
          </span>
        ) : null}
      </span>
    </button>
  );
}

/** No position, "why now" or start column: the payload confirms none of them. */
function queueColumns(onOpen: (row: ProcessingQueueRow, trigger: HTMLButtonElement) => void, selectedId: number | null): DataColumn<ProcessingQueueRow>[] {
  return [
    { header: "Titel", key: "title", render: (row) => <QueueRowButton onOpen={onOpen} open={row.item.id === selectedId} row={row} /> },
    {
      header: "Bron",
      key: "source",
      render: (row) => {
        const metadata = mediaMetadata(row);
        return <span className="pw-cell"><span>{row.item.tdarrLibraryName}</span>{metadata.length ? <span aria-label={`Technische metadata: ${metadata.join(", ")}`} className="pw-cell__text">{metadata.join(" · ")}</span> : null}</span>;
      },
      width: "24%",
    },
    {
      header: "Status",
      key: "status",
      render: (row) => <span className="pw-cell"><span><Tag tone={STATUS_TONES[row.status.tone]}>{row.status.label}</Tag></span><span className="pw-cell__text">{row.status.detail}{row.waitLabel ? ` · wacht ${row.waitLabel}` : ""}</span></span>,
      width: "34%",
    },
  ];
}

function QueueTaskList({ detail, groups, onOpen, qualityItems, selectedId, workers }: {
  /** The details of the chosen task: in place, in a row of their own under the task. */
  detail: DataDetail | null;
  groups: ProcessingQueueGroups;
  onOpen: (row: ProcessingQueueRow, trigger: HTMLButtonElement) => void;
  qualityItems: NonNullable<QualityControlWorkspace>["processing"];
  selectedId: number | null;
  workers: ProcessingActiveWorker[];
}) {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [sort, setSort] = useState("activity");
  const [page, setPage] = useState(0);
  const entries = [
    ...groups.processing.map((item) => ({ item, group: "processing", rank: 0 })),
    ...groups.handoff.map((item) => ({ item, group: "handoff", rank: 1 })),
    ...groups.waiting.map((item) => ({ item, group: "waiting", rank: 2 })),
  ];
  const query = search.trim().toLocaleLowerCase("nl-BE");
  const titles = new Map(getProcessingQueueRows(entries.map(({ item }) => item), qualityItems, workers)
    .map((row) => [row.item.id, row.qualityItem?.title ?? row.item.title]));
  const filtered = entries.filter(({ item, group }) => (status === "all" || group === status)
    && (!query || `${titles.get(item.id)} ${item.title} ${item.sourcePath} ${item.tdarrLibraryName}`.toLocaleLowerCase("nl-BE").includes(query)));
  filtered.sort((a, b) => {
    const difference = sort === "title" ? titles.get(a.item.id)!.localeCompare(titles.get(b.item.id)!, "nl-BE")
      : sort === "oldest" ? (a.item.submittedAt ?? "9999").localeCompare(b.item.submittedAt ?? "9999") : a.rank - b.rank;
    return difference || a.item.id - b.item.id;
  });
  const currentPage = Math.min(page, Math.max(0, Math.ceil(filtered.length / 20) - 1));
  const rows = getProcessingQueueRows(filtered.slice(currentPage * 20, currentPage * 20 + 20).map(({ item }) => item), qualityItems, workers);
  return <section className="processing-task-list" aria-label="Platformtaken">
    <div className="processing-task-toolbar">
      <label><span>Zoek verwerkingstaak</span><input type="search" placeholder="Titel, bestand of bibliotheek…" value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} /></label>
      <label><span>Taakstatus</span><select value={status} onChange={(event) => { setStatus(event.target.value); setPage(0); }}><option value="all">Alle lopende taken</option><option value="processing">Bezig ({groups.processing.length})</option><option value="handoff">Overdracht ({groups.handoff.length})</option><option value="waiting">In wachtrij ({waitingLabel(groups)})</option></select></label>
      <label><span>Volgorde</span><select value={sort} onChange={(event) => { setSort(event.target.value); setPage(0); }}><option value="activity">Bezig eerst</option><option value="oldest">Langst wachtend eerst</option><option value="title">Titel A–Z</option></select></label>
      {search || status !== "all" ? <button onClick={() => { setSearch(""); setStatus("all"); setPage(0); }} type="button">Filters wissen</button> : null}
    </div>
    <div className="processing-task-caption"><span role="status">{filtered.length ? currentPage * 20 + 1 : 0}–{Math.min((currentPage + 1) * 20, filtered.length)} van {filtered.length} taken</span><small>Weergavevolgorde · Tdarr bepaalt de uitvoering</small></div>
    {rows.length ? <DataRows caption="Platformtaken" columns={queueColumns(onOpen, selectedId)} detail={detail} groups={[{ key: "tasks", rows }]} rowKey={(row) => String(row.item.id)} rowOpens selectedKey={selectedId === null ? null : String(selectedId)} />
      : <EmptyState title="Geen taken voor deze filters">Wis de filters om alle lopende platformtaken te zien.</EmptyState>}
    {filtered.length > 20 ? <footer className="processing-task-pager"><button aria-label="Vorige taken" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)} type="button">← Vorige</button><span>Pagina {currentPage + 1} van {Math.ceil(filtered.length / 20)}</span><button aria-label="Volgende taken" disabled={(currentPage + 1) * 20 >= filtered.length} onClick={() => setPage(currentPage + 1)} type="button">Volgende →</button></footer> : null}
  </section>;
}

function QueueDetail({ row }: { row: ProcessingQueueRow }) {
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const worker = row.worker;
  const metadata = mediaMetadata(row);
  const title = row.qualityItem?.title ?? row.item.title;
  return (
    <>
      <div className="processing-queue-detail__head">
        <span aria-hidden="true" className="processing-queue-detail__artwork"><Artwork src={toArtworkProxyUrl(row.posterUrl, "detail")} fallback="▣" /></span>
        <p>{row.status.detail}</p>
      </div>
      <section className="processing-queue-detail" aria-label="Details van verwerkingstaak">
        <MediaEvidenceHeader identity={{ mediaId: row.qualityItem ? row.item.mediaId : null, reportItemId: row.qualityItem?.reportItemId ?? null, title, path: row.item.sourcePath }} source={{ codec: row.qualityItem?.codec ?? row.item.sourceCodec ?? null, hdr: row.qualityItem?.hdrType ?? null, resolution: row.qualityItem?.resolution ?? null, tier: row.qualityItem?.sourceTier ?? null, confidence: row.qualityItem?.sourceConfidence ?? null, sizeBytes: row.item.sourceSizeBytes ?? row.qualityItem?.latestRun?.sourceSizeBytes ?? null }} />
        <dl>
          <div><dt>Status</dt><dd>{row.status.label}</dd></div>
          <div><dt>Volgende stap</dt><dd>{row.status.tone === "queue" ? "Wacht op een vrije worker. De taak is al bevestigd; opnieuw aanbieden is niet nodig." : row.status.tone === "handoff" ? "Wacht op de ontvangstbevestiging van Tdarr. Een onzekere overdracht wordt eerst gecontroleerd." : row.status.tone === "active" ? "Laat de lopende taak afronden; daarna volgen kwaliteitsbewijs en eindbesluit." : row.status.detail}</dd></div>
          <div><dt>Aangeboden</dt><dd>{row.submittedAt ? formatDateTime(row.submittedAt) : "Onbekend"}</dd></div>
          {row.waitLabel ? <div><dt>Wachttijd</dt><dd>{row.waitLabel}</dd></div> : null}
          <div><dt>Wachtrijpositie</dt><dd>Tdarr heeft geen betrouwbare positie gemeld</dd></div>
          {row.priority ? <div><dt>Selectiebeleid</dt><dd><strong>{row.priority.label}</strong><small>{row.priority.detail}</small></dd></div> : null}
          {metadata.length ? <div><dt>Bronmetadata</dt><dd>{metadata.join(" · ")}</dd></div> : null}
          {worker ? <>
            <div><dt>Worker</dt><dd>{worker.nodeName} · {worker.type}</dd></div>
            <div><dt>Actieve fase</dt><dd>{workerPhase(worker)}<small>{progressDescription(worker)}</small></dd></div>
            <div><dt>Gestart</dt><dd>{formatDateTime(worker.startedAt)}</dd></div>
          </> : row.status.label === "Bezig" ? <div><dt>Workertelemetrie</dt><dd>Tdarr meldt verwerking, maar geen exact gekoppelde worker.</dd></div> : null}
        </dl>
        <details onToggle={(event) => setEvidenceOpen(event.currentTarget.open)}>
          <summary>Kwaliteitsbewijs en bestandsgeneratie</summary>
          {evidenceOpen ? row.qualityItem ? <LedgerEvidence key={`${row.item.mediaId}:${row.item.externalRunId}`} mediaId={row.item.mediaId} expectedExternalRunId={row.item.externalRunId} identity={{ title, path: row.item.sourcePath, reportItemId: row.qualityItem.reportItemId }} source={{ codec: row.qualityItem.codec, hdr: row.qualityItem.hdrType, resolution: row.qualityItem.resolution, tier: row.qualityItem.sourceTier, confidence: row.qualityItem.sourceConfidence, sizeBytes: row.item.sourceSizeBytes ?? row.qualityItem.latestRun?.sourceSizeBytes ?? null }} /> : <p>Geen generatiegebonden meetbewijs gekoppeld aan deze taak. De actuele mediageschiedenis blijft verborgen zolang de bronidentiteit niet exact overeenkomt.</p> : null}
        </details>
        <details>
          <summary>Technische details</summary>
          <dl>
            <div><dt>Tdarr-status</dt><dd>{row.item.tdarrStatus ?? "Niet gemeld"}</dd></div>
            {row.item.failureCause ? <div><dt>Oorzaak uit jobrapport</dt><dd>{row.item.failureCause.detail ?? row.item.failureCause.summary}{row.item.failureCause.jobId ? <small> (job <code>{row.item.failureCause.jobId}</code>)</small> : null}</dd></div> : null}
            <div><dt>Run-identiteit</dt><dd><code>{row.item.externalRunId}</code></dd></div>
            <div><dt>Volledig bronpad</dt><dd><code>{row.item.sourcePath}</code></dd></div>
            <div><dt>Tdarr-pad</dt><dd><code>{row.item.tdarrPath}</code></dd></div>
            <div><dt>Laatste bevestiging</dt><dd>{formatDateTime(row.item.lastCheckedAt)}</dd></div>
          </dl>
        </details>
      </section>
    </>
  );
}

export function ProcessingQueuePanel({
  data,
  groups,
  statusUnknown,
  tdarr,
  visible = true,
  workers,
}: {
  data: QualityControlWorkspace | null;
  groups: ProcessingQueueGroups;
  statusUnknown: boolean;
  tdarr: TdarrWorkspace | null | undefined;
  /** False while the tab that holds the panel is not shown: the task's details belong to that tab and close. */
  visible?: boolean;
  workers: ProcessingActiveWorker[];
}) {
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const detailRef = useRef<HTMLElement>(null);
  /** Focus goes back to the row that opened the details; when that row is gone, to the list, never to the body. */
  const returnFocus = useCallback(() => {
    const back = triggerRef.current;
    if (back?.isConnected) back.focus();
    if (back?.isConnected && document.activeElement === back) return;
    (panelRef.current?.querySelector<HTMLElement>(".processing-task-toolbar input") ?? panelRef.current?.querySelector<HTMLElement>("header h3"))?.focus();
  }, []);
  const close = useCallback(() => {
    setSelectedId(null);
    returnFocus();
  }, [returnFocus]);
  useEffect(() => {
    if (!visible) setSelectedId(null);
  }, [visible]);
  const selectedItem = [...groups.handoff, ...groups.waiting, ...groups.processing].find(item => item.id === selectedId);
  const selectedRow = !statusUnknown && selectedItem
    ? getProcessingQueueRows([selectedItem], data?.processing ?? [], workers)[0] ?? null : null;
  useEffect(() => {
    if (selectedId === null || (!statusUnknown && selectedItem)) return;
    // The task left the list (or its status became unknown): the details went with it, and focus that was in them
    // went to the body. It goes back to the list instead.
    setSelectedId(null);
    if (document.activeElement === null || document.activeElement === document.body) returnFocus();
  }, [returnFocus, selectedId, selectedItem, statusUnknown]);
  useEscapeClose(selectedRow !== null, close, detailRef);
  // A second choice of the open task closes it again.
  const open = (row: ProcessingQueueRow, trigger: HTMLButtonElement) => {
    triggerRef.current = trigger;
    if (row.item.id === selectedId) close();
    else setSelectedId(row.item.id);
  };
  const selectedTitle = selectedRow ? selectedRow.qualityItem?.title ?? selectedRow.item.title : "";
  const waitingCount = waitingLabel(groups);
  return (
    <>
      <section className="processing-queue processing-queue--workspace processing-queue--refined" ref={panelRef}>
        <header>
          <div>
            <p className="panel__meta">Lopende platformtaken</p>
            <h3 tabIndex={-1}>Overdracht, wachtrij en verwerking</h3>
          </div>
          <span className="processing-queue__freshness">
            {statusUnknown
              ? "Status onbekend"
              : <>{waitingCount} wachtend <small>{tdarr?.checkedAt ? `Live ${formatDateTime(tdarr.checkedAt)}` : "Live momentopname"}</small></>}
          </span>
        </header>
        {statusUnknown ? (
          <EmptyState title="Platformtaken onbekend">Tdarr is niet bereikbaar; de wachtrij wordt bewust niet als leeg gepresenteerd.</EmptyState>
        ) : <>
          {groups.unknown.length > 0 ? <p role="status"><strong>Wachtrij niet volledig bevestigd</strong> · Tdarr meldt {groups.unknown.length === 1 ? "1 taak" : `${groups.unknown.length} taken`} met een onbekende status. Het aantal wachtende taken en de vrije capaciteit zijn onbekend.</p> : null}
          <QueueActivityRail groups={groups} tdarr={tdarr} workers={workers} />
          {groups.waiting.length || groups.handoff.length || groups.processing.length ? (
            <QueueTaskList
              detail={selectedRow ? { rowKey: String(selectedRow.item.id), content: (
                <section aria-labelledby={`${DETAIL_ID}-title`} className="pw-task-detail" id={DETAIL_ID} ref={detailRef}>
                  <div className="pw-task-detail__top">
                    <div>
                      <p className="pw-task-detail__eyebrow">Taakdetails</p>
                      <h3 id={`${DETAIL_ID}-title`}>{selectedTitle}</h3>
                    </div>
                    <button aria-keyshortcuts="Escape" className="ds-button" onClick={close} title="Sluiten (Esc)" type="button">Sluiten</button>
                  </div>
                  <QueueDetail row={selectedRow} />
                </section>
              ) } : null}
              groups={groups} onOpen={open} qualityItems={data?.processing ?? []} selectedId={selectedRow ? selectedRow.item.id : null} workers={workers} />
          ) : groups.unknown.length > 0 ? null : tdarr?.automation?.enabled === false ? (
            <EmptyState title="Geen platformtaken · automatische verwerking staat uit">Nieuwe taken worden niet automatisch gestart. Start omzettingen onder de lijst of schakel de automatisering in bij Instellingen.</EmptyState>
          ) : (
            <EmptyState title="Geen platformtaken actief">Er zijn nu geen bevestigde platformtaken. Controleer de voorwaarden hierboven als er wel kandidaten klaarstaan.</EmptyState>
          )}
        </>}
      </section>
    </>
  );
}
