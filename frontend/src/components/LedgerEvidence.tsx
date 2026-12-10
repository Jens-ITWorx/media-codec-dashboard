import { useEffect, useState } from "react";
import { apiFetch, readApiError, readApiJson } from "../lib/auth";
import { formatBytes, formatDateTime } from "../lib/formatters";
import { MediaEvidenceHeader, type MediaEvidenceDecision, type MediaEvidenceIdentity, type MediaEvidenceSource } from "./MediaEvidenceHeader";

type Evidence = {
  mediaId: number;
  currentRunId: string | null;
  attempts: Array<{
    id: string; current: boolean; state: string; terminalOutcome: string | null;
    startedAt: string | null; completedAt: string | null; createdAt: string;
    sourceImportedAt: string | null; sourceSizeBytes: number | null; outputSizeBytes: number | null;
    failureCode: string | null; failureStage: string | null; detail: string | null; preservationReason: string | null;
    pipelineVersion: string | null; policyVersion: string | null;
    comparisons: Array<{ metric: string; model: string; modelVersion: string; meanScore: number; threshold: number; passed: boolean; scope: string | null; sampleCount: number | null; sampleDurationSeconds: number | null }>;
    validation: { hdr: number; audio: number; subtitles: number; container: number } | null;
  }>;
  page: { offset: number; total: number; hasMore: boolean };
};

export function LedgerEvidence({ mediaId, expectedExternalRunId, identity, source, decision, playbackStatus }: { mediaId: number; expectedExternalRunId?: string; identity?: Omit<MediaEvidenceIdentity, "mediaId">; source?: MediaEvidenceSource | null; decision?: MediaEvidenceDecision | null; playbackStatus?: string | null }) {
  const [location, setLocation] = useState({mediaId,page:0});
  const page = location.mediaId === mediaId ? location.page : 0;
  const [result, setResult] = useState<{ key: string; data: Evidence } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const key = `${mediaId}:${page}:${retry}`;
  useEffect(() => {
    const controller = new AbortController();
    void apiFetch(`/api/platform/ledger/${mediaId}/evidence?offset=${page * 25}`, { signal: controller.signal })
      .then(async response => {
        if(!response.ok) throw new Error(await readApiError(response,"Het meetbewijs kon niet worden geladen"));
        const data=await readApiJson<Evidence>(response,"Het meetbewijs kon niet worden geladen");
        if(!Array.isArray(data.attempts) || !data.page || !Number.isFinite(data.page.total)) throw new Error("Meetbewijs bevat geen geldige pogingenpagina.");
        return data;
      })
      .then((data) => { if (!controller.signal.aborted) setResult({ key, data }); })
      .catch((error: unknown) => { if (!controller.signal.aborted) setFailure({ key, message: error instanceof Error ? error.message : "Meetbewijs niet beschikbaar" }); });
    return () => controller.abort();
  }, [key, mediaId, page]);
  const data = result?.key === key ? result.data : null;
  const error = failure?.key === key ? failure.message : null;
  const currentAttempt = data?.attempts.find((run) => run.current) ?? data?.attempts[0] ?? null;
  // A drawer can describe a queue item whose file has since been replaced.
  // When the caller supplies its exact run identity, never borrow the newer
  // generation's metadata to decorate that older queue item's source header.
  const observedAttempt = expectedExternalRunId
    ? data?.attempts.find((run) => run.id === expectedExternalRunId) ?? null
    : currentAttempt;
  const expectedAttemptMissing = Boolean(expectedExternalRunId && data && !observedAttempt);
  const expectedAttemptMatched = !expectedExternalRunId || Boolean(observedAttempt);
  const observedAttemptCurrent = observedAttempt
    ? expectedExternalRunId
      ? data?.currentRunId == null ? (observedAttempt.current ? true : null) : data.currentRunId === observedAttempt.id
      : observedAttempt.current
    : false;
  const headerSource: MediaEvidenceSource | null = !expectedAttemptMatched ? null : source || observedAttempt ? {
    codec: source?.codec ?? null,
    hdr: source?.hdr ?? null,
    resolution: source?.resolution,
    tier: source?.tier,
    confidence: source?.confidence,
    sizeBytes: source?.sizeBytes ?? observedAttempt?.sourceSizeBytes ?? null,
    importedAt: source?.importedAt ?? observedAttempt?.sourceImportedAt ?? null,
  } : null;
  return <section className="ledger-evidence" aria-label="Pogingen en meetbewijs">
    <h3>Pogingen en meetbewijs</h3>
    <p>De actuele uitkomst hoort bij de huidige bestandsgeneratie. Oudere pogingen blijven als geschiedenis zichtbaar.</p>
    {data ? <MediaEvidenceHeader identity={{ mediaId, title: identity?.title, path: identity?.path ?? null, reportItemId: identity?.reportItemId }} source={headerSource} decision={expectedAttemptMatched ? decision : null} playbackStatus={expectedAttemptMatched ? playbackStatus : null} attempt={observedAttempt ? { id: observedAttempt.id, current: observedAttemptCurrent, state: observedAttempt.state, terminalOutcome: observedAttempt.terminalOutcome, completedAt: observedAttempt.completedAt, comparisonCount: observedAttempt.comparisons.length, comparisonFailures: observedAttempt.comparisons.filter((comparison) => !comparison.passed).length, streamValidationPassed: observedAttempt.validation ? Object.values(observedAttempt.validation).every((value) => value === 1) : null } : null} /> : null}
    {expectedAttemptMissing ? <p role="status">Verwachte poging <code>{expectedExternalRunId}</code> ontbreekt op deze meetbewijspagina. De actuele generatie is niet aan deze bronregel gekoppeld.</p> : null}
    {error ? <p role="alert">{error} <button type="button" onClick={() => setRetry((value) => value + 1)}>Opnieuw proberen</button></p> : !data ? <p role="status">Meetbewijs laden…</p> : null}
    {data?.attempts.length === 0 ? <p>Geen geregistreerde verwerkingspogingen voor dit bestand.</p> : null}
    {data?.attempts.map((run) => <details key={run.id} open={run.current} className="ledger-evidence__attempt">
      <summary><strong>{run.current ? "Actuele uitkomst" : "Historische poging"}</strong><span>{formatDateTime(run.completedAt ?? run.createdAt)} · {run.terminalOutcome === "retained" || run.preservationReason ? "Bewust behouden" : ({ completed: "Afgerond", failed: "Mislukt", processing: "Bezig", queued: "In wachtrij" }[run.state] ?? "Onbekend")}</span></summary>
      {run.detail ? <p>{run.detail}</p> : null}
      <dl className="ledger-detail__grid">
        <div><dt>Bronimport</dt><dd>{run.sourceImportedAt ? formatDateTime(run.sourceImportedAt) : "Niet vastgelegd"}</dd></div>
        <div><dt>Brongrootte</dt><dd>{run.sourceSizeBytes == null ? "Niet vastgelegd" : formatBytes(run.sourceSizeBytes)}</dd></div>
        <div><dt>Flow / beleid</dt><dd>{run.pipelineVersion ?? "Niet vastgelegd"} / {run.policyVersion ?? "Niet vastgelegd"}</dd></div>
        {run.failureCode ? <div><dt>Fout / fase</dt><dd>{run.failureCode} / {run.failureStage ?? "Onbekend"}</dd></div> : null}
      </dl>
      {run.comparisons.length === 0 ? <p>Geen objectieve kwaliteitsvergelijking geregistreerd.</p> : run.comparisons.map((comparison, index) => <div className="ledger-evidence__measurement" key={index}>
        <strong>{comparison.metric.toUpperCase()} {comparison.meanScore.toLocaleString("nl-BE", { maximumFractionDigits: 2 })}</strong>
        <span>Grens {comparison.threshold} · {comparison.passed ? "Geslaagd" : "Afgekeurd"}</span>
        <small>{comparison.scope === "full-file" ? "Volledig bestand" : comparison.scope === "sampled-aggregate" ? `Steekproef · ${comparison.sampleCount ?? "onbekend aantal"} fragmenten van ${comparison.sampleDurationSeconds ?? "onbekende"} seconden` : "Meetscope niet vastgelegd"} · {comparison.model} {comparison.modelVersion}</small>
      </div>)}
      {run.validation ? <dl className="ledger-detail__grid">{Object.entries({ hdr: "HDR", audio: "Audio", subtitles: "Ondertitels", container: "Container" }).map(([field, label]) => <div key={field}><dt>{label}</dt><dd>{run.validation![field as keyof NonNullable<typeof run.validation>] === 1 ? "Controle geslaagd" : "Controle afgekeurd"}</dd></div>)}</dl> : <p>Streamcontrole ontbreekt.</p>}
      <small>Poging: <code>{run.id}</code></small>
    </details>)}
    <nav aria-label="Pagina's met pogingen"><button type="button" disabled={page === 0} onClick={() => setLocation({mediaId,page:page-1})}>Vorige pogingen</button><span>Pagina {page + 1}</span><button type="button" disabled={!data?.page.hasMore} onClick={() => setLocation({mediaId,page:page+1})}>Meer pogingen</button></nav>
  </section>;
}
