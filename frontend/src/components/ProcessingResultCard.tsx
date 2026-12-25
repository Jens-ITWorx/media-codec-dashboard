import { formatBytes, formatScore } from "../lib/formatters";
import type { QualityControlItem } from "../lib/types";
import { getPreservationReasonLabel } from "../lib/statusDictionary";
import { StatePill } from "./processingWorkspaceHelpers";

export function ProcessingResultCard({ item }: { item: QualityControlItem }) {
  const run = item.latestRun!;
  const hdrPolicyReevaluation = item.policyReevaluation === "dynamic-hdr-to-hdr10";
  const preserved =
    !hdrPolicyReevaluation && (run.preservationReason != null ||
    run.error?.startsWith("Bewust behouden:") === true);
  const confidence =
    item.sourceConfidence === "high"
      ? "uitgebreid gemeten"
      : item.sourceConfidence === "medium"
        ? "metadata compleet"
        : item.sourceConfidence === "low"
          ? "onvoldoende bewijs"
          : "bewijsdekking onbekend";
  const disposition = item.preservationDisposition;
  return (
    <article
      className={`processing-run ${preserved ? "processing-run--preserved" : ""}`}
    >
      <div className="processing-run__title">
        <StatePill state={item.workflowState} />
        <div>
          <strong>{item.title}</strong>
          <small>{run.externalRunId}</small>
        </div>
      </div>
      {hdrPolicyReevaluation ? (
        <>
          <dl>
            <div><dt>Oud besluit</dt><dd>Dynamische HDR beschermd</dd></div>
            <div><dt>Nieuw beleid</dt><dd>Verifieerbare HDR10-basis mag opnieuw worden beoordeeld</dd></div>
            <div><dt>Veiligheid</dt><dd>Alleen handmatig; niet opgenomen in automatische Tdarr-doorstroming</dd></div>
          </dl>
          <p className="processing-run__preserved">
            <strong>HDR10-herbeoordeling beschikbaar</strong>
            <span>Tdarr controleert bij de volgende poging opnieuw PQ/BT.2020, de HDR10-basislaag, XPSNR, grootte en alle streams.</span>
          </p>
        </>
      ) : preserved ? (
        <>
          <dl>
            <div>
              <dt>Eindbesluit</dt>
              <dd>{disposition?.label ?? "Optimaal behouden"}</dd>
            </div>
            <div>
              <dt>Bronbewijs</dt>
              <dd>
                {item.actionPriority == null
                  ? "Nog niet beoordeeld"
                  : `${item.actionPriority}/100 risico`}{" "}
                · {confidence}
              </dd>
            </div>
            <div>
              <dt>Tdarr-redencode</dt>
              <dd>
                {run.preservationReason
                  ? getPreservationReasonLabel(run.preservationReason)
                  : "Historisch resultaat zonder redencode"}
              </dd>
            </div>
            <div>
              <dt>Volgende stap</dt>
              <dd>{disposition?.nextAction ?? "Geen actie nodig"}</dd>
            </div>
          </dl>
          <p className="processing-run__preserved">
            <strong>
              {run.preservationDetail ??
                disposition?.summary ??
                "De bron is behouden binnen de ingestelde kwaliteitsgrenzen."}
            </strong>
            <span>
              Er is niets overschreven. Bronadvies en codecbesluit worden
              afzonderlijk bijgehouden.
            </span>
          </p>
          {run.preservationEvidence ? (
            <details className="processing-run__evidence">
              <summary>
                <span>Exact Tdarr-bewijs</span>
                <b>
                  {run.preservationEvidence.observations?.length === 1
                    ? "1 proefpunt"
                    : `${run.preservationEvidence.observations?.length ?? 0} proefpunten`}
                </b>
              </summary>
              <dl>
                <div>
                  <dt>Bewijsbron</dt>
                  <dd>
                    {run.preservationEvidence.provenance === "tdarr-job-report"
                      ? "Origineel Tdarr JobReport"
                      : "Tdarr Flow"}
                  </dd>
                </div>
                <div>
                  <dt>Norm</dt>
                  <dd>
                    {run.preservationEvidence.metric &&
                    run.preservationEvidence.threshold != null
                      ? `${run.preservationEvidence.metric.toUpperCase()} ≥ ${run.preservationEvidence.threshold}`
                      : "Metadata-veiligheid"}
                  </dd>
                </div>
                <div>
                  <dt>Groottegrens</dt>
                  <dd>
                    {run.preservationEvidence.maximumSourcePercent != null
                      ? `≤ ${run.preservationEvidence.maximumSourcePercent}% van bronvideo`
                      : "Niet van toepassing"}
                  </dd>
                </div>
                <div>
                  <dt>Conclusie</dt>
                  <dd>
                    Niet encoderen zegt niets over de noodzaak om de bron te
                    vervangen
                  </dd>
                </div>
              </dl>
              {run.preservationEvidence.observations?.length ? (
                <ul>
                  {run.preservationEvidence.observations.map((observation) => (
                    <li key={`${observation.cq}-${observation.score}`}>
                      <strong>CQ {observation.cq}</strong>
                      <span>
                        {run.preservationEvidence?.metric?.toUpperCase() ??
                          "score"}{" "}
                        {observation.score}
                      </span>
                      <b>{observation.predictedSourcePercent}% van bronvideo</b>
                    </li>
                  ))}
                </ul>
              ) : null}
            </details>
          ) : null}
        </>
      ) : (
        <>
          <dl>
            <div>
              <dt>Encoder</dt>
              <dd>
                {run.encoder ?? "Onbekend"}
                {run.cq != null ? ` · CQ ${run.cq}` : ""}
                {run.preset ? ` · ${run.preset}` : ""}
              </dd>
            </div>
            <div>
              <dt>Grootte</dt>
              <dd>
                {run.sourceSizeBytes == null ? "Onbekend" : formatBytes(run.sourceSizeBytes)} →{" "}
                {run.outputSizeBytes == null
                  ? "In afwachting"
                  : formatBytes(run.outputSizeBytes)}
                {run.savingPercent != null
                  ? ` · ${run.savingPercent}% bespaard`
                  : ""}
              </dd>
            </div>
            <div>
              <dt>Kwaliteitssteekproef</dt>
              <dd>
                {run.comparisonCount > 0
                  ? `${run.comparisonMetric?.toUpperCase() ?? "QC"} ${formatScore(run.comparisonScore, 2)} · ${run.sampleCount ?? "?"}×${run.sampleDurationSeconds ?? "?"}s · ${run.comparisonFailures} afgekeurd`
                  : "In afwachting"}
              </dd>
            </div>
            <div>
              <dt>Streams</dt>
              <dd>
                {run.streamValidationPassed == null
                  ? "In afwachting"
                  : run.streamValidationPassed
                    ? "Gevalideerd"
                    : "Mislukt"}
              </dd>
            </div>
            {run.policyVersion === "adaptive-av1-hdr10-fallback-v2" ? (
              <div>
                <dt>HDR-beleid</dt>
                <dd>Dynamische HDR → HDR10 · statische metadata en 10-bit uitvoer gevalideerd</dd>
              </div>
            ) : null}
          </dl>
          {run.error ? (
            <div className="processing-run__error">
              <strong>
                {run.failureCode
                  ? `Diagnose: ${run.failureCode}`
                  : "Tdarr-fout"}
              </strong>
              <span>{run.failureDetail || run.error}</span>
              {run.failureStage ? (
                <small>
                  Stap: {run.failureStage} ·{" "}
                  {run.failureRetryable
                    ? "veilig handmatig opnieuw te proberen"
                    : "controleer eerst bron en flow"}
                </small>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </article>
  );
}
