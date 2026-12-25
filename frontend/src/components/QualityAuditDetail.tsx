import { useState } from "react";
import { CircleAlert, CircleCheck, Info, ShieldCheck, TriangleAlert } from "lucide-react";
import { formatBytes, formatCodec, formatCount, formatDateTime, formatScore, titleWithEpisode } from "../lib/formatters";
import { getPreservationReasonLabel } from "../lib/statusDictionary";
import type { Av1HealthStatus, QualityAuditItem } from "../lib/types";
import { MediaEvidenceHeader } from "./MediaEvidenceHeader";
import { toArtworkProxyUrl } from "../lib/artwork";
import { LedgerEvidence } from "./LedgerEvidence";
import { IntelligenceState, QualityPassport } from "./QualityIntelligencePanels";
import { SourceUpgradeAction } from "./SourceUpgradeAction";
import { fileFacts } from "./QualityFileList";
import { EmptyState, Icon, PosterThumb, StepBar, Tag } from "./ui";
import { AV1_SAFEGUARD, dossierSource, dossierVerdict, qualityPathSteps, verdictTone } from "../lib/qualityRegiePresentation";
import { formatBitrate, WORKFLOW_META, AV1_HEALTH_META, PilotItem, COLLECTION_KIND_LABELS, densityExplanation, sampleExplanation, sourceConfidenceLabel, sourceEvidenceLevel, signalPercent } from "../lib/qualityAuditPresentation";

function PreservationEvidencePanel({ item }: { item: QualityAuditItem }) {
  const evidence = item.preservationEvidence;
  const observations = evidence?.observations ?? [];
  return <section className="preservation-dossier" aria-label="Tdarr-beslissingsbewijs">
    <header><div><span>Encoderbesluit · {evidence?.quality === "exact" ? "Exact hersteld" : "Beschikbaar bewijs"}</span><strong>{item.preservationReason ? getPreservationReasonLabel(item.preservationReason) : "Huidige codec behouden"}</strong></div><b>{evidence?.provenance === "tdarr-job-report" ? "Tdarr JobReport" : "Tdarr Flow"}</b></header>
    <p>{item.preservationDetail || "Voor dit oudere resultaat is geen verdere technische toelichting opgeslagen."}</p>
    {evidence ? <dl>
      <div><dt>Kwaliteitsgrens</dt><dd>{evidence.metric && evidence.threshold != null ? `${evidence.metric.toUpperCase()} ≥ ${evidence.threshold}` : "Metadata-veiligheid"}</dd></div>
      <div><dt>Groottegrens</dt><dd>{evidence.maximumSourcePercent != null ? `Maximaal ${evidence.maximumSourcePercent}% van de bronvideo` : "Niet van toepassing"}</dd></div>
      <div><dt>Proefbereik</dt><dd>{evidence.cqMin != null && evidence.cqMax != null ? `CQ ${evidence.cqMin}–${evidence.cqMax}` : "Beschermingscontrole"}</dd></div>
      <div><dt>Beeldstalen</dt><dd>{evidence.sampleCount && evidence.sampleDurationSeconds ? `${evidence.sampleCount} × ${evidence.sampleDurationSeconds} seconden` : "Niet van toepassing"}</dd></div>
    </dl> : null}
    {observations.length > 0 ? <div className="preservation-dossier__measurements"><div><span>CQ</span><span>{evidence?.metric?.toUpperCase() ?? "Score"}</span><span>Voorspelde videostream</span><span>Uitkomst</span></div>{observations.map((observation) => { const qualityPassed = evidence?.threshold == null || observation.score >= evidence.threshold; const sizePassed = evidence?.maximumSourcePercent == null || observation.predictedSourcePercent <= evidence.maximumSourcePercent; return <div key={`${observation.cq}-${observation.score}`}><strong>{observation.cq}</strong><span>{observation.score}</span><span>{observation.predictedSourcePercent}% van bron</span><b className={qualityPassed && sizePassed ? "is-pass" : "is-fail"}>{qualityPassed && sizePassed ? "Beide grenzen gehaald" : !qualityPassed && !sizePassed ? "Te groot én te weinig kwaliteit" : qualityPassed ? "Kwaliteit goed, te groot" : "Kleiner, kwaliteit te laag"}</b></div>; })}</div> : null}
    <div className="preservation-dossier__verdicts"><article><small>Codecuitkomst</small><strong>Niet opnieuw encoderen</strong><p>De geteste AV1-route bood vanuit dit bestand geen verantwoorde kwaliteits-/groottewinst.</p></article><article className={`is-${item.sourceDisposition.tone}`}><small>Onafhankelijk bronbesluit</small><strong>{item.sourceDisposition.label}</strong><p>{item.sourceDisposition.reasonLabel ?? item.sourceDisposition.summary}</p><code>{item.sourceDisposition.reasonCode ?? "source-reason-unavailable"}</code></article></div>
    <footer><strong>Belangrijk:</strong> geen nuttige AV1-encode is niet hetzelfde als een slechte bron. Alleen het bronbesluit bepaalt of opnieuw downloaden zinvol is.</footer>
  </section>;
}

function Av1HealthPanel({ item }: { item: QualityAuditItem }) {
  if (item.codec.toLocaleLowerCase() !== "av1") return null;
  const health = item.av1Health;
  const meta = AV1_HEALTH_META[health.status as Exclude<Av1HealthStatus, "not-av1">];
  return <section className={`av1-health-panel av1-health-panel--${meta?.tone ?? "active"}`} aria-label="AV1-gezondheidsrapport">
    <header><div><span>AV1-gezondheid · {health.mode === "reference" ? "Bronvergelijking" : health.mode === "no-reference" ? "Zonder originele bron" : "Metadata"}</span><h3>{health.label}</h3></div><b>{health.confidence === "high" ? "Sterk bewijs" : health.confidence === "medium" ? "Indicatief bewijs" : "Nog op te bouwen"}</b></header>
    <p>{health.summary}</p>
    <div className="av1-health-panel__proof">
      {health.metric ? <article><small>Objectieve vergelijking</small><strong>{health.metric.toUpperCase()} {formatScore(health.metricScore, 2)}</strong><span>{health.sampleCount ? `${health.sampleCount} × ${health.sampleDurationSeconds ?? "?"} sec.` : health.evidenceScope === "full-file" ? "Volledig bestand" : "Steekproeven"}</span></article> : null}
      <article><small>Beeldsteekproeven</small><strong>{item.deepAnalyzed ? sampleExplanation(item) : "Nog niet uitgevoerd"}</strong><span>{item.deepAnalyzed ? "Blokvorming en onscherpte zijn inhoudsafhankelijke signalen." : "De geplande auditor vult dit automatisch gefaseerd aan."}</span></article>
      <article><small>Vergelijkbare AV1-bestanden</small><strong>{health.densityPercentile != null ? `${formatScore(health.densityPercentile, 1)}e percentiel` : "Nog onvoldoende cohortdata"}</strong><span>{health.cohort ? `${health.cohort} · ${formatCount(health.cohortSize)} bestanden` : "Bitrate alleen bepaalt nooit de kwaliteit."}</span></article>
    </div>
    {health.reasons.length > 0 ? <ul>{health.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul> : null}
    <footer>{health.mode === "reference" ? "Dit resultaat kan de definitieve post-encode kwaliteitsgate onderbouwen." : "Zonder originele bron kan het platform afwijkingen vinden, maar nooit bewijzen dat alle oorspronkelijke details behouden zijn."}</footer>
  </section>;
}

const VERDICT_ICONS = { danger: CircleAlert, neutral: Info, ok: CircleCheck, warning: TriangleAlert } as const;

/** The dossier of one file: what it is, the verdict of the scan, the guarded action, its path, then the evidence. */
export function QualityDetail({ headingId, item, intelligence, onMutated, onTogglePilot, pilotSelected }: { headingId?: string; item: QualityAuditItem | null; intelligence: IntelligenceState; onMutated?: () => void; onTogglePilot?: (item: PilotItem) => void; pilotSelected?: boolean }) {
  const [historyOpen, setHistoryOpen] = useState(false);
  if (!item) {
    return <article className="kw-dossier kw-dossier--empty"><EmptyState title="Selecteer een bestand">Kies een titel of bestand in de lijst om het advies en de onderliggende signalen te bekijken.</EmptyState></article>;
  }
  const workflow = WORKFLOW_META[item.workflowLane];
  const provenPlaybackReplacement = item.playbackCompatibility?.status === "dolby-vision-only";
  const tone = verdictTone(item.decision.tone, provenPlaybackReplacement);
  const kind = COLLECTION_KIND_LABELS[item.collectionKind];
  const steps = qualityPathSteps(item);
  const isAv1 = item.codec.toLocaleLowerCase() === "av1";
  const offersSourceSearch = provenPlaybackReplacement || item.sourceDisposition.code === "replace-required" || item.sourceDisposition.code === "upgrade-optional";
  const offersPilot = item.decision.code === "ready-for-av1" && onTogglePilot !== undefined;
  const verdict = dossierVerdict(item);
  const sourceReasonLine = item.sourceDisposition.reasonLabel ?? "Geen exacte bronreden beschikbaar";
  const saidInVerdict = (text: string) => verdict.why !== "" && verdict.why.replace(/\.$/, "") === text.trim().replace(/\.$/, "");
  const av1SafeguardShown = verdict.safeguards.includes(AV1_SAFEGUARD);
  return (
    <article className="kw-dossier">
      <header className="kw-dossier__head">
        {item.library?.posterUrl ? <PosterThumb size="hero" src={toArtworkProxyUrl(item.library.posterUrl, "detail")} title={item.collectionTitle} /> : null}
        <div className="kw-dossier__identity">
          <p className="kw-dossier__kind">{[kind, item.collectionSubtitle && item.collectionSubtitle !== kind ? item.collectionSubtitle : null, dossierSource(item), provenPlaybackReplacement ? null : workflow.eyebrow].filter((part) => part !== null).join(" · ")}</p>
          <h2 id={headingId}>{titleWithEpisode(item.collectionTitle, item.path)}</h2>
          <p className="kw-dossier__facts">{fileFacts(item)}{item.sourceTier ? ` · ${item.sourceTier}` : ""}</p>
          <p className="kw-dossier__file">{item.name}</p>
        </div>
      </header>
      {/* One verdict that says it once (kort dossier): title, the concrete signal, the next step and the safeguards
          as tags. The longer wording that a paragraph and a second box used to repeat sits behind "Uitleg". */}
      <section aria-label="Oordeel van de scan" className={`kw-verdict kw-verdict--${tone}`}>
        <p className="kw-verdict__label"><Icon icon={VERDICT_ICONS[tone]} />{verdict.label}</p>
        <p className="kw-verdict__title"><strong>{verdict.title}</strong></p>
        {verdict.why ? <p className="kw-verdict__why">{verdict.why}</p> : null}
        <p className="kw-verdict__next">Volgende stap: {verdict.next}</p>
        {verdict.safeguards.length > 0 ? <ul aria-label="Waarborgen" className="kw-verdict__safeguards">
          {verdict.safeguards.map((safeguard) => <li key={safeguard}><Tag icon={ShieldCheck}>{safeguard}</Tag></li>)}
        </ul> : null}
        {verdict.explanation.length > 0 ? <details className="kw-verdict__more"><summary>Uitleg</summary><div>{verdict.explanation.map((line) => <p key={line}>{line}</p>)}</div></details> : null}
      </section>
      {item.probeError ? <p className="quality-detail__error" role="alert">Analysefout: {item.probeError}</p> : null}
      {offersSourceSearch || offersPilot ? <div className="kw-dossier__actions">
        {offersSourceSearch ? <SourceUpgradeAction item={item} onMutated={onMutated} /> : null}
        {offersPilot ? <button className="ds-button" onClick={() => onTogglePilot(item)} type="button">{pilotSelected ? "Verwijder uit pilot" : "Voeg toe aan veilige pilot"}</button> : null}
      </div> : null}
      <dl className="kw-facts">
        {/* A line the verdict already says (its why, or the AV1 safeguard with the next step) is not repeated here;
            the two-axis card in the evidence keeps the full source and codec wording. */}
        <div><dt>Bronbesluit</dt><dd>{item.sourceDisposition.label}{!saidInVerdict(sourceReasonLine) ? <small>{sourceReasonLine}</small> : null}{item.sourceDisposition.summary && item.sourceDisposition.summary !== item.sourceDisposition.reasonLabel && !saidInVerdict(item.sourceDisposition.summary) && !av1SafeguardShown ? <small>{item.sourceDisposition.summary}</small> : null}</dd></div>
        <div><dt>Codecactie</dt><dd>{item.codecDisposition.label}{item.codecDisposition.summary && !av1SafeguardShown ? <small>{item.codecDisposition.summary}</small> : null}</dd></div>
        <div><dt>Bronrisico</dt><dd>{item.redownloadPriority}/100<small>hoger = meer aandacht nodig</small></dd></div>
        <div><dt>Bewijsdekking</dt><dd>{sourceConfidenceLabel(item.sourceConfidence)}<small>staat los van het bronrisico</small></dd></div>
        <div><dt>Afspelen</dt><dd>{item.playbackCompatibility?.label ?? "Afspelen nog niet beoordeeld"}</dd></div>
        {/* The label alone can read as a guarantee; the summary carries its caveat. */}
        {isAv1 ? <div><dt>AV1-gezondheid</dt><dd>{item.av1Health.label}{item.av1Health.summary ? <small>{item.av1Health.summary}</small> : null}</dd></div> : null}
      </dl>
      {steps ? <StepBar label="Weg van dit bestand" steps={steps} /> : null}
      {item.library?.sourceUpgrade ? <details className="quality-source-followup"><summary>Opvolging bronvervanging · {{ requested: "Aangevraagd", searching: "Zoekopdracht gestart", detected: "Nieuwe import gemeld", failed: "Zoekopdracht mislukt", cancelled: "Geen nieuwe bron gevonden" }[item.library.sourceUpgrade.status]}</summary><p>Deze status komt uit de bestaande bronzoekopdracht. Een nieuwe import betekent nog niet dat de vervanging goedgekeurd of het afspeelprobleem opgelost is.</p><dl><div><dt>Aangevraagd</dt><dd>{formatDateTime(item.library.sourceUpgrade.requestedAt)}</dd></div><div><dt>Nieuwe import gemeld</dt><dd>{formatDateTime(item.library.sourceUpgrade.detectedAt)}</dd></div><div><dt>Oorspronkelijke bron</dt><dd>{item.library.sourceUpgrade.baselinePath}</dd></div><div><dt>Oorspronkelijke import</dt><dd>{formatDateTime(item.library.sourceUpgrade.baselineImportedAt)}</dd></div><div><dt>Oorspronkelijke grootte</dt><dd>{item.library.sourceUpgrade.baselineSizeBytes == null ? "Onbekend" : formatBytes(item.library.sourceUpgrade.baselineSizeBytes)}</dd></div></dl><small>De zoekstatus alleen bewijst geen geslaagde hercontrole van de nieuwe bestandsversie. Raadpleeg Vervangingen opvolgen voor het generatiegebonden bewijs. Het bron- en afspeeladvies hieronder geldt voor de getoonde scan.</small></details> : null}
      <details className="kw-disc">
        <summary>Technisch bewijs en metingen</summary>
        <div className="kw-disc__body">
          {/* Codec, HDR, resolution, source decision and playback already stand in the head and the facts above; the
              shared block adds the identifiers, tier and evidence level, so it opens with the evidence (Afwerking slice 3). */}
          <MediaEvidenceHeader identity={{ mediaId: item.library?.mediaId ?? null, reportItemId: item.id, title: item.collectionTitle, path: item.path }} source={{ codec: item.codec, hdr: item.hdrType, resolution: `${item.width}×${item.height}`, tier: item.sourceTier, confidence: item.sourceConfidence, sizeBytes: item.sizeBytes }} decision={{ label: item.sourceDisposition.label, reason: item.sourceDisposition.reasonLabel ?? item.sourceDisposition.summary, evidenceLevel: sourceEvidenceLevel(item.sourceDisposition.reasonCode) }} playbackStatus={item.playbackCompatibility?.status ?? null} showSourceLine={false} />
          {!provenPlaybackReplacement ? <section aria-label="Aanbevolen werkstroom"><p><strong>Aanbevolen werkstroom: {workflow.label}</strong></p><p>{workflow.description}</p></section> : null}
          <details className="quality-playback-evidence"><summary>Profielbewijs afspeelcompatibiliteit</summary><section className="quality-av1-clarifier" aria-label="Afspelen op HDR10-apparaten"><span>Jouw apparaten · HDR10 / HDR10+</span><strong>{item.playbackCompatibility?.label ?? "Afspelen nog niet beoordeeld"}</strong><p>{item.playbackCompatibility?.summary ?? "Dit rapport bevat nog geen gecontroleerde Dolby Vision-profielgegevens. Een nieuwe bronanalyse is nodig."}</p>{item.playbackCompatibility?.profile != null ? <small>Dolby Vision-profiel {item.playbackCompatibility.profile} · compatibiliteits-ID {item.playbackCompatibility.compatibilityId ?? "onbekend"} · basislaag {item.playbackCompatibility.baseLayerPresent === 1 ? "aanwezig" : "niet bevestigd"}</small> : null}</section></details>
          <Av1HealthPanel item={item} />
          {item.preservationReason ? <PreservationEvidencePanel item={item} /> : null}
          <section className="quality-two-axis" aria-label="Onafhankelijke bron- en codecbeslissing">
        <header><span>Twee onafhankelijke beslissingen</span><p>Een bestaande AV1 wordt nooit opnieuw naar AV1 gestuurd. Alleen een afzonderlijk bronalarm kan adviseren om later vanuit een betere bron een nieuwe AV1-versie te maken.</p></header>
        <div><article className={`quality-two-axis__card quality-two-axis__card--${item.sourceDisposition.tone}`}><small>1 · Bron en afspelen</small><strong>{item.sourceDisposition.label}</strong><p>{item.sourceDisposition.summary}</p><span className="quality-source-reason"><b>Bewijsniveau:</b> {sourceEvidenceLevel(item.sourceDisposition.reasonCode)}</span><span className="quality-source-reason"><b>Waarom:</b> {item.sourceDisposition.reasonLabel ?? "Geen exacte bronreden beschikbaar"}<code>{item.sourceDisposition.reasonCode ?? "source-reason-unavailable"}</code></span></article><i aria-hidden="true">→</i><article className={`quality-two-axis__card quality-two-axis__card--${item.codecDisposition.tone}`}><small>2 · Codecactie</small><strong>{item.codecDisposition.label}</strong><p>{item.codecDisposition.summary}</p></article></div>
      </section>
          <section className="quality-evidence" aria-label="Bronbewijs in één oogopslag">
        <header><div><p className="panel__meta">Meetbare signalen</p><h3>Bewijs in één oogopslag</h3></div><span>{item.deepAnalyzed ? "Diep gemeten" : "Snelle audit"}</span></header>
        <div className="quality-evidence__meters">
          <div><span><strong>Bronrisico</strong><b>{item.redownloadPriority}/100</b></span><i><em style={{ width: `${item.redownloadPriority}%` }} /></i></div>
          <div><span><strong>Videobitrate</strong><b>{formatBitrate(item.videoBitrateBps)}</b></span><i><em style={{ width: `${signalPercent(item.videoBitrateBps, 80_000_000)}%` }} /></i></div>
          <div><span><strong>Codec-dichtheid</strong><b>{formatScore(item.equivalentH264Bppf, 4)}</b></span><i><em style={{ width: `${signalPercent(item.equivalentH264Bppf, 0.2)}%` }} /></i></div>
        </div>
        <p>Signaalbalken tonen alleen gemeten brondata; ze zijn geen VMAF-score en geven geen automatische toestemming voor conversie.</p>
      </section>
          <details className="quality-technical">
        <summary>Technische signalen bekijken</summary>
        <dl className="quality-detail__grid">
          <div><dt>Video</dt><dd>{formatCodec(item.codec)} · {item.profile || "onbekend profiel"}</dd></div>
          <div><dt>Resolutie</dt><dd>{item.width}×{item.height} · {formatScore(item.fps, 3)} fps</dd></div>
          <div><dt>Bitrate</dt><dd>{formatBitrate(item.videoBitrateBps)}</dd></div>
          <div><dt>Hoeveelheid beelddata</dt><dd>{densityExplanation(item.equivalentH264Bppf)}<small>Technische waarde: {formatScore(item.equivalentH264Bppf, 4)} H.264-equivalent bits per pixel per frame</small></dd></div>
          <div><dt>HDR / kleurdiepte</dt><dd>{item.hdrType} · {item.bitDepth}-bit</dd></div>
          <div><dt>Audio</dt><dd>{item.audioCodecs || "onbekend"} · {item.maxAudioChannels || 0} kanalen</dd></div>
          <div><dt>Ondertitels</dt><dd>{formatCount(item.subtitleStreams)}</dd></div>
          <div><dt>Visuele beeldsteekproef</dt><dd>{sampleExplanation(item)}{item.deepAnalyzed ? <small>Technische waarden: blokvorming {(item.blockMean == null ? "n.v.t." : formatScore(item.blockMean, 3))} · onscherpte {(item.blurMean == null ? "n.v.t." : formatScore(item.blurMean, 2))}</small> : null}</dd></div>
        </dl>
        <div className="quality-detail__path"><span>Alleen-lezen pad</span><code>{item.path}</code></div>
      </details>
        </div>
      </details>
      {item.library ? <details className="quality-processing-history" onToggle={(event) => setHistoryOpen(event.currentTarget.open)}><summary>Verwerkingsgeschiedenis</summary><p>Deze geschiedenis hoort bij het gekoppelde bibliotheekbestand. De huidige import kan nieuwer zijn dan de getoonde kwaliteitsscan.</p>{historyOpen ? <LedgerEvidence key={item.library.mediaId} mediaId={item.library.mediaId} identity={{ title: item.collectionTitle, path: item.path }} /> : null}</details> : null}
      <details className="quality-secondary-analysis"><summary>Aanvullende bron- en AI-analyse</summary>
        <section className="quality-detail__recommendation">
          <h3>Historisch bronadvies</h3>
          <p>{item.recommendation || "Handmatige beoordeling aanbevolen."}</p>
          <p>{item.reasons || "Er werd geen expliciete waarschuwing geregistreerd."}</p>
          {provenPlaybackReplacement ? <small>Dit oudere bitrate- of bronadvies bepaalt de afspeelgeschiktheid niet. Het bewezen Dolby Vision-profiel hierboven is leidend.</small> : null}
        </section>
        <QualityPassport intelligence={intelligence} />
      </details>
    </article>
  );
}
