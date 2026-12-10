import { useState, type CSSProperties, type MouseEvent } from "react";
import { formatBytes, formatCount, formatDateTime, formatPercent } from "../lib/formatters";
import { getPreservationReasonLabel } from "../lib/statusDictionary";
import type { LiveOperations, StatisticsDistribution, StatisticsPayload } from "../lib/types";
import { toLedgerRouteUrl } from "../lib/filterQuery";
import { SectionHeader, Skeleton } from "./ui";
import "./LedgerWorkspaceRegie.css";

/** `sizeOnly` names a row whose percentage is a key figure already (the AV1 row of Codecdekking): it shows its size only. */
function Distribution({ items, label, sizeOnly }: { items: StatisticsDistribution[]; label: string; sizeOnly?: string }) {
  return (
    <div className="stats-distribution" aria-label={label}>
      {items.map((item, index) => (
        <div className="stats-distribution__row" key={item.key}>
          <div><span><i style={{ "--series-index": index } as CSSProperties} />{item.key}</span><strong>{formatCount(item.files)}</strong></div>
          <div className="stats-distribution__track"><span style={{ width: `${Math.max(item.percent, item.files > 0 ? 1 : 0)}%`, "--series-index": index } as CSSProperties} /></div>
          <small>{sizeOnly && item.key.toUpperCase() === sizeOnly ? (item.bytes > 0 ? formatBytes(item.bytes) : "") : `${formatPercent(item.percent)}${item.bytes > 0 ? ` · ${formatBytes(item.bytes)}` : ""}`}</small>
        </div>
      ))}
    </div>
  );
}

function Stat({ label, value, detail }: { label: string; value: string; detail: string }) {
  return <div className="stats-metric"><span>{label}</span><strong>{value}</strong><small>{detail}</small></div>;
}

function Tile({ label, lead = false, note, value }: { label: string; lead?: boolean; note?: string; value: string }) {
  return <div className={lead ? "gs-tile gs-tile--lead" : "gs-tile"}><dt>{label}</dt><dd>{value}{note ? <span className="gs-tile__note">{note}</span> : null}</dd></div>;
}

/** A calibration check: the dot is decoration, the state is said in words. */
function checkItem(ready: boolean, label: string) {
  return <span><i aria-hidden="true" className={ready ? "is-ready" : ""} /> {label}<span className="ds-visually-hidden">{ready ? ": klaar" : ": nog niet klaar"}</span></span>;
}

/** How many recent quality results the list shows; the header says so when there are more. */
const RECENT_RUNS_SHOWN = 20;

/** The page heading is "Resultaten"; this names the content of the Inzichten tab for the heading outline. */
const tabHeading = <h2 className="ds-visually-hidden">Inzichten</h2>;

export function StatisticsWorkspace({ data, error, loading, live, onOpenLedger, onRetry }: {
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
  if (!data && loading) return <div className="gs-insights">{tabHeading}<Skeleton label="Inzichten laden…" lines={6} /></div>;
  // Without figures an error is reported here, once, with a retry; without an error it is only a note.
  if (!data) return <div className="gs-insights">{tabHeading}<div className="gs-error" role={error ? "alert" : undefined}><strong>Inzichten zijn nog niet beschikbaar</strong><p>{error ?? "Vernieuw de pagina zodra de bibliotheek is gesynchroniseerd."}</p>{error && onRetry ? <button className="ds-button" onClick={onRetry} type="button">Opnieuw proberen</button> : null}</div></div>;

  const trend = data.trend.slice(-periodDays);
  const previous = data.trend.slice(-2 * periodDays, -periodDays);
  const totals = trend.reduce((sum, day) => ({ runs: sum.runs + day.runs, completed: sum.completed + day.completed, failed: sum.failed + day.failed, retained: sum.retained + (day.retained ?? 0), savedBytes: sum.savedBytes + day.savedBytes }), { runs: 0, completed: 0, failed: 0, retained: 0, savedBytes: 0 });
  const previousCompleted = previous.reduce((sum, day) => sum + day.completed, 0);
  const maxRuns = Math.max(1, ...trend.map((item) => item.runs));
  const maxVmafMeasurements = Math.max(1, ...data.vmafTrend.map((item) => item.measured));
  // Same rule as the app's own links: only a plain primary click opens Geschiedenis in place.
  const followLedger = (event: MouseEvent<HTMLAnchorElement>, href: string) => {
    if (!onOpenLedger || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpenLedger(href);
  };
  const filteredRuns = data.recentQualityRuns.filter((run) => {
    if (historyFilter === "verified") return run.currentGeneration && run.passed && run.validationPassed !== false;
    if (historyFilter === "current") return run.currentGeneration;
    if (historyFilter === "historical") return !run.currentGeneration;
    if (historyFilter === "failed") return !run.passed || run.validationPassed === false;
    return true;
  });
  const selectedRun = data.recentQualityRuns.find((run) => run.externalRunId === selectedRunId) ?? null;
  const audit = live?.audit;
  const calibration = data.quality.calibrationState === "learning"
    ? { label: "Actief lerend", copy: "Er zijn voldoende gemeten encodes om cohorttrends voorzichtig te gebruiken.", target: null }
    : data.quality.calibrationState === "pilot"
      ? { label: "Pilotfase", copy: "De eerste kwaliteitsmetingen zijn binnen. Bouw verder naar minstens 30 representatieve encodes.", target: 30 }
      : { label: "Kalibratie start", copy: "Nog geen volwaardige VMAF-corpus. Begin met een kleine mix van SDR, HDR, animatie en live-action.", target: 10 };

  // The comparison is part of the visible line when the previous period is complete; otherwise Uitleg says why not.
  const periodComparison = previous.length === periodDays
    ? `${totals.completed - previousCompleted >= 0 ? "+" : ""}${formatCount(totals.completed - previousCompleted)} afgerond tegenover de vorige periode`
    : null;

  return (
    <section className="statistics-workspace gs-insights">
      {tabHeading}
      {/* A failed refresh keeps the last figures and says so, once. */}
      {error ? <div className="gs-error gs-error--stale" role="alert"><p>{error} De laatst geladen cijfers blijven zichtbaar.</p>{onRetry ? <button className="ds-button" onClick={onRetry} type="button">Opnieuw proberen</button> : null}</div> : null}
      <p className="gs-statement">Codecdekking, bronkwaliteit en het bewezen rendement van de AV1-workflow, geteld per fysiek videobestand.</p>
      {/* Afwerking slice 4: the one row of key figures. Every figure on this screen appears once; the verified saving
          leads. The media records moved to "Fysiek versus logisch", where the difference is explained; the number of AV1
          files is the AV1 row of Codecdekking. */}
      <dl className="gs-tiles">
        <Tile label="Geverifieerde besparing" lead note="alleen volledig bewezen output" value={formatBytes(data.processing.savedBytes)} />
        <Tile label="Geverifieerde conversies" note="actuele, fysiek unieke bestanden" value={formatCount(data.processing.verifiedConversions)} />
        <Tile label="Gemiddelde besparing" note="gewogen over geverifieerde bronbytes" value={formatPercent(data.processing.averageSavingPercent)} />
        <Tile label="AV1-dekking" value={`${data.library.av1Percent.toLocaleString("nl-BE")}%`} />
        <Tile label="Fysieke bestanden" value={formatCount(data.library.physicalFiles)} />
        <Tile label="Bronopslag" value={formatBytes(data.library.totalBytes)} />
      </dl>

      <div className="stats-sections">
        <section aria-labelledby="stats-trend-title" className="stats-panel stats-panel--trend">
          <SectionHeader
            actions={<label className="stats-period">Periode <select value={periodDays} onChange={(event) => setPeriodDays(Number(event.target.value))}><option value={7}>Laatste 7 dagen</option><option value={14}>Laatste 14 dagen</option><option value={30}>Laatste 30 dagen</option></select></label>}
            description={`${formatCount(totals.completed)} afgerond, ${formatCount(totals.retained)} behouden, ${formatCount(totals.failed)} mislukt · ${formatBytes(totals.savedBytes)} ruimtewinst${periodComparison ? ` · ${periodComparison}` : ""}.`}
            explanation={<><p>{trend.length} dagen in deze momentopname, geteld per UTC-kalenderdag.{periodComparison ? "" : " Vergelijkingsperiode nog niet volledig beschikbaar."}</p><p>De ruimtewinst telt alleen huidige bestanden met volledig bewezen output.</p></>}
            id="stats-trend-title"
            title="Encode-activiteit"
          />
          <p className="sr-only" id="encode-trend-description">Aantal encodepogingen en voltooide encodes per dag. De volledige waarden volgen direct na de grafiek.</p>
          <div className="stats-trend" aria-describedby="encode-trend-description" aria-label="Verwerking per dag" role="img">
            {trend.map((item) => <div aria-hidden="true" key={item.day}><span style={{ height: `${Math.max(item.runs > 0 ? 8 : 2, (item.runs / maxRuns) * 100)}%` }}><i style={{ height: `${item.runs === 0 ? 0 : (item.completed / item.runs) * 100}%` }} /></span><small>{new Date(`${item.day}T12:00:00`).toLocaleDateString("nl-BE", { day: "numeric" })}</small></div>)}
          </div>
          <ul className="sr-only">{trend.map((item) => <li key={item.day}>{item.day}: {item.runs} pogingen, {item.completed} voltooid, {item.failed} mislukt, {formatBytes(item.savedBytes)} bespaard.</li>)}</ul>
          <div className="stats-metric-row">
            <Stat label="Voltooid" value={formatCount(data.processing.completed)} detail={`van ${formatCount(data.processing.runs)} runs in totaal`} />
            <Stat label="Mislukt" value={formatCount(data.processing.failed)} detail="historische mislukte pogingen" />
            <Stat label="Actieve Tdarr-taken" value={formatCount(data.processing.active)} detail="nu bezig" />
          </div>
          <details><summary>Dagcijfers en pogingen bekijken</summary><ul className="stats-day-links">{trend.map((day) => {
            const period = { view: "attempts" as const, completedFrom: `${day.day}T00:00:00.000Z`, completedBefore: new Date(Date.parse(`${day.day}T00:00:00Z`) + 86400000).toISOString(), direction: "desc" as const };
            const dayLink = (href: string, label: string) => <a href={href} onClick={(event) => followLedger(event, href)}>{label}</a>;
            return <li key={day.day}><span>{day.day}</span>{dayLink(toLedgerRouteUrl("/ledger", period), `${day.runs} pogingen`)}{dayLink(toLedgerRouteUrl("/ledger", { ...period, attemptOutcome: "completed" }), `${day.completed} afgerond`)}{dayLink(toLedgerRouteUrl("/ledger", { ...period, attemptOutcome: "retained" }), `${day.retained ?? 0} behouden`)}{dayLink(toLedgerRouteUrl("/ledger", { ...period, attemptOutcome: "failed" }), `${day.failed} mislukt`)}</li>;
          })}</ul><p>Elke link opent dezelfde selectie van geregistreerde pogingen, inclusief eerdere bestandsgeneraties. Nieuwe taakupdates kunnen de actuele aantallen wijzigen.</p></details>
        </section>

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
            <div><strong>{formatCount(data.assessment.review)}</strong><span>Te controleren</span></div>
          </div>
          <Distribution items={data.distributions.sourceTiers.slice(0, 5)} label="Bronniveaus" />
        </section>

        {/* Calibration and the VMAF line in one section: both are about the same measurements. */}
        <section aria-labelledby="stats-vmaf-title" className="stats-panel stats-panel--vmaf-trend">
          <SectionHeader
            description={`${calibration.label} · ${formatCount(data.quality.measuredRuns)}${calibration.target ? ` van ${calibration.target}` : ""} metingen · gemiddelde steekproef-VMAF ${data.quality.averageVmaf ?? "—"} · laatste 30 dagen`}
            explanation={<><p>{calibration.copy}</p><p>De grafiek toont per dag het aantal metingen en de gemiddelde VMAF, los van de periodekeuze bij Encode-activiteit.</p></>}
            id="stats-vmaf-title"
            title="Kwaliteitsmetingen"
          />
          <div className="stats-calibration__checks">{checkItem((data.quality.sampledRuns ?? 0) > 0, `${formatCount(data.quality.sampledRuns ?? 0)} steekproefruns`)}{checkItem(data.quality.validatedRuns > 0, "Streamvalidatie")}{checkItem(data.quality.measuredRuns >= 30, "Cohortadvies")}</div>
          <div className="stats-chart-legend" aria-hidden="true"><span><i /> Aantal metingen</span><span><i /> Gemiddelde VMAF</span></div>
          <p className="sr-only" id="vmaf-trend-description">Aantal VMAF-metingen en gemiddelde score per dag. De volledige waarden volgen direct na de grafiek.</p>
          <div className="stats-vmaf-chart" aria-describedby="vmaf-trend-description" aria-label="VMAF-metingen per dag" role="img">
            {data.vmafTrend.map((item) => <div aria-hidden="true" key={item.day}><span style={{ height: `${Math.max(item.measured > 0 ? 9 : 2, (item.measured / maxVmafMeasurements) * 100)}%` }}><i style={{ height: `${item.averageScore == null ? 0 : Math.max(4, Math.min(100, (item.averageScore - 90) * 10))}%` }} /></span><small>{new Date(`${item.day}T12:00:00`).toLocaleDateString("nl-BE", { day: "numeric" })}</small></div>)}
          </div>
          <ul className="sr-only">{data.vmafTrend.map((item) => <li key={item.day}>{item.day}: {item.measured} metingen, gemiddelde {item.averageScore ?? "niet beschikbaar"}, minimum {item.minimumScore ?? "niet beschikbaar"}, {item.failed} mislukt.</li>)}</ul>
          <Distribution items={data.quality.vmafDistribution} label="VMAF-scoreverdeling" />
        </section>

        <section aria-labelledby="stats-evidence-title" className="stats-panel stats-panel--evidence">
          <SectionHeader
            // The current AV1 generation is the same set as the AV1 row of Codecdekking, so its count is not repeated.
            description="Alle AV1-bestanden, huidige generatie"
            explanation={<p>Objectief geverifieerd en Historische AV1 zijn ook filters: ze tonen de bijbehorende recente kwaliteitsresultaten.</p>}
            id="stats-evidence-title"
            title="Wat is echt gemeten?"
          />
          <div className="stats-evidence-grid">
            <button aria-pressed={historyFilter === "verified"} onClick={() => setHistoryFilter(historyFilter === "verified" ? "all" : "verified")} type="button"><span>Objectief geverifieerd</span><strong>{formatCount(data.quality.evidence.platformVerified)}</strong><small>VMAF en streamcontrole</small></button>
            <article><span>Platform beheerd</span><strong>{formatCount(data.quality.evidence.platformManaged)}</strong><small>aantoonbaar uit deze workflow</small></article>
            <article><span>Zonder VMAF-eindbewijs</span><strong>{formatCount(data.quality.evidence.managedWithoutVmaf)}</strong><small>beheerd, zonder volledige bronvergelijking</small></article>
            <button aria-pressed={historyFilter === "historical"} onClick={() => setHistoryFilter(historyFilter === "historical" ? "all" : "historical")} type="button"><span>Historische AV1</span><strong>{formatCount(data.quality.evidence.legacyUnverified)}</strong><small>geen platformencode met bronbewijs</small></button>
          </div>
        </section>

        <section aria-labelledby="stats-runs-title" className="stats-panel stats-panel--quality-history">
          <SectionHeader description={filteredRuns.length > RECENT_RUNS_SHOWN ? `${RECENT_RUNS_SHOWN} van ${formatCount(filteredRuns.length)} getoond` : `${formatCount(filteredRuns.length)} zichtbaar`} id="stats-runs-title" title="Recente kwaliteitsresultaten" />
          <nav aria-label="Filter kwaliteitshistoriek">{([{ id: "all", label: "Alles" }, { id: "verified", label: "Geverifieerd" }, { id: "current", label: "Huidige files" }, { id: "historical", label: "Historisch" }, { id: "failed", label: "Afwijkingen" }] as const).map((item) => <button aria-pressed={historyFilter === item.id} key={item.id} onClick={() => setHistoryFilter(item.id)} type="button">{item.label}</button>)}</nav>
          <div className="stats-quality-history__list">{filteredRuns.slice(0, RECENT_RUNS_SHOWN).map((run) => <button aria-expanded={selectedRunId === run.externalRunId} key={run.externalRunId} onClick={() => setSelectedRunId(selectedRunId === run.externalRunId ? null : run.externalRunId)} type="button"><span className={run.passed && run.validationPassed !== false ? "is-pass" : "is-fail"}>{run.meanScore.toFixed(2)}<span className="ds-visually-hidden">{run.passed && run.validationPassed !== false ? ", Geslaagd" : ", Afwijking"}</span></span><div><strong title={run.title}>{run.title}</strong><small>{run.sourceCodec?.toUpperCase() ?? "BRON"} → {run.outputCodec?.toUpperCase() ?? "AV1"} · {formatDateTime(run.completedAt)}</small></div><b>{formatPercent(run.savingPercent)}</b></button>)}</div>
          {selectedRun ? <section className="stats-quality-run-detail"><header><strong>{selectedRun.title}</strong><button onClick={() => setSelectedRunId(null)} type="button" aria-label="Sluit details">×</button></header><dl><div><dt>VMAF</dt><dd>{selectedRun.meanScore.toFixed(2)}</dd></div><div><dt>Laagste segment</dt><dd>{selectedRun.percentile1?.toFixed(2) ?? "Niet vastgelegd"}</dd></div><div><dt>Ruimtewinst</dt><dd>{selectedRun.savingPercent == null ? "Niet vastgelegd" : formatPercent(selectedRun.savingPercent)}</dd></div><div><dt>Bewijs</dt><dd>{selectedRun.evidenceScope === "full-file" ? "Volledige film" : selectedRun.sampleCount ? `${selectedRun.sampleCount} steekproeven` : "Historische scope onbekend"}</dd></div><div><dt>Streamcontrole</dt><dd>{selectedRun.validationPassed === true ? "Geslaagd" : selectedRun.validationPassed === false ? "Mislukt" : "Niet vastgelegd"}</dd></div><div><dt>Generatie</dt><dd>{selectedRun.currentGeneration ? "Huidige file" : "Historische output"}</dd></div></dl><p title={selectedRun.sourcePath}>{selectedRun.sourcePath}</p></section> : null}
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
          <summary><span><small>Verdieping</small><strong>Technische verdelingen en behoudsredenen</strong></span><b>Open details</b></summary>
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
    </section>
  );
}
