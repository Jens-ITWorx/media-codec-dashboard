import { Fragment, useCallback, useEffect, useId, useRef, useState, type MouseEvent } from "react";
import { formatBytes, formatCodec, formatCount, formatDateTime, formatPercent, formatScore } from "../lib/formatters";
import { getPreservationReasonLabel } from "../lib/statusDictionary";
import type { LiveOperations, StatisticsDistribution, StatisticsPayload } from "../lib/types";
import { toLedgerRouteUrl } from "../lib/filterQuery";
import { remainingShare } from "../lib/spine";
import { useEscapeClose } from "../hooks/useEscapeClose";
import { MeasurementChart, SavingsChart } from "./StatisticsChart";
import { SectionHeader, Skeleton } from "./ui";
import "./LedgerWorkspaceRegie.css";

/** The parts of a distribution whose key is a technical word, by the name the rest of the app gives them. */
const PART_NAMES: Record<string, string> = { h264: formatCodec("h264"), h265: formatCodec("h265"), hevc: formatCodec("hevc"), other: "Overige", unknown: "Onbekend" };

/** `sizeOnly` names a row whose percentage is a key figure already (the AV1 row of Codecdekking): it shows its size only. */
function Distribution({ items, label, sizeOnly }: { items: StatisticsDistribution[]; label: string; sizeOnly?: string }) {
  return (
    <div className="stats-distribution" aria-label={label}>
      {items.map((item) => (
        <div className="stats-distribution__row" key={item.key}>
          <div><span>{PART_NAMES[item.key.toLowerCase()] ?? item.key}</span><strong>{formatCount(item.files)}</strong></div>
          <div className="stats-distribution__track"><span style={{ width: `${item.percent}%` }} /></div>
          <small>{sizeOnly && item.key.toUpperCase() === sizeOnly ? (item.bytes > 0 ? formatBytes(item.bytes) : "") : `${formatPercent(item.percent)}${item.bytes > 0 ? ` · ${formatBytes(item.bytes)}` : ""}`}</small>
        </div>
      ))}
    </div>
  );
}

function Stat({ label, value, detail }: { label: string; value: string; detail: string }) {
  return <div className="stats-metric"><span>{label}</span><strong>{value}</strong><small>{detail}</small></div>;
}

function Tile({ label, note, value }: { label: string; note?: string; value: string }) {
  return <div className="gs-tile"><dt>{label}</dt><dd>{value}{note ? <span className="gs-tile__note">{note}</span> : null}</dd></div>;
}

/**
 * The proven gain as an area: the whole bar is what was converted (verified source bytes, the ledger summary), the
 * filled part is what is left, the open part after it is what came free. Without a verified conversion there is no
 * bar of 0%, only the sentence.
 */
function GainBar({ processing }: { processing: StatisticsPayload["processing"] }) {
  const share = processing.verifiedConversions > 0 ? remainingShare(processing.sourceBytes, processing.outputBytes) : null;
  const saved = Math.max(0, processing.savedBytes);
  return <section aria-labelledby="stats-gain-title" className="stats-gain">
    <h3 className="ds-label" id="stats-gain-title">Vrijgekomen ruimte</h3>
    {share === null || saved === 0
      ? <p className="stats-gain__none">Nog geen bewezen winst</p>
      : <div aria-label={`${formatBytes(saved)} vrijgekomen van ${formatBytes(processing.sourceBytes)} die is omgezet`} className="stats-gain__bar" role="img">
        <span className="stats-gain__rest" style={{ width: `${Math.round(share * 1000) / 10}%` }}>{formatBytes(processing.outputBytes)} in AV1</span>
        <span className="stats-gain__free">{formatBytes(saved)} vrijgekomen</span>
      </div>}
    <p className="stats-gain__note">Alleen omzettingen die de kwaliteits- en streamcontrole doorstonden, tellen mee.</p>
  </section>;
}

/** The season and episode of a measured file, from its path, so a series' runs are told apart in the list. */
function episodeCode(path: string | null | undefined): string | null {
  const match = path ? /S(\d{1,2})E(\d{1,3})/i.exec(path) : null;
  return match ? `S${match[1]!.padStart(2, "0")}E${match[2]!.padStart(2, "0")}` : null;
}

/** A calibration check: the dot is decoration, the state is said in words. */
function checkItem(ready: boolean, label: string) {
  return <span><i aria-hidden="true" className={ready ? "is-ready" : ""} /> {label}<span className="ds-visually-hidden">{ready ? ": klaar" : ": nog niet klaar"}</span></span>;
}

/** How many recent quality results the list shows; the header says so when there are more. */
const RECENT_RUNS_SHOWN = 5;
type RecentRun = StatisticsPayload["recentQualityRuns"][number];

function runStatus(run: RecentRun) {
  if (run.terminalOutcome === "retained") return "Behouden";
  if (!run.passed || run.validationPassed === false || run.terminalOutcome === "failed") return "Afwijking";
  if (!run.currentGeneration) return "Historisch";
  return run.validationPassed === true ? "Geverifieerd" : "Onbevestigd";
}

/** The page heading is "Resultaten"; this names the content of the Inzichten tab for the heading outline. */
const tabHeading = <h2 className="ds-visually-hidden">Inzichten</h2>;

export function StatisticsWorkspace({ data, error, loading, live, onOpenLedger, onRetry, openDecisions = null, sectionRequest }: {
  sectionRequest?: number;
  /** The open decisions of the live quality workspace: the same number Overzicht and Kwaliteit show. */
  openDecisions?: number | null;
  data: StatisticsPayload | null;
  error: string | null;
  loading: boolean;
  live: LiveOperations | null;
  /** Opens the Geschiedenis tab with the selection of a link inside the app (the href is the selection). */
  onOpenLedger?: (href: string) => void;
  onRetry?: () => void;
}) {
  const [periodDays, setPeriodDays] = useState(14);
  const [historyFilter, setHistoryFilter] = useState<"all" | "verified" | "current" | "historical" | "failed">("all");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const returnTo = useRef<HTMLButtonElement | null>(null);
  const runDetail = useRef<HTMLDivElement>(null);
  const runDetailId = useId();
  const trendHeading = useRef<HTMLHeadingElement>(null);
  const hasData = data != null;
  useEffect(() => {
    if (!hasData) return;
    const revealTrend = () => {
      if (location.hash !== "#stats-trend-title") return;
      trendHeading.current?.focus({ preventScroll: true });
      trendHeading.current?.scrollIntoView?.({ block: "start" });
    };
    revealTrend();
    window.addEventListener("hashchange", revealTrend);
    return () => window.removeEventListener("hashchange", revealTrend);
  }, [hasData, sectionRequest]);
  // Escape or Sluiten lets go of the run and puts the focus back on its row.
  const closeRun = useCallback(() => {
    setSelectedRunId(null);
    returnTo.current?.focus();
  }, []);
  useEscapeClose(selectedRunId !== null, closeRun, runDetail);
  function filterRuns(next: typeof historyFilter) {
    setHistoryFilter(next);
    setExpanded(false);
    setSelectedRunId(null);
  }
  if (!data && loading) return <div className="gs-insights">{tabHeading}<Skeleton label="Inzichten laden…" lines={6} /></div>;
  // Without figures an error is reported here, once, with a retry; without an error it is only a note.
  if (!data) return <div className="gs-insights">{tabHeading}<div className="gs-error" role={error ? "alert" : undefined}><strong>Inzichten zijn nog niet beschikbaar</strong><p>{error ?? "Vernieuw de pagina zodra de bibliotheek is gesynchroniseerd."}</p>{error && onRetry ? <button className="ds-button" onClick={onRetry} type="button">Opnieuw proberen</button> : null}</div></div>;

  const trend = data.trend.slice(-periodDays);
  const previous = data.trend.slice(-2 * periodDays, -periodDays);
  const totals = trend.reduce((sum, day) => ({ runs: sum.runs + day.runs, completed: sum.completed + day.completed, failed: sum.failed + day.failed, retained: sum.retained + (day.retained ?? 0), savedBytes: sum.savedBytes + day.savedBytes }), { runs: 0, completed: 0, failed: 0, retained: 0, savedBytes: 0 });
  const retentionKnown = trend.every(day => day.retained != null);
  const previousCompleted = previous.reduce((sum, day) => sum + day.completed, 0);
  // Same rule as the app's own links: only a plain primary click opens Geschiedenis in place.
  const followLedger = (event: MouseEvent<HTMLAnchorElement>, href: string) => {
    if (!onOpenLedger || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpenLedger(href);
  };
  const filteredRuns = data.recentQualityRuns.filter((run) => {
    if (historyFilter === "verified") return runStatus(run) === "Geverifieerd";
    if (historyFilter === "current") return run.currentGeneration;
    if (historyFilter === "historical") return !run.currentGeneration;
    if (historyFilter === "failed") return runStatus(run) === "Afwijking";
    return true;
  });
  const shownRuns = expanded ? filteredRuns : filteredRuns.slice(0, RECENT_RUNS_SHOWN);
  const audit = live?.audit;
  const calibration = data.quality.calibrationState === "learning"
    ? { label: "Actief lerend", copy: "Er zijn voldoende gemeten encodes om cohorttrends voorzichtig te gebruiken.", target: null }
    : data.quality.calibrationState === "pilot"
      ? { label: "Pilotfase", copy: "De eerste kwaliteitsmetingen zijn binnen. Bouw verder naar minstens 30 representatieve encodes.", target: 30 }
      : { label: "Kalibratie start", copy: "Nog geen volwaardige VMAF-corpus. Begin met een kleine mix van SDR, HDR, animatie en live-action.", target: 10 };

  // Compare only two complete windows.
  const periodComparison = previous.length === periodDays
    ? `${totals.completed - previousCompleted >= 0 ? "+" : ""}${formatCount(totals.completed - previousCompleted)} afgerond tegenover de vorige periode`
    : null;

  return (
    <section className="statistics-workspace gs-insights stats-sections">
      {tabHeading}
      {/* A failed refresh keeps the last figures and says so, once. */}
      {error ? <div className="gs-error gs-error--stale" role="alert"><p>{error} De laatst geladen cijfers blijven zichtbaar.</p>{onRetry ? <button className="ds-button" onClick={onRetry} type="button">Opnieuw proberen</button> : null}</div> : null}
      {!error && data.cache?.stale ? <p className="gs-hint" role="status">Verouderde cijfers · laatste momentopname {formatDateTime(data.cache.refreshedAt)}</p> : null}
      {/* A long page gets a way through it: the parts by name, always at hand. */}
      <nav aria-label="Onderdelen van Inzichten" className="stats-jump">
        {([["stats-gain-title", "Ruimte"], ["stats-trend-title", "Opbrengst"], ["stats-runs-title", "Laatste metingen"], ["stats-library-title", "Bibliotheek"], ["stats-vmaf-title", "Kwaliteit"], ["stats-evidence-title", "Bewijs"]] as const).map(([id, label]) =>
          <a href={`#${id}`} key={id} onClick={(event) => { const target = document.getElementById(id); if (!target) return; event.preventDefault(); target.scrollIntoView({ block: "start" }); }}>{label}</a>)}
      </nav>
      <GainBar processing={data.processing} />
      <section aria-labelledby="stats-trend-title" className="stats-panel stats-panel--trend ds-section">
          <div className="stats-period-head">
            <h3 ref={trendHeading} tabIndex={-1} id="stats-trend-title" className="ds-label">Opbrengst</h3>
            <label className="stats-period"><span className="sr-only">Periode</span><select value={periodDays} onChange={(event) => setPeriodDays(Number(event.target.value))}><option value={7}>Laatste 7 dagen</option><option value={14}>Laatste 14 dagen</option><option value={30}>Laatste 30 dagen</option></select></label>
          </div>
          <dl className="stats-totals" aria-label="Resultaten in deze periode">
            <div><dt>Bespaard</dt><dd>{trend.length ? formatBytes(totals.savedBytes) : "—"}</dd></div>
            <div><dt>Afgerond</dt><dd>{trend.length ? formatCount(totals.completed) : "—"}</dd></div>
          </dl>
          {trend.length > 0 && trend.length < periodDays ? <p>Slechts {trend.length} van de {periodDays} dagen beschikbaar.</p> : null}
          {trend.length > 0 && totals.runs === 0 ? <p>Nog geen uitkomsten in deze periode.</p> : null}
          <SavingsChart days={trend} />
          {trend.length > 0 ? <details className="stats-days"><summary>Dagcijfers en pogingen bekijken</summary>
          <SectionHeader
            description={`${formatCount(totals.completed)} afgerond, ${retentionKnown ? formatCount(totals.retained) : "—"} behouden, ${formatCount(totals.failed)} mislukt${periodComparison ? ` · ${periodComparison}` : ""}.`}
            title="Encode-activiteit"
          />
          <p>Per UTC-dag. Bespaarde ruimte telt alleen voor aantoonbaar geconverteerde, huidige bestanden. Afgeronde pogingen omvatten ook eerdere versies.</p>
          <ul className="stats-day-links">{trend.map((day) => {
            const period = { view: "attempts" as const, completedFrom: `${day.day}T00:00:00.000Z`, completedBefore: new Date(Date.parse(`${day.day}T00:00:00Z`) + 86400000).toISOString(), direction: "desc" as const };
            const dayLink = (href: string, label: string) => <a href={href} onClick={(event) => followLedger(event, href)}>{label}</a>;
            return <li key={day.day}><span>{day.day}</span>{dayLink(toLedgerRouteUrl("/ledger", period), `${day.runs} pogingen`)}{dayLink(toLedgerRouteUrl("/ledger", { ...period, attemptOutcome: "completed" }), `${day.completed} afgerond`)}{dayLink(toLedgerRouteUrl("/ledger", { ...period, attemptOutcome: "retained" }), `${day.retained ?? "—"} behouden`)}{dayLink(toLedgerRouteUrl("/ledger", { ...period, attemptOutcome: "failed" }), `${day.failed} mislukt`)}</li>;
          })}</ul><p>Elke link opent dezelfde selectie van geregistreerde pogingen, inclusief eerdere bestandsgeneraties. Nieuwe taakupdates kunnen de actuele aantallen wijzigen.</p></details> : null}
        </section>

      <section aria-labelledby="stats-runs-title" className="stats-panel stats-panel--quality-history ds-section">
          <div className="stats-period-head">
            <h3 className="ds-label" id="stats-runs-title">Laatste metingen</h3>
            <span>{shownRuns.length < filteredRuns.length ? `${shownRuns.length} van ${formatCount(filteredRuns.length)} getoond` : `${formatCount(filteredRuns.length)} zichtbaar`}</span>
          </div>
          <nav aria-label="Filter kwaliteitshistoriek">{([{ id: "all", label: "Alles" }, { id: "verified", label: "Geverifieerd" }, { id: "current", label: "Huidig" }, { id: "historical", label: "Historisch" }, { id: "failed", label: "Afwijkingen" }] as const).map((item) => <button aria-pressed={historyFilter === item.id} key={item.id} onClick={() => filterRuns(item.id)} type="button">{item.label}</button>)}</nav>
          {shownRuns.length === 0 ? <p>{historyFilter === "all" ? "Nog geen kwaliteitsmetingen beschikbaar." : "Geen metingen voor deze selectie."}</p> : null}
          <div className="stats-quality-history__list">{shownRuns.map(run => {
            const status = runStatus(run);
            const saving = status === "Geverifieerd" && run.savingPercent != null && run.savingPercent > 0;
            const open = selectedRunId === run.externalRunId;
            return <Fragment key={run.externalRunId}>
              <button aria-controls={open ? runDetailId : undefined} aria-expanded={open}
                onClick={event => {
                  returnTo.current = event.currentTarget;
                  setSelectedRunId(open ? null : run.externalRunId);
                }} type="button">
                <strong title={run.title}>{run.title}{episodeCode(run.sourcePath) ? <span className="stats-run__episode"> · {episodeCode(run.sourcePath)}</span> : null}</strong>
                <small>{formatDateTime(run.completedAt)}</small>
                <b className={saving ? "is-yield" : status === "Afwijking" ? "is-fail" : undefined}>
                  {saving ? <><span className="sr-only">Geverifieerd · </span>{formatPercent(run.savingPercent)}</> : status}
                </b>
              </button>
              {/* The detail opens under its own row. */}
              {open ? <div aria-label={run.title} className="stats-quality-run-detail" id={runDetailId} ref={runDetail} role="region">
                <div className="stats-quality-run-detail__top">
                  <p>{runStatus(run)} · {run.sourceCodec?.toUpperCase() ?? "Bron"} → {run.outputCodec?.toUpperCase() ?? "—"}</p>
                  <button aria-keyshortcuts="Escape" className="ds-button" onClick={closeRun} title="Sluiten (Esc)" type="button">Sluiten</button>
                </div>
                <dl><div><dt>VMAF</dt><dd>{formatScore(run.meanScore)}</dd></div><div><dt>Laagste segment</dt><dd>{run.percentile1 == null ? "Niet vastgelegd" : formatScore(run.percentile1)}</dd></div><div><dt>Grootteverschil</dt><dd>{run.savingPercent == null ? "Niet vastgelegd" : formatPercent(run.savingPercent)}</dd></div><div><dt>Bewijs</dt><dd>{run.evidenceScope === "full-file" ? "Volledig bestand" : run.sampleCount ? `${run.sampleCount} steekproeven` : "Historische scope onbekend"}</dd></div><div><dt>Streamcontrole</dt><dd>{run.validationPassed === true ? "Geslaagd" : run.validationPassed === false ? "Mislukt" : "Niet vastgelegd"}</dd></div><div><dt>Generatie</dt><dd>{run.currentGeneration ? "Huidig bestand" : "Historische output"}</dd></div></dl>
                <p><code>{run.sourcePath}</code></p>
              </div> : null}
            </Fragment>;
          })}</div>
          {filteredRuns.length > RECENT_RUNS_SHOWN ? <button className="ds-button" type="button" aria-expanded={expanded} onClick={() => { setExpanded(!expanded); setSelectedRunId(null); }}>{expanded ? "Minder tonen" : "Alle metingen tonen"}</button> : null}
      </section>

      <details className="stats-library ds-section" open>
        <summary className="ds-label" id="stats-library-title">Bibliotheek en kwaliteit</summary>
      <p className="gs-statement">Codecdekking, bronkwaliteit en het bewezen rendement van de AV1-workflow, geteld per fysiek videobestand.</p>
      <dl className="gs-tiles">
        <Tile label="Omgezet" note="bronopslag van de geverifieerde conversies" value={formatBytes(data.processing.sourceBytes)} />
        <Tile label="Geverifieerde conversies" note="actuele, fysiek unieke bestanden" value={formatCount(data.processing.verifiedConversions)} />
        <Tile label="Gemiddelde besparing" note="gewogen over geverifieerde bronbytes" value={formatPercent(data.processing.averageSavingPercent)} />
        <Tile label="AV1-dekking" value={`${data.library.av1Percent.toLocaleString("nl-BE")}%`} />
        <Tile label="Fysieke bestanden" value={formatCount(data.library.physicalFiles)} />
        <Tile label="Bronopslag" value={formatBytes(data.library.totalBytes)} />
      </dl>

          <div className="stats-metric-row">
            {/* Failed attempts are history (a retry or a better source followed), not a result: a note, not a headline. */}
            <Stat label="Voltooid" value={formatCount(data.processing.completed)} detail={`van ${formatCount(data.processing.runs)} runs in totaal · ${formatCount(data.processing.failed)} historische mislukte pogingen`} />
            {/* The ledger's open runs, not what Tdarr runs now (that is in Verwerking): a run that never got an end state stays open. */}
            <Stat label="Zonder eindstatus" value={formatCount(data.processing.active)} detail="runs in het logboek nog niet afgesloten" />
          </div>
        <div className="stats-sections">
        <section aria-labelledby="stats-codec-title" className="stats-panel stats-panel--codec">
          <SectionHeader description={`${formatCount(data.library.nonAv1Files)} bestanden nog niet in AV1`} id="stats-codec-title" title="Codecdekking" />
          <Distribution items={data.distributions.codecs} label="Codecverdeling" sizeOnly="AV1" />
        </section>

        {/* The former status strip (source analysis, last snapshot) is part of the source quality now. */}
        <section aria-labelledby="stats-quality-title" className="stats-panel stats-panel--quality">
          <SectionHeader
            description={audit?.status === "running"
              ? <span className="stats-live"><i aria-hidden="true" />Bronanalyse actief: <strong>{formatPercent(audit.percent)}</strong> · {formatCount(audit.completed)} van {formatCount(audit.total)} · {audit.currentFile ?? "bestand wordt bepaald"} · laatste snapshot {formatDateTime(data.assessment.generatedAt)}</span>
              : `Laatste kwaliteitssnapshot: ${formatDateTime(data.assessment.generatedAt)}`}
            id="stats-quality-title"
            title="Bronkwaliteit"
          />
          <div className="stats-quality-radar">
            <div><strong>{formatPercent(data.assessment.assessedPercent)}</strong><span>Beoordeeld</span>{data.assessment.assessed === data.library.physicalFiles ? null : <small>{formatCount(data.assessment.assessed)} bestanden</small>}</div>
            <div><strong>{formatCount(data.assessment.deepAnalyzed)}</strong><span>Diep geanalyseerd</span></div>
            <div><strong>{formatCount(data.assessment.hdr)}</strong><span>HDR-bronnen</span></div>
            <div><strong>{openDecisions == null ? "—" : formatCount(openDecisions)}</strong><span>Open beslissingen</span></div>
          </div>
          <Distribution items={data.distributions.sourceTiers.slice(0, 5)} label="Bronniveaus" />
        </section>

        {/* Calibration and the VMAF line in one section: both are about the same measurements. */}
        <section aria-labelledby="stats-vmaf-title" className="stats-panel stats-panel--vmaf-trend">
          <SectionHeader
            description={`${calibration.label} · ${formatCount(data.quality.measuredRuns)}${calibration.target ? ` van ${calibration.target}` : ""} metingen · gemiddelde steekproef-VMAF ${formatScore(data.quality.averageVmaf)} · laatste 30 dagen`}
            explanation={<><p>{calibration.copy}</p><p>De grafiek toont het aantal metingen per dag. Selecteer een dag voor de gemiddelde en laagste VMAF.</p></>}
            id="stats-vmaf-title"
            title="Kwaliteitsmetingen"
          />
          <div className="stats-calibration__checks">{checkItem((data.quality.sampledRuns ?? 0) > 0, `${formatCount(data.quality.sampledRuns ?? 0)} steekproefruns`)}{checkItem(data.quality.validatedRuns > 0, "Streamvalidatie")}{checkItem(data.quality.measuredRuns >= 30, "Cohortadvies")}</div>
          <MeasurementChart days={data.vmafTrend} />
          <Distribution items={data.quality.vmafDistribution} label="VMAF-scoreverdeling" />
        </section>

        <section aria-labelledby="stats-evidence-title" className="stats-panel stats-panel--evidence">
          <SectionHeader
            // The current AV1 generation is the same set as the AV1 row of Codecdekking, so its count is not repeated.
            description="Alle AV1-bestanden, huidige generatie"
            explanation={<p>Objectief geverifieerd en Historische AV1 tellen bestanden in de huidige bibliotheek. De lijst hierboven toont afzonderlijke metingen.</p>}
            id="stats-evidence-title"
            title="Wat is echt gemeten?"
          />
          <div className="stats-evidence-grid">
            <article><span>Objectief geverifieerd</span><strong>{formatCount(data.quality.evidence.platformVerified)}</strong><small>VMAF en streamcontrole</small></article>
            <article><span>Platform beheerd</span><strong>{formatCount(data.quality.evidence.platformManaged)}</strong><small>aantoonbaar uit deze workflow</small></article>
            <article><span>Zonder VMAF-eindbewijs</span><strong>{formatCount(data.quality.evidence.managedWithoutVmaf)}</strong><small>beheerd, zonder volledige bronvergelijking</small></article>
            <article><span>Historische AV1</span><strong>{formatCount(data.quality.evidence.legacyUnverified)}</strong><small>geen platformencode met bronbewijs</small></article>
          </div>
        </section>

        {data.workflow ? <section aria-labelledby="stats-workflow-title" className="stats-panel stats-panel--workflow">
          <SectionHeader description={`${formatCount(data.workflow.needsAttention)} vraagt aandacht`} id="stats-workflow-title" title="Waar elk bestand nu staat" />
          {/* Eight stages on 8, 4 or 2 columns: every row is full, never one tile on a row of its own. */}
          <div className="stats-workflow-funnel">
            <div><span>Te beoordelen</span><strong>{formatCount(data.workflow.assessmentPending)}</strong><small>bronanalyse ontbreekt</small></div>
            <div className="is-warning"><span>Bron vervangen verplicht</span><strong>{formatCount(data.workflow.replaceSource)}</strong><small>huidige bron blokkeert</small></div>
            <div className="is-review"><span>Bronupgrade aanbevolen</span><strong>{formatCount(data.workflow.upgradeRecommended)}</strong><small>huidig bestand blijft bruikbaar</small></div>
            <div className="is-review"><span>Handmatig nakijken</span><strong>{formatCount(data.workflow.manualReview)}</strong><small>bewijs is niet beslissend</small></div>
            <div><span>Naar AV1</span><strong>{formatCount(data.workflow.ready)}</strong><small>veilig klaar</small></div>
            <div className="is-live"><span>Actief</span><strong>{formatCount(data.workflow.processing)}</strong><small>in wachtrij of bezig</small></div>
            <div><span>Verifiëren</span><strong>{formatCount(data.workflow.verificationPending)}</strong><small>QC-bewijs afwachten</small></div>
            <div className="is-success"><span>Geverifieerd</span><strong>{formatCount(data.workflow.verified)}</strong><small>definitief geslaagd</small></div>
          </div>
          <footer className="stats-workflow-outcomes"><span>{formatCount(data.workflow.optimalRetain)} optimaal behouden</span><span>{formatCount(data.workflow.existingAv1)} bestaande AV1</span><span>{formatCount(data.sourceUpgrades.searching)} bronzoekacties actief</span><span>{formatCount(data.sourceUpgrades.detected)} nieuwe bronnen gevonden</span><span className={data.workflow.failed + data.sourceUpgrades.failed > 0 ? "is-danger" : ""}>{formatCount(data.workflow.failed + data.sourceUpgrades.failed)} actie vereist</span></footer>
        </section> : null}

        <details className="stats-disclosure">
          <summary>Technische verdelingen en behoudsredenen</summary>
          <section aria-labelledby="stats-preservation-title" className="stats-panel stats-panel--preservation">
            <SectionHeader description={`${formatCount(data.processing.preserved)} Tdarr-resultaten bewust behouden`} id="stats-preservation-title" title="Waarom bestanden behouden bleven" />
            {data.processing.preservationReasons.length > 0
              ? <Distribution items={data.processing.preservationReasons.map((item) => ({ ...item, key: getPreservationReasonLabel(item.key, "short") }))} label="Redenen voor bewust behoud" />
              : <p>Nog geen redenen vastgelegd.</p>}
          </section>
          <div className="stats-grid stats-grid--bottom">
            <section aria-labelledby="stats-resolution-title" className="stats-panel"><SectionHeader id="stats-resolution-title" title="Resolutieverdeling" /><Distribution items={data.distributions.resolutions} label="Resolutieverdeling" /></section>
            <section aria-labelledby="stats-hdr-title" className="stats-panel"><SectionHeader id="stats-hdr-title" title="HDR-landschap" /><Distribution items={data.distributions.hdr} label="HDR-verdeling" /></section>
            <section aria-labelledby="stats-identity-title" className="stats-panel stats-panel--identity"><SectionHeader id="stats-identity-title" title="Fysiek versus logisch" /><strong>{formatCount(data.library.sharedReferences)}</strong><p>extra afleveringsreferenties delen een bestaand videobestand. Daardoor blijven {formatCount(data.library.logicalRecords)} mediarecords correct doorzoekbaar zonder de workflowtelling op te blazen.</p><small>{formatCount(data.library.multiEpisodeFiles)} multi-episodebestanden</small></section>
          </div>
        </details>
      </div>
      </details>
    </section>
  );
}
