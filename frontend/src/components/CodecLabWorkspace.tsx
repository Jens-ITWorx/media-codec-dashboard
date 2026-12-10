import { useId } from "react";
import type { CodecLabExperiment, CodecLabMetric } from "../lib/codecLab";
import { formatBytes, formatDateTime } from "../lib/formatters";
import { EmptyState, Skeleton } from "./ui";
import { CodecLabImport } from "./CodecLabImport";
import "./CodecLabWorkspace.css";

const measurement = new Intl.NumberFormat("nl-BE", { maximumSignificantDigits: 15 });
const bitrate = new Intl.NumberFormat("nl-BE", { maximumFractionDigits: 2 });
const timing = new Intl.NumberFormat("nl-BE", { maximumSignificantDigits: 5 });

function Tool({ tool }: { tool: CodecLabExperiment["decoder"] }) {
  return <div>{[tool.implementation, tool.version, tool.build].filter(Boolean).join(" · ")}</div>;
}

function Metric({ label, metric, unit }: { label: string; metric?: CodecLabMetric | null; unit?: string }) {
  if (!metric) return null;
  return <div>
    <dt>{label}</dt>
    <dd>{measurement.format(metric.value)}{unit ? ` ${unit}` : ""}</dd>
  </div>;
}

function Experiment({ experiment }: { experiment: CodecLabExperiment }) {
  const headingId = useId();
  const { sample, encoder, decoder, output, metrics, environment } = experiment;
  const hasQualityMetrics = metrics.vmaf || metrics.xpsnr || metrics.psnr || metrics.ssim;
  const failedChecks = [
    output.streamIntegrityPassed === false && "Streamcontrole mislukt",
    output.hdrMetadataPassed === false && "HDR-metadatacontrole mislukt",
  ].filter(Boolean);
  const metricSources = Object.entries({ VMAF: metrics.vmaf, XPSNR: metrics.xpsnr, PSNR: metrics.psnr, SSIM: metrics.ssim });
  const setting = encoder.arguments.find((argument) => /^--(?:qp|crf|cq-level)=[\d.]+$/.test(argument));
  return <article aria-labelledby={headingId} className="codec-lab__experiment">
    <header className="codec-lab__identity">
      <span className="codec-lab__codec">{encoder.codec.toUpperCase()}</span>
      <div>
        <h3 id={headingId}>{sample.id}{setting ? <small> · {setting.slice(2).replace("=", " ").toUpperCase()}</small> : null}</h3>
        <p>{sample.width} × {sample.height} · {sample.dynamicRange.toUpperCase()} · {encoder.implementation}</p>
      </div>
      <time dateTime={experiment.createdAt}>{formatDateTime(experiment.createdAt)}</time>
    </header>
    {failedChecks.length ? <p className="codec-lab__failure">{failedChecks.join(" · ")}</p> : null}
    <dl aria-label="Bestand en snelheid" className="codec-lab__values">
      <div><dt>Bestandsgrootte</dt><dd>{formatBytes(output.sizeBytes)}</dd></div>
      <div><dt>Bitrate</dt><dd>{output.bitrateBitsPerSecond >= 10_000
        ? `${bitrate.format(output.bitrateBitsPerSecond / 1_000_000)} Mbit/s`
        : `${measurement.format(output.bitrateBitsPerSecond)} bit/s`}</dd></div>
      <div><dt>Encoderen</dt><dd>{timing.format(metrics.encodeSeconds)} s{metrics.encodeFps != null ? <small>{timing.format(metrics.encodeFps)} fps</small> : null}</dd></div>
      <div><dt>Decoderen</dt><dd>{timing.format(metrics.decodeSeconds)} s{metrics.decodeFps != null ? <small>{timing.format(metrics.decodeFps)} fps</small> : null}</dd></div>
    </dl>
    {hasQualityMetrics ? <dl aria-label="Kwaliteitsmetingen" className="codec-lab__values">
      <Metric label="VMAF" metric={metrics.vmaf} />
      <Metric label="XPSNR" metric={metrics.xpsnr} unit="dB" />
      <Metric label="PSNR" metric={metrics.psnr} unit="dB" />
      <Metric label="SSIM" metric={metrics.ssim} />
    </dl> : <p>Geen kwaliteitsmeting bij deze proef.</p>}
    <details>
      <summary>Herkomst en instellingen</summary>
      <dl className="codec-lab__facts">
        <div><dt>Experiment-ID</dt><dd><code>{experiment.experimentId}</code></dd></div>
        {metricSources.map(([label, metric]) => metric ? <div key={label}><dt>Meetmethode {label}</dt><dd>{[metric.implementation, metric.version, metric.model].filter(Boolean).join(" · ")}</dd></div> : null)}
        <div><dt>Importschema</dt><dd>{experiment.schemaVersion}</dd></div>
        <div><dt>Bron SHA-256</dt><dd><code>{sample.sha256}</code></dd></div>
        <div><dt>Bronformaat</dt><dd>{sample.width} × {sample.height} · {sample.bitDepth} bit · {measurement.format(sample.frameRate)} fps · {measurement.format(sample.durationSeconds)} s</dd></div>
        {sample.license ? <div><dt>Bronlicentie</dt><dd>{sample.license}</dd></div> : null}
        {sample.sourceUri ? <div><dt>Herkomst bron</dt><dd>{sample.sourceUri}</dd></div> : null}
        <div><dt>Encoder</dt><dd><Tool tool={encoder} />{encoder.hardwareAccelerated !== undefined ? <small>{encoder.hardwareAccelerated ? "Hardware" : "Software"}</small> : null}</dd></div>
        <div><dt>Decoder</dt><dd><Tool tool={decoder} />{decoder.hardwareAccelerated !== undefined ? <small>{decoder.hardwareAccelerated ? "Hardware" : "Software"}</small> : null}</dd></div>
        <div><dt>Encoderargumenten</dt><dd><code>{JSON.stringify(encoder.arguments)}</code></dd></div>
        <div><dt>Uitvoer SHA-256</dt><dd><code>{output.sha256}</code></dd></div>
        <div><dt>Uitvoerformaat</dt><dd>{output.container} · {output.pixelFormat} · {output.bitDepth} bit</dd></div>
        {output.streamIntegrityPassed != null ? <div><dt>Streamcontrole</dt><dd>{output.streamIntegrityPassed ? "Geslaagd" : "Mislukt"}</dd></div> : null}
        {output.hdrMetadataPassed != null ? <div><dt>HDR-metadatacontrole</dt><dd>{output.hdrMetadataPassed ? "Geslaagd" : "Mislukt"}</dd></div> : null}
        <div><dt>Omgeving</dt><dd>{[environment.os, environment.architecture, environment.cpu, environment.gpu, environment.gpuDriver].filter(Boolean).join(" · ")}</dd></div>
        {environment.toolchain ? <div><dt>Toolchain</dt><dd>{environment.toolchain}</dd></div> : null}
        {metrics.peakRamBytes != null ? <div><dt>Piekgeheugen</dt><dd>{formatBytes(metrics.peakRamBytes)}</dd></div> : null}
        {metrics.peakVramBytes != null ? <div><dt>Piekvideogeheugen</dt><dd>{formatBytes(metrics.peakVramBytes)}</dd></div> : null}
      </dl>
      {experiment.notes ? <p>{experiment.notes}</p> : null}
    </details>
  </article>;
}

export function CodecLabWorkspace({ data, error, loading, refreshing, onImported, onLoadMore, onRetry }: {
  data: CodecLabExperiment[] | null;
  error: string | null;
  loading: boolean;
  refreshing: boolean;
  onImported: () => void;
  onLoadMore?: () => void;
  onRetry: () => void;
}) {
  return <section aria-labelledby="codec-lab-title" className="codec-lab">
    <header className="codec-lab__heading">
      <h2 id="codec-lab-title">Codec Lab</h2>
      <p>Alleen voor onderzoek. De metingen van bronfragmenten staan apart van je mediabibliotheek en de kwaliteitsbeslissingen.</p>
    </header>
    {data !== null ? <CodecLabImport onImported={onImported} /> : null}
    {error ? <div className="gs-error" role="alert">
      <p>{error}{data?.length ? " De laatst geladen resultaten blijven zichtbaar." : ""}</p>
      <button className="ds-button" disabled={refreshing} onClick={onRetry} type="button">Opnieuw proberen</button>
    </div> : null}
    {loading ? <Skeleton label="Codec Lab laden…" lines={4} /> : null}
    {!error && data?.length === 0 ? <EmptyState title="Geen geïmporteerde experimenten">Importeer een experimentexport om de metingen en de gebruikte instellingen te bekijken.</EmptyState> : null}
    {data?.map((experiment) => <Experiment experiment={experiment} key={experiment.experimentId} />)}
    {!error && onLoadMore ? <div><button className="ds-button" disabled={refreshing} onClick={onLoadMore} type="button">{refreshing ? "Resultaten laden…" : "Meer resultaten"}</button></div> : null}
  </section>;
}
