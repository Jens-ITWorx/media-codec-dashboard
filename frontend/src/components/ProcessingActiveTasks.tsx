import { getProcessingQueueRows, type ProcessingActiveWorker } from "../lib/processingProjection";
import { workerPhase, workerTiming } from "../lib/workerPresentation";
import { formatBytes, formatCodec } from "../lib/formatters";
import { toArtworkProxyUrl } from "../lib/artwork";
import type { QualityControlItem, TdarrQueueItem } from "../lib/types";
import { Artwork } from "./Artwork";
import "./ProcessingActiveTasks.css";

function fileName(path: string | null): string {
  return path?.split(/[\\/]/).pop() || "Bestand wordt toegewezen";
}

/** `shownAbove` is the file the hero of the page already shows: its title, picture and progress are not repeated here. */
export function ProcessingActiveTasks({ workers, queue, qualityItems, unknown, activeCount, shownAbove = null }: {
  workers: ProcessingActiveWorker[];
  queue: TdarrQueueItem[];
  qualityItems: QualityControlItem[];
  unknown: boolean;
  activeCount: number | null;
  shownAbove?: string | null;
}) {
  const rows = getProcessingQueueRows(queue, qualityItems, workers);
  return <section className="active-tasks" aria-label="Actieve Tdarr-workers">
    <h3 className="ds-visually-hidden">Nu in verwerking</h3>
    {workers.length ? workers.map(worker => {
      // Only an unambiguous path association may supply identity or artwork.
      const matches = rows.filter(row => row.worker === worker);
      const row = matches.length === 1 ? matches[0] : null;
      const filename = fileName(worker.file);
      const title = row?.qualityItem?.title ?? row?.item.title ?? filename;
      const episode = filename.match(/\bS\d{1,3}E\d{1,3}(?:E\d{1,3})?\b/i)?.[0].toUpperCase();
      const healthcheck = worker.type.startsWith("healthcheck");
      const progress = worker.progress != null && Number.isFinite(worker.progress) && worker.progress > 0 && worker.progress <= 100 ? worker.progress : null;
      // The probed codec (as the hero above says it, "VC-1"), else the ledger's; its group name "other" says nothing.
      const codec = row?.qualityItem?.codec ?? row?.item.sourceCodec;
      const metadata = [episode, codec && !/^(other|unknown|onbekend)$/i.test(codec) ? formatCodec(codec) : null, row?.item.sourceSizeBytes ? formatBytes(row.item.sourceSizeBytes) : null].filter(Boolean);
      const facts = <dl>
        <div><dt>Bestand</dt><dd>{filename}</dd></div>
        <div><dt>Alleen-lezen pad</dt><dd>{worker.file ?? "Nog niet gemeld"}</dd></div>
        <div><dt>Worker</dt><dd>{worker.nodeName} · {worker.id}</dd></div>
        <div><dt>Tdarr-stap</dt><dd>{worker.stage ?? "Nog niet gemeld"}</dd></div>
        <div><dt>Snelheid</dt><dd>{worker.fps != null && worker.fps > 0 ? `${worker.fps} beelden per seconde` : "Nog niet gemeld"}</dd></div>
        <div><dt>Uitvoergrootte tijdens verwerking</dt><dd>{worker.outputSizeBytes != null ? formatBytes(worker.outputSizeBytes) : "Nog niet gemeld"} · nog geen eindresultaat</dd></div>
      </dl>;
      const kind = healthcheck ? "Bestandscontrole · geen omzetting" : /transcode|^(gpu|cpu)$/.test(worker.type) ? "Omzetting" : "Taak";
      if (shownAbove && worker.file === shownAbove) {
        return <article className="active-task-card active-task-card--facts active-task-card__details" key={`${worker.nodeName}:${worker.id}`}>
          <h4>{kind}</h4>
          {facts}
        </article>;
      }
      return <article className={`active-task-card${healthcheck ? " active-task-card--check" : ""}`} key={`${worker.nodeName}:${worker.id}`}>
        <div className="active-task-card__main">
          <div className="active-task-card__artwork" aria-hidden="true"><Artwork src={toArtworkProxyUrl(row?.posterUrl ?? null, "thumb")} fallback={healthcheck ? "✓" : "▶"} /></div>
          <div className="active-task-card__identity">
            <span className="active-task-card__kind">{kind}</span>
            <h4 title={filename}>{title}</h4>
            {metadata.length ? <p>{metadata.join(" · ")}</p> : null}
            <strong className="active-task-card__phase">{workerPhase(worker)}</strong>
            {!row ? <small>Nog niet eenduidig aan een platformtaak gekoppeld</small> : null}
          </div>
          <div className="active-task-card__progress">
            <div><span>{progress == null ? "Actief · percentage onbekend" : "Voortgang van deze stap"}</span>{progress != null ? <strong>{progress.toLocaleString("nl-BE", { maximumFractionDigits: 1 })}%</strong> : null}</div>
            {progress != null ? <progress aria-label={`Voortgang ${filename}`} max={100} value={progress} /> : <span className="active-task-card__indeterminate" aria-hidden="true" />}
            <small>{workerTiming({ eta: null, startedAt: worker.startedAt })}</small>
          </div>
        </div>
        <details className="active-task-card__details"><summary>Bestandsdetails</summary>{facts}</details>
      </article>;
    }) : <div className="mission-empty"><strong>{unknown ? "Workerstatus onbekend" : activeCount ? "Actieve workers zonder taakdetails" : "Geen actieve workers"}</strong><p>{unknown ? "Wacht op een nieuwe Tdarr-meting." : "Platformtaken en bevestigde overdrachten staan in Wachtrij."}</p></div>}
  </section>;
}
