// Verwerking (Regiekamer spec 6.4, Afwerking slice 1): the conditions stay above
// four tabs. Nu: what runs now, its sub-views and the flow summary. Problemen:
// everything that asks the operator. Volgende: the candidates. Beheer: manual
// operation and the recovery history. This file only arranges; every mutating
// control lives in its own component and is rendered here unchanged.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, CircleAlert, CircleHelp, TriangleAlert } from "lucide-react";
import { toArtworkProxyUrl } from "../lib/artwork";
import { formatCount, formatDateTime, titleWithEpisode } from "../lib/formatters";
import { getProcessingFacts, getProcessingIdle, getProcessingResultSummary } from "../lib/processingPresentation";
import { getRunningTask, getRunningTaskView } from "../lib/regiePresentation";
import { getWorkflowStateLabel } from "../lib/statusDictionary";
import { getOperationalIssueCounts, getProblemCount, getProcessingProjection } from "../lib/processingProjection";
import type { LiveOperations, QualityControlItem, QualityControlWorkspace } from "../lib/types";
import { DialogDrawer } from "./DialogDrawer";
import { TdarrControlPanel } from "./TdarrControlPanel";
import { TdarrNodeControls, tdarrNodeLabel } from "./TdarrNodeControls";
import { ProcessingCandidatePreview } from "./ProcessingCandidatePreview";
import { ProcessingQueuePanel } from "./ProcessingQueuePanel";
import { ProcessingActiveTasks } from "./ProcessingActiveTasks";
import { ProcessingRecovery, ProcessingRecoveryHistory, useRecoveryState } from "./ProcessingRecovery";
import { VerifiedCompletionCandidates } from "./VerifiedCompletionCandidates";
import { ProcessingConditions } from "./ProcessingConditions";
import { ProcessingStartControls } from "./ProcessingStartControls";
import "./ProcessingWorkspace.css";
import "./ProcessingWorkspaceRegie.css";
import { getSegmentedPanelId, getSegmentedTabId, SegmentedTabs } from "./SegmentedTabs";
import { durationLabel, fileName, sourceUpgradeLabel } from "./processingWorkspaceHelpers";
import { ProcessingResultCard } from "./ProcessingResultCard";
import { OperationalIssuesPanel } from "./OperationalIssuesPanel";
import { SourceProblemsPanel } from "./SourceProblemsPanel";
import { DataRows, EmptyState, NowPlaying, SectionHeader, Skeleton, Tag, type DataColumn } from "./ui";

const VERIFICATION_COLUMNS: DataColumn<QualityControlItem>[] = [
  { header: "Titel", key: "title", render: (item) => <span className="pw-cell"><span className="pw-cell__name">{titleWithEpisode(item.title, item.path)}</span>{item.latestRun?.externalRunId ? null : <span className="pw-cell__mono">Run-identiteit nog niet gemeld</span>}</span> },
  { header: "Bestand", key: "path", render: (item) => <span className="pw-cell__mono">{item.path}</span>, width: "45%" },
  { header: "Status", key: "state", render: (item) => <Tag tone="info">{getWorkflowStateLabel(item.workflowState)}</Tag>, width: "120px" },
];

const RESULT_ICONS = { danger: CircleAlert, ok: Check, warning: TriangleAlert } as const;
const RECENT_COLUMNS: DataColumn<QualityControlItem>[] = [
  { header: "Titel", key: "title", render: (item) => <span className="pw-cell"><span className="pw-cell__name">{titleWithEpisode(item.title, item.path)}</span></span> },
  { header: "Uitkomst", key: "outcome", render: (item) => { const summary = getProcessingResultSummary(item); return <Tag icon={summary.tone ? RESULT_ICONS[summary.tone] : undefined} tone={summary.tone}>{summary.outcome}</Tag>; }, width: "140px" },
  { header: "Toelichting", key: "summary", render: (item) => <span className="pw-cell__text">{getProcessingResultSummary(item).text}</span>, width: "45%" },
];

type MainTab = "nu" | "problemen" | "volgende" | "beheer";
type NowView = "active" | "queue" | "verification" | "recent";
const MAIN_TABS: readonly MainTab[] = ["nu", "problemen", "volgende", "beheer"];
const MAIN_TAB_PREFIX = "processing-main";
const isMainTab = (value: string | null): value is MainTab => MAIN_TABS.includes(value as MainTab);

const RECOVERY_HASH = "#processing-recovery";

/**
 * The tab the address names, so a reload or a shared link opens the same tab: the recovery anchor wins and opens
 * Problemen, then `?tab=`. Null when the address names no (known) tab.
 */
function readAddressTab(): MainTab | null {
  if (typeof window === "undefined") return null;
  if (window.location.hash === RECOVERY_HASH) return "problemen";
  const requested = new URLSearchParams(window.location.search).get("tab");
  return isMainTab(requested) ? requested : null;
}

/** One history entry per chosen tab, so Back returns to the previous tab. An anchor in the address is dropped. */
function writeMainTab(tab: MainTab) {
  const url = new URL(window.location.href);
  url.searchParams.set("tab", tab);
  const next = `${url.pathname}${url.search}`;
  if (next === `${window.location.pathname}${window.location.search}` && !window.location.hash) return;
  window.history.pushState({}, "", next);
}

/** Takes an unknown `?tab=` out of the address, without a history entry. */
function dropUnknownAddressTab() {
  const url = new URL(window.location.href);
  const requested = url.searchParams.get("tab");
  if (requested == null || isMainTab(requested)) return;
  url.searchParams.delete("tab");
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

function SkeletonBars({ lines }: { lines: number }) {
  return <div className="ds-skeleton">{Array.from({ length: lines }, (_, index) => <span className="ds-skeleton__line" key={index} />)}</div>;
}

export function ProcessingWorkspace({
  data,
  error,
  loading,
  live,
  liveError = null,
  onRetry,
  pilotReportIds = [],
}: {
  data: QualityControlWorkspace | null;
  error: string | null;
  loading: boolean;
  live?: LiveOperations | null;
  liveError?: string | null;
  /** Reloads the quality workspace; the error blocks only offer "Opnieuw" when it is given. */
  onRetry?: () => void;
  pilotReportIds?: string[];
}) {
  // One projection per render; every block below reads from it.
  const processing = useMemo(() => getProcessingProjection(live?.tdarr, data), [live?.tdarr, data]);
  const initialProcessing = processing;
  const liveTdarrResolved = live?.tdarr != null || liveError != null;
  const initialVerificationCount = (data?.processing ?? []).filter((item) => item.workflowState === "qc-pending").length;
  const initialRecentCount = (data?.processing ?? []).filter((item) =>
    ["verified", "preserved", "qc-failed"].includes(item.workflowState),
  ).length;
  const initialHasActiveConversion = (initialProcessing.hero.kind === "correlated" || initialProcessing.hero.kind === "worker-only")
    && !initialProcessing.hero.worker.type.toLocaleLowerCase().startsWith("healthcheck");
  const initialHasLiveWorker = initialProcessing.hero.kind === "correlated"
    || initialProcessing.hero.kind === "worker-only"
    || initialProcessing.hero.kind === "worker-count-only";
  const initialHasTrackedProcessing = initialProcessing.groups.processing.length > 0;
  const initialHasQueuedWork = initialProcessing.groups.waiting.length > 0
    || initialProcessing.groups.handoff.length > 0
    || initialProcessing.groups.processing.length > 0;
  // Arriving with items for manual acceleration opens Beheer; otherwise the address decides, and without a tab in the
  // address the first resolution below may open Problemen.
  const [mainTab, setMainTab] = useState<MainTab>(() => pilotReportIds.length > 0 ? "beheer" : readAddressTab() ?? "nu");
  const tabChosenRef = useRef(pilotReportIds.length > 0 || readAddressTab() != null);
  /** The tab of the address without `?tab=`: what Back to that entry shows again. */
  const untabbedTabRef = useRef<MainTab>("nu");
  const [activeTab, setActiveTab] = useState<NowView>("active");
  /** undefined while the list loads, null when it could not be read. */
  const [sourceProblemCount, setSourceProblemCount] = useState<number | null | undefined>(undefined);
  // One poll for the recovery queue: its counts under Problemen and its history under Beheer.
  const recovery = useRecoveryState(!((loading || error != null) && !data));
  const initialTabResolvedRef = useRef(false);
  const [managementOpen, setManagementOpen] = useState(false);
  const [verificationLimit, setVerificationLimit] = useState(12);
  const [recentLimit, setRecentLimit] = useState(8);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const managementTriggerRef = useRef<HTMLButtonElement>(null);
  const selectMainTab = useCallback((tab: MainTab) => { tabChosenRef.current = true; setMainTab(tab); writeMainTab(tab); }, []);
  useEffect(() => { dropUnknownAddressTab(); }, []);
  // Back and Forward between tabs: the address is the source.
  useEffect(() => {
    const restore = () => { setMainTab(readAddressTab() ?? untabbedTabRef.current); };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  // A link to the recovery anchor opens Problemen (above), brings the block into view once and then drops the anchor,
  // so a later reload or a tab choice does not jump there again.
  const recoveryScrolledRef = useRef(false);
  useEffect(() => {
    if (recoveryScrolledRef.current || window.location.hash !== RECOVERY_HASH || (loading && !data)) return;
    recoveryScrolledRef.current = true;
    document.getElementById("processing-recovery")?.scrollIntoView?.({ block: "start" });
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}`);
  }, [data, loading]);

  useEffect(() => {
    if (initialTabResolvedRef.current || loading || !data || !liveTdarrResolved) return;

    // The sub-view of Nu that has something to show. Problems have their own tab with a count; while Tdarr is
    // unknown the conditions above the tabs say so in full, and Actief names the unknown state.
    const preferredTab: NowView =
      liveError != null || !initialProcessing.reachable || initialHasTrackedProcessing || initialHasLiveWorker
        ? "active"
        : initialHasQueuedWork
          ? "queue"
          : initialVerificationCount > 0
            ? "verification"
            : initialRecentCount > 0
              ? "recent"
              : "active";

    setActiveTab(preferredTab);
    // Without a tab in the address, problems open first as before (Regiekamer rule): Tdarr unknown or the live request
    // failed, or an actionable issue while no conversion runs.
    if (!tabChosenRef.current) {
      const opening: MainTab = liveError != null || !initialProcessing.reachable
        ? "problemen"
        : initialHasActiveConversion || initialHasTrackedProcessing
          ? "nu"
          : getOperationalIssueCounts(initialProcessing.issues).actionable > 0 ? "problemen" : "nu";
      untabbedTabRef.current = opening;
      setMainTab(opening);
    }
    initialTabResolvedRef.current = true;
  }, [
    data,
    initialHasActiveConversion,
    initialHasLiveWorker,
    initialHasTrackedProcessing,
    initialHasQueuedWork,
    initialProcessing.issues,
    initialProcessing.reachable,
    initialRecentCount,
    initialVerificationCount,
    liveError,
    liveTdarrResolved,
    loading,
  ]);

  const retry = onRetry ? <button className="ds-button" onClick={onRetry} type="button">Opnieuw</button> : null;
  if (loading && !data) {
    // Skeletons in the final layout; one status message, the bars are decoration.
    return <section aria-busy="true" className="pw pw--loading">
      <Skeleton label="Verwerkingsgeschiedenis laden…" lines={1} />
      <div aria-hidden="true" className="pw-now"><SkeletonBars lines={4} /></div>
      <div aria-hidden="true"><SkeletonBars lines={6} /></div>
    </section>;
  }
  if (error && !data) {
    return <section className="pw">
      <div className="pw-error" role="alert"><strong>Verwerkingsgegevens konden niet worden geladen</strong><p>{error}</p>{retry}</div>
    </section>;
  }
  const tdarr = live?.tdarr;
  const tdarrReachable = processing.reachable;
  const queueStatusUnknown = !processing.reachable;
  const automation = tdarrReachable ? tdarr?.automation : null;
  const workers = tdarrReachable
    ? tdarr?.nodes?.reduce((sum, node) => sum + node.workers, 0) ?? 0
    : null;
  const { groups, hero, issues } = processing;
  const trackedWork = [...groups.handoff, ...groups.waiting, ...groups.processing];
  const currentWorker = hero.kind === "correlated" || hero.kind === "worker-only" ? hero.worker : null;
  const currentWorkerIsHealthcheck = currentWorker?.type.startsWith("healthcheck") === true;
  const current = hero.kind === "correlated" || hero.kind === "queue-only" ? hero.queueItem : null;
  const currentQualityItem = hero.kind === "correlated" || hero.kind === "queue-only" ? hero.qualityItem : null;
  const currentOutputRatio =
    currentWorker?.sourceSizeBytes && currentWorker.outputSizeBytes != null
      ? Math.round(
          (currentWorker.outputSizeBytes / currentWorker.sourceSizeBytes) * 100,
        )
      : null;
  const hasLiveEncodeSignal =
    currentWorker != null &&
    currentWorker.progress == null &&
    currentWorker.fps != null &&
    currentWorker.fps > 0;
  const hasUntimedAnalysisSignal =
    currentWorker != null &&
    currentWorker.progress != null &&
    currentWorker.progress <= 0.1 &&
    (currentWorker.fps == null || currentWorker.fps <= 0) &&
    /vmaf|xpsnr|quality|analyse/i.test(currentWorker.stage ?? "");
  const hasIndeterminateWorker =
    hasLiveEncodeSignal || hasUntimedAnalysisSignal;
  const gpu = tdarrReachable ? tdarr?.gpu?.devices[0] ?? null : null;
  const funnel = tdarrReachable ? tdarr?.funnel : null;
  const sourceUpgrades = tdarrReachable ? tdarr?.sourceUpgrades ?? [] : [];
  const hasActiveWork = currentWorker !== null || hero.kind === "worker-count-only";
  const currentRun = currentQualityItem?.latestRun ?? null;
  const workerStage = currentWorker?.stage?.toLocaleLowerCase() ?? "";
  const qualityStageActive = /vmaf|xpsnr|quality|analyse/.test(workerStage);
  const validationStageActive = /hdr|stream|validat|mux/.test(workerStage);
  // A quality probe may precede the full encode. Only a final run result
  // confirms that the encode finished; a plugin name alone cannot do so.
  const encodeFinishedSignal = currentRun?.state === "completed";
  const processSteps = [
    { label: "Bron goedgekeurd", state: current ? "done" : "unknown" },
    {
      label: "Tdarr handoff",
      state: current == null ? "unknown" : current.status === "submitted" || current.status === "scanning" ? "active" : "done",
    },
    {
      label: "AV1 encode",
      state: encodeFinishedSignal ? "done" : currentWorker && !currentWorkerIsHealthcheck && !qualityStageActive && !validationStageActive ? "active" : "unknown",
    },
    {
      label: "Kwaliteitssteekproef",
      state: (currentRun?.comparisonCount ?? 0) > 0 ? "done" : qualityStageActive ? "active" : "unknown",
    },
    {
      label: "Streamvalidatie",
      state: currentRun?.streamValidationPassed != null ? "done" : validationStageActive ? "active" : "unknown",
    },
    {
      label: "Veilige vervanging",
      state: currentRun?.state === "completed" && (currentRun.comparisonCount ?? 0) > 0 && currentRun.streamValidationPassed === true
        ? "done"
        : "unknown",
    },
  ];
  const verificationItems = (data?.processing ?? []).filter((item) => item.workflowState === "qc-pending");
  const recentItems = (data?.processing ?? []).filter((item) =>
    ["verified", "preserved", "qc-failed"].includes(item.workflowState),
  );
  const availableSlots = automation == null ? null : Math.max(0, automation.maxActive - automation.active);
  // What asks for action: the actionable issue groups and every file that needs a new source, each counted once.
  const problemCount = getProblemCount(issues, sourceProblemCount, queueStatusUnknown);
  const mainTabs = [
    { value: "nu" as const, label: "Nu" },
    problemCount == null
      ? { value: "problemen" as const, label: "Problemen", badge: "—", badgeLabel: "onbekend", badgeTone: "warning" as const }
      : { value: "problemen" as const, label: "Problemen", badge: formatCount(problemCount), badgeTone: problemCount > 0 ? "warning" as const : undefined },
    { value: "volgende" as const, label: "Volgende" },
    { value: "beheer" as const, label: "Beheer" },
  ];
  const tabs = [
    { value: "active" as const, label: `Actief ${queueStatusUnknown ? "—" : formatCount(processing.activeWorkerCount ?? 0)}` },
    { value: "queue" as const, label: `Wachtrij ${queueStatusUnknown ? "—" : formatCount(trackedWork.length)}` },
    { value: "verification" as const, label: `Verifiëren ${formatCount(verificationItems.length)}` },
    { value: "recent" as const, label: `Recent ${formatCount(recentItems.length)}` },
  ];

  const selectProcessingTab = (value: NowView) => {
    initialTabResolvedRef.current = true;
    setActiveTab(value);
  };
  const running = getRunningTask(processing, data);
  const runningView = running ? getRunningTaskView(running) : null;
  const idle = running ? null : getProcessingIdle(processing, tdarr);
  const facts = <dl className="pw-facts">{getProcessingFacts(tdarr).map((fact) => <div key={fact.label}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}</dl>;
  const liveLabel = tdarr == null ? liveError ? "Status niet beschikbaar" : "Status wordt opgehaald" : tdarr.reachable ? `Live · Tdarr ${tdarr.version ?? ""}`.trim() : "Tdarr offline";
  const selectedRecent = recentItems.find((item) => item.latestRun?.externalRunId === selectedRunId) ?? recentItems[0] ?? null;
  return (
    <section className="pw processing-live processing-live--composed">
      {tdarr?.activityWarnings?.length ? <section className="processing-activity-warnings" aria-label="Voortgang controleren">{tdarr.activityWarnings.map(warning=><article key={warning.id}><h3>{warning.title}</h3><p>{warning.message}</p><small>Waargenomen sinds {formatDateTime(warning.observedSince)}</small></article>)}</section> : null}
      {error ? <div className="pw-error" role="alert">
        <strong>Verwerkingsgegevens konden niet worden vernieuwd</strong>
        <p>{error} De laatst bekende gegevens blijven hieronder staan en kunnen verouderd zijn.</p>
        {retry}
      </div> : null}
      {/* Above the tabs and always visible: the conditions (a blocker is shown in full) and the live state. */}
      <ProcessingConditions tdarr={tdarr} />
      <div className="pw-bar">
        <h2 className="ds-visually-hidden">Live verwerking</h2>
        <p className="pw-bar__context">{tdarr?.checkedAt ? `Tdarr bijgewerkt ${formatDateTime(tdarr.checkedAt)}` : "Live status wordt opgehaald"}</p>
        <Tag icon={tdarr?.reachable ? Check : tdarr == null && !liveError ? CircleHelp : TriangleAlert} tone={tdarr?.reachable ? "ok" : tdarr == null ? liveError ? "warning" : "unknown" : "danger"}>{liveLabel}</Tag>
        <div className="pw-bar__actions">
          <button className="ds-button" onClick={() => selectMainTab("problemen")} type="button">Fouten en herstel</button>
        </div>
      </div>
      {data?.cache?.stale ? (
        <div className="workspace-freshness" role="status">
          <span /> <strong>Beslisoverzicht wordt vernieuwd</strong>
          <small>
            Live Tdarr-data blijft actief; aantallen tonen tijdelijk de laatste
            complete momentopname.
          </small>
        </div>
      ) : null}
      <div className="processing-workspace-tabs pw-tabs">
        <SegmentedTabs activeValue={mainTab} ariaLabel="Verwerking" idPrefix={MAIN_TAB_PREFIX} onChange={selectMainTab} options={mainTabs} />
      </div>

      <div
        aria-labelledby={getSegmentedTabId(MAIN_TAB_PREFIX, "nu")}
        className="pw-tabs__panel"
        hidden={mainTab !== "nu"}
        id={getSegmentedPanelId(MAIN_TAB_PREFIX, "nu")}
        role="tabpanel"
      >
        <div className="pw-now">
          {running && runningView ? <NowPlaying
            aside={<>
              {running.title === running.fileName ? null : <p className="pw-now__file" title={running.worker.file ?? undefined}>{running.fileName}</p>}
              {facts}
            </>}
            eyebrow={runningView.eyebrow}
            task={{ meta: runningView.meta, posterSrc: toArtworkProxyUrl(running.posterUrl, "card"), steps: [runningView.step], subtitle: running.subtitle ?? undefined, title: running.title }}
          /> : <NowPlaying aside={facts} eyebrow="Nu bezig" idleReason={idle?.reason} idleTitle={idle?.title} task={null} />}
        </div>
        <section className="processing-records" aria-label="Verwerkingsoverzicht">
          <header className="processing-records__header">
            <div className="sr-only">
              <p className="panel__meta">Operationele lijst</p>
              <h3>Wat gebeurt er nu?</h3>
            </div>
            <div className="processing-workspace-tabs">
              <SegmentedTabs
                activeValue={activeTab}
                ariaLabel="Verwerkingsoverzicht"
                idPrefix="processing-overview"
                onChange={selectProcessingTab}
                options={tabs}
              />
            </div>
          </header>
          <section
            aria-labelledby="processing-overview-tab-active"
            className="processing-records__panel"
            hidden={activeTab !== "active"}
            id={getSegmentedPanelId("processing-overview", "active")}
            role="tabpanel"
          >
            <ProcessingActiveTasks workers={processing.workers} queue={trackedWork} qualityItems={data?.processing ?? []} unknown={queueStatusUnknown} activeCount={processing.activeWorkerCount} />
          <details className="processing-detail-group">
            <summary>
              <span>
                <small>Procesdetails</small>
                <strong>Wachtrij, kwaliteitsgate en volledige doorstroom</strong>
              </span>
              <b>
                {queueStatusUnknown
                  ? "Status onbekend"
                  : processing.activeWorkerCount && processing.activeWorkerCount > 0
                  ? `${processing.activeWorkerCount} worker actief`
                  : groups.processing.length > 0
                    ? `${groups.processing.length} verwerkingssignaal zonder workertelemetrie`
                  : "Open indien nodig"}
              </b>
            </summary>
          <section
            className={`processing-stage processing-stage--hero ${hasActiveWork ? "processing-stage--active" : "processing-stage--calm"}`}
          >
            <div className="processing-stage__visual" aria-hidden="true">
              <span className="processing-stage__source" />
              <i />
              <i />
              <i />
              <span className="processing-stage__target" />
            </div>
            <div className="processing-stage__copy">
              <small>{currentWorkerIsHealthcheck ? "Tdarr-healthcheck · geen omzetting" : hero.kind === "queue-only" ? "Partiële status" : hero.kind === "worker-count-only" ? "Telemetrie ontbreekt" : hasActiveWork ? "Nu bezig" : "Rusttoestand"}</small>
              <h3 title={currentWorker?.file ?? undefined}>
                {currentWorker
                  ? fileName(currentWorker.file)
                  : (current?.title ?? (hero.kind === "worker-count-only" ? "Actieve worker zonder taaktelemetrie" : tdarr == null ? liveError ? "Live verwerkingsstatus niet beschikbaar" : "Verwerkingsstatus ophalen" : !tdarrReachable ? "Tdarr-status onbekend" : tdarr.nodes?.length && tdarr.nodes.every(node => node.paused) ? "Tdarr staat gepauzeerd" : "Geen actieve taak gemeld"))}
              </h3>
              <p>
                {currentWorkerIsHealthcheck ? `Bronanalyse: ${currentWorker?.stage ?? "Tdarr controleert het bestand"}. Er loopt voor dit bestand geen AV1-omzetting.` : currentWorker?.stage ??
                  (current
                    ? `${current.sourcePath} · Tdarr meldt verwerking, maar koppelt geen actieve workertelemetrie aan dit bestand.`
                    : tdarr?.reachable
                      ? "Er is geen actieve worker gemeld. Controleer hieronder de werkvoorraad en eventuele blokkades."
                      : "De Tdarr-verbinding kon niet worden bevestigd.")}
              </p>
              {currentWorker ? (
                <div
                  className={`worker-card__progress${hasIndeterminateWorker ? " worker-card__progress--indeterminate" : ""}`}
                  aria-label={
                    hasLiveEncodeSignal
                      ? "Encode actief; Tdarr levert geen betrouwbaar tijdspercentage"
                      : hasUntimedAnalysisSignal
                        ? "Kwaliteitsanalyse actief; deze stap levert geen tijdspercentage"
                      : currentWorkerIsHealthcheck
                        ? `Healthcheckvoortgang ${currentWorker.progress ?? 0}%`
                        : `Encodevoortgang ${currentWorker.progress ?? 0}%`
                  }
                >
                  <span
                    style={
                      hasIndeterminateWorker
                        ? undefined
                        : {
                            width: `${Math.min(100, Math.max(0, currentWorker.progress ?? 0))}%`,
                          }
                    }
                  />
                </div>
              ) : null}
              <dl>
                <div>
                  <dt>Voortgang</dt>
                  <dd>
                    {hasLiveEncodeSignal
                      ? `Encode actief · ${currentWorker.fps} fps${currentOutputRatio == null ? "" : ` · output nu ${currentOutputRatio}% van bron`}`
                      : hasUntimedAnalysisSignal
                        ? "Kwaliteitsanalyse actief · nog geen tijdspercentage"
                      : currentWorker?.progress == null
                        ? (current?.tdarrStatus ??
                          current?.status ??
                          "Geen actieve encode")
                        : `${currentWorker.progress.toLocaleString("nl-BE", { maximumFractionDigits: 1 })}% · ${currentWorker.fps && currentWorker.fps > 0 ? `${currentWorker.fps} fps` : "analyse"}`}
                  </dd>
                </div>
                <div>
                  <dt>Node / resterend</dt>
                  <dd>
                    {currentWorker
                      ? `${currentWorker.nodeName} · ${hasLiveEncodeSignal ? "ETA nog niet betrouwbaar" : hasUntimedAnalysisSignal ? "ETA wordt tijdens analyse niet berekend" : currentWorker.eta || "berekenen…"}`
                      : `${tdarrReachable ? tdarr?.nodes?.map(tdarrNodeLabel).join(", ") || "Geen node gemeld" : "Onbekend"} · ${workers == null ? "Onbekend" : `${formatCount(workers)} geconfigureerde capaciteit`}`}
                  </dd>
                </div>
                <div>
                  <dt>{gpu?.name ?? "GPU"}</dt>
                  <dd>
                    {gpu
                      ? `${gpu.utilization}% GPU · ${(gpu.memoryUsedMb / 1024).toLocaleString("nl-BE", { maximumFractionDigits: 1 })} GB · ${gpu.temperatureC}°C`
                      : (tdarr?.gpu?.error ?? "Telemetrie niet beschikbaar")}
                  </dd>
                </div>
                <div>
                  <dt>Bijgewerkt</dt>
                  <dd>
                    {formatDateTime(
                      tdarr?.gpu?.updatedAt ??
                        current?.lastCheckedAt ??
                        tdarr?.checkedAt ??
                        null,
                    )}
                  </dd>
                </div>
              </dl>
            </div>
            <div className="processing-stage__state">
              <strong>
                {hasIndeterminateWorker
                  ? "Actief"
                  : queueStatusUnknown
                  ? "Onbekend"
                  : hero.kind === "queue-only"
                    ? "Partieel"
                  : hero.kind === "worker-count-only"
                    ? "Actief"
                  : currentWorker?.progress == null
                    ? hasActiveWork
                    ? "Actief"
                    : "0 actief"
                  : `${currentWorker.progress.toLocaleString("nl-BE", { maximumFractionDigits: 1 })}%`}
              </strong>
              <span>
                {queueStatusUnknown
                  ? "Tdarr-status onbekend · workers en platformtaken niet bevestigd"
                  : `${formatCount(processing.activeWorkerCount ?? 0)} worker actief · ${formatCount(trackedWork.length)} gevolgde platformtaken`}
              </span>
            </div>
          </section>
            <section className="processing-timeline" aria-label="Verwerkingsfasen">
              <header>
                <div>
                  <p className="panel__meta">Veilige proceslijn</p>
                  <h3>Werkelijke signalen uit de actieve run</h3>
                </div>
                <span>{current ? "Actieve run" : "Wacht op handoff"}</span>
              </header>
              <ol>
                {processSteps.map((step, index) => (
                  <li
                    className={`processing-timeline__step processing-timeline__step--${step.state}`}
                    key={step.label}
                  >
                    <span>{String(index + 1).padStart(2, "0")}</span>
                    <strong>{step.label}</strong>
                    <small>
                      {step.state === "done"
                        ? "Voltooid"
                        : step.state === "active"
                          ? "Nu bezig"
                          : "Geen signaal"}
                    </small>
                  </li>
                ))}
              </ol>
            </section>
            {funnel ? (
              <section
                className="processing-funnel"
                aria-label="Status van alle media"
              >
                <header>
                  <div>
                    <p className="panel__meta">Van bron naar eindbesluit</p>
                    <h3>Elk bestand krijgt één duidelijke volgende stap</h3>
                  </div>
                  <span>{formatCount(funnel.total)} gevolgd</span>
                </header>
                <ol>
                  <li>
                    <span>1</span>
                    <div>
                      <strong>{formatCount(funnel.assessed)}</strong>
                      <small>beoordeeld</small>
                    </div>
                  </li>
                  <li className="is-warning">
                    <span>2</span>
                    <div>
                      <strong>{formatCount(funnel.replace)}</strong>
                      <small>bron vervangen verplicht</small>
                    </div>
                  </li>
                  <li className="is-review">
                    <span>3</span>
                    <div>
                      <strong>{formatCount(funnel.upgradeRecommended)}</strong>
                      <small>bronupgrade aanbevolen</small>
                    </div>
                  </li>
                  <li className="is-review">
                    <span>4</span>
                    <div>
                      <strong>{formatCount(funnel.review)}</strong>
                      <small>handmatig controleren</small>
                    </div>
                  </li>
                  <li>
                    <span>5</span>
                    <div>
                      <strong>{formatCount(funnel.ready)}</strong>
                      <small>klaar voor AV1</small>
                    </div>
                  </li>
                  <li className="is-live">
                    <span>6</span>
                    <div>
                      <strong>{formatCount(funnel.active)}</strong>
                      <small>in verwerking</small>
                    </div>
                  </li>
                  <li>
                    <span>7</span>
                    <div>
                      <strong>{formatCount(funnel.verification)}</strong>
                      <small>QC afwachten</small>
                    </div>
                  </li>
                  <li className="is-success">
                    <span>8</span>
                    <div>
                      <strong>{formatCount(funnel.verified)}</strong>
                      <small>geverifieerd</small>
                    </div>
                  </li>
                </ol>
                <footer>
                  <span>{formatCount(funnel.optimalRetain)} optimaal behouden</span>
                  <span>{formatCount(funnel.existingAv1)} bestaande AV1</span>
                  <span className={funnel.failed > 0 ? "is-danger" : ""}>
                    {formatCount(funnel.failed)} actie vereist
                  </span>
                </footer>
              </section>
            ) : null}
            <div className="processing-live__grid">
              <aside className="flow-safety">
                <p className="panel__meta">Kwaliteitsgate</p>
                <h3>
                  {!tdarrReachable
                    ? "Status onbekend"
                    : tdarr?.qualityReporting?.ready
                    ? "Reporters gereed"
                    : "Gate controleren"}
                </h3>
                <strong>
                  {!tdarrReachable
                    ? "—"
                    : `${tdarr?.qualityReporting?.configuredFlows ?? 0}/${tdarr?.qualityReporting?.requiredFlows ?? 0}`}
                </strong>
                <ul>
                  <li>Beeldkwaliteit</li>
                  <li>HDR en kleurdiepte</li>
                  <li>Audio en streams</li>
                </ul>
                <p>{tdarrReachable ? "Vervanging gebeurt pas na een geldig rapport." : "Vervanging blijft geblokkeerd totdat Tdarr-status en rapportage opnieuw zijn bevestigd."}</p>
              </aside>
            </div>
          </details>
          </section>
          <section
            aria-labelledby="processing-overview-tab-queue"
            className="processing-records__panel"
            hidden={activeTab !== "queue"}
            id={getSegmentedPanelId("processing-overview", "queue")}
            role="tabpanel"
          >
            <ProcessingQueuePanel
              data={data}
              groups={groups}
              statusUnknown={queueStatusUnknown}
              tdarr={tdarr}
              workers={processing.workers}
            />
          </section>
          <section
            aria-labelledby="processing-overview-tab-verification"
            className="processing-records__panel"
            hidden={activeTab !== "verification"}
            id={getSegmentedPanelId("processing-overview", "verification")}
            role="tabpanel"
          >
            <section aria-labelledby="processing-verification-title" className="pw-list">
              <header className="pw-list__head"><h3 id="processing-verification-title">Verifiëren</h3><span>{formatCount(verificationItems.length)} wachtend op de finale kwaliteitscontrole</span></header>
              {verificationItems.length ? (
                <DataRows caption="Output die op verificatie wacht" columns={VERIFICATION_COLUMNS} groups={[{ key: "verification", rows: verificationItems.slice(0, verificationLimit) }]} rowKey={(item) => item.latestRun?.externalRunId ?? `${item.mediaId}:${item.path}`} />
              ) : (
                <EmptyState title="Geen output wacht op QC">Geverifieerde en bewust behouden resultaten staan alleen in Recent.</EmptyState>
              )}
              {verificationItems.length > verificationLimit ? <button className="ds-button" onClick={() => setVerificationLimit((limit) => limit + 12)} type="button">Toon meer controles ({verificationItems.length - verificationLimit} resterend)</button> : null}
            </section>
          </section>
          <section
            aria-labelledby="processing-overview-tab-recent"
            className="processing-records__panel"
            hidden={activeTab !== "recent"}
            id={getSegmentedPanelId("processing-overview", "recent")}
            role="tabpanel"
          >
            <section aria-labelledby="processing-recent-title" className="pw-list">
              <header className="pw-list__head"><h3 id="processing-recent-title">Encodebesluiten en definitieve QC</h3><span>{formatCount(recentItems.length)} resultaten</span></header>
              {recentItems.length === 0 ? (
                <EmptyState title="Nog geen kwaliteitsresultaten">Resultaten verschijnen nadat Tdarr een bron heeft geanalyseerd of verwerkt.</EmptyState>
              ) : <>
                <p className="pw-list__hint">Kies een rij voor het volledige resultaat.</p>
                <DataRows
                  caption="Recente resultaten"
                  columns={RECENT_COLUMNS}
                  groups={[{ key: "recent", rows: recentItems.slice(0, recentLimit) }]}
                  onSelect={(item) => setSelectedRunId(item.latestRun!.externalRunId)}
                  rowKey={(item) => item.latestRun!.externalRunId}
                  selectedKey={selectedRecent?.latestRun?.externalRunId ?? null}
                />
                {selectedRecent ? <section aria-label="Volledig resultaat" className="pw-result">
                  <ProcessingResultCard item={selectedRecent} key={selectedRecent.latestRun!.externalRunId} />
                </section> : null}
              </>}
              <footer className="pw-list__foot">{recentItems.length > recentLimit ? <button className="ds-button" onClick={() => setRecentLimit((limit) => limit + 8)} type="button">Toon meer resultaten ({recentItems.length - recentLimit} resterend)</button> : null}<a className="pw-link" href="/ledger">Volledige geschiedenis met zoeken en sorteren</a></footer>
            </section>
          </section>
        </section>
        <section
          className={`processing-automation processing-command-deck processing-automation--${automation?.status ?? "disabled"}`}
          aria-label="Automatische Tdarr-doorstroming"
        >
          <div>
            <span>
              {automation == null ? "Status onbekend" : automation.status === "running"
                ? "Automatisch bezig"
                : automation?.enabled
                  ? "Automatische werkvoorraad"
                  : "Automatisering uit"}
            </span>
            <h3>
              {automation == null ? "Automatiseringsstatus ophalen" : automation.status === "attention"
                ? "Doorstroming vraagt aandacht"
                : automation?.enabled
                  ? "Goedgekeurde bronnen lopen vanzelf door"
                  : "Nieuwe taken worden niet automatisch gestart"}
            </h3>
            <p>
              {automation?.lastError ??
                (automation?.enabled
                  ? automation.maintenanceActive === false
                    ? "De automatische verwerking wacht op het ingestelde tijdvenster."
                    : "De selectie geeft voorrang aan de grootste verwachte ruimtebesparing binnen de kwaliteitsgrenzen; Tdarr verifieert per bestand of AV1 verantwoord is."
                  : "Schakel automatische Tdarr-doorstroming in om selectie, controle en verzending over te nemen.")}
            </p>
          </div>
          <dl>
            <div>
              <dt>Goedgekeurd voor omzetting</dt>
              <dd>
                {automation == null ? "—" : formatCount(automation.pendingReady)}
              </dd>
            </div>
            <div>
              <dt>Beschikbare plaatsen</dt>
              <dd>
                {automation == null ? "—" : `${formatCount(availableSlots ?? 0)} vrij van ${formatCount(automation.maxActive)}`}
              </dd>
            </div>
            <div>
              <dt>Laatste 24 uur afgerond</dt>
              <dd>
                {automation?.forecast == null ? "—" : formatCount(automation.forecast.completed24h)}
              </dd>
            </div>
            <div>
              <dt>Resterende looptijd wachtrij</dt>
              <dd>
                {automation?.forecast?.estimatedDrainSeconds == null ? "Nog niet betrouwbaar te ramen" : durationLabel(automation.forecast.estimatedDrainSeconds)}
              </dd>
            </div>
          </dl>
          <details className="processing-timing-details"><summary>Hoe wordt de looptijd bepaald?</summary>
          {automation?.forecast?.timingSampleCount != null ? <div className="processing-context">
            <p>{automation.forecast.timingSampleCount} afgeronde Tdarr-runs gemeten in de laatste {automation.forecast.timingWindowDays ?? 30} dagen; laatste meting {formatDateTime(automation.forecast.timingLatestAt ?? null)}. Dit zijn volledige runlooptijden van start tot afronding, geen afzonderlijke encode-fasetijden.</p>
            {automation.forecast.timingCohorts?.length ? <ul aria-label="Beschrijvende looptijdgroepen">
              {automation.forecast.timingCohorts.map(cohort => <li key={`${cohort.sourceCodec}:${cohort.qualityMetric}`}>
                {cohort.sourceCodec} · {cohort.qualityMetric} · {cohort.sampleCount} runs; beschrijvende groep op broncodec en meetmethode, encoder/hardware/preset zijn niet gelijkgesteld: {cohort.qualification === "comparable" && cohort.endToEndSecondsP10 != null && cohort.endToEndSecondsP90 != null
                  ? `voldoende metingen voor beschrijvende P10–P90: ${durationLabel(cohort.endToEndSecondsP10)}–${durationLabel(cohort.endToEndSecondsP90)}`
                  : `onvoldoende/ontbrekende dimensies (${cohort.qualificationReasons.join(", ")})`}
              </li>)}
            </ul> : <p>Er zijn nog geen beschrijvende looptijdgroepen op broncodec en meetmethode.</p>}
            <p>De huidige wachtrij heeft geen codec- en meetmethodeverdeling. Daarom wordt geen totale wachtrijduur berekend uit een gemiddelde van andere runs.</p>
          </div> : null}
          <p className="processing-context">Een HDR-profiel op zichzelf levert geen looptijdmeting op. Pauzes en analysefasen hebben geen afzonderlijke looptijdvelden.</p>
          </details>
        </section>
      </div>

      <div
        aria-labelledby={getSegmentedTabId(MAIN_TAB_PREFIX, "problemen")}
        className="pw-tabs__panel"
        hidden={mainTab !== "problemen"}
        id={getSegmentedPanelId(MAIN_TAB_PREFIX, "problemen")}
        role="tabpanel"
      >
        <p className="processing-context">Een fout bij één bestand betekent niet dat alle verwerking stilstaat.</p>
        <SourceProblemsPanel onCountChange={setSourceProblemCount} />
        <div className="processing-attention-grid">
          <OperationalIssuesPanel issues={issues} statusUnknown={queueStatusUnknown} />
          <section className="source-upgrade-timeline">
            <header>
              <div>
                <p className="panel__meta">Bronvervanging</p>
                <h3>Sonarr- en Radarr-opvolging</h3>
              </div>
              <span>
                {
                  sourceUpgrades.filter((item) =>
                    ["requested", "searching"].includes(item.status),
                  ).length
                }{" "}
                actief
              </span>
            </header>
            {sourceUpgrades.length > 0 ? (
              sourceUpgrades.slice(0, 6).map((item) => (
                <article key={item.id}>
                  <i
                    className={`source-upgrade-dot source-upgrade-dot--${item.status}`}
                  />
                  <div>
                    <strong>{item.title}</strong>
                    <small>
                      {item.source === "sonarr" ? "Sonarr" : "Radarr"} ·{" "}
                      {sourceUpgradeLabel(item.status)}
                    </small>
                    <p>{item.detail ?? "Wachten op een bronwijziging"}</p>
                  </div>
                  <time dateTime={item.detectedAt ?? item.requestedAt}>
                    {formatDateTime(item.detectedAt ?? item.requestedAt)}
                  </time>
                </article>
              ))
            ) : (
              <p>Nog geen bronvervangingen aangevraagd.</p>
            )}
          </section>
        </div>
        <div id="processing-recovery"><ProcessingRecovery recovery={recovery} showHistory={false} /></div>
        <VerifiedCompletionCandidates />
      </div>

      <div
        aria-labelledby={getSegmentedTabId(MAIN_TAB_PREFIX, "volgende")}
        className="pw-tabs__panel"
        hidden={mainTab !== "volgende"}
        id={getSegmentedPanelId(MAIN_TAB_PREFIX, "volgende")}
        role="tabpanel"
      >
        <ProcessingCandidatePreview />
      </div>

      <div
        aria-labelledby={getSegmentedTabId(MAIN_TAB_PREFIX, "beheer")}
        className="pw-tabs__panel"
        hidden={mainTab !== "beheer"}
        id={getSegmentedPanelId(MAIN_TAB_PREFIX, "beheer")}
        role="tabpanel"
      >
        <section aria-labelledby="processing-admin-manual" className="pw-admin">
          <SectionHeader
            actions={<button
              aria-controls="processing-management"
              aria-expanded={managementOpen}
              className="ds-button"
              onClick={() => setManagementOpen((open) => !open)}
              ref={managementTriggerRef}
              type="button"
            >
              {managementOpen ? "Sluit beheren" : "Beheren"}
            </button>}
            description="Capaciteit, veilige retries en handmatige preflight."
            id="processing-admin-manual"
            title="Handmatig beheer"
          />
          <ProcessingStartControls tdarr={tdarr} />
          <TdarrNodeControls tdarr={tdarr} />
        </section>
        <section aria-labelledby="processing-admin-history" className="pw-admin">
          <SectionHeader description="Alle opgeslagen herstelaanvragen, elk in hun actuele fase." id="processing-admin-history" title="Herstelgeschiedenis" />
          {recovery.state?.recoveryProgress && !recovery.stateError
            ? <ProcessingRecoveryHistory recovery={recovery} />
            : <p className="pw-admin__empty">{recovery.stateError ? "Herstelwachtrij tijdelijk onbekend." : recovery.state ? "Nog geen opgeslagen herstelaanvragen." : "Herstelgeschiedenis laden…"}</p>}
        </section>
      </div>
      <DialogDrawer
        id="processing-management"
        labelledBy="processing-management-title"
        onClose={() => setManagementOpen(false)}
        open={managementOpen}
        returnFocusRef={managementTriggerRef}
      >
        <header>
          <div>
            <p className="panel__meta">Beheren</p>
            <h3 id="processing-management-title">Automatisering en uitzonderingen</h3>
            <p>Capaciteit, veilige retries en handmatige preflight blijven hier beschikbaar zonder de live werkruimte te verdringen.</p>
          </div>
          <button data-dialog-initial-focus onClick={() => setManagementOpen(false)} type="button">Sluiten</button>
        </header>
        <section className="processing-settings-link">
          <h4>Automatisering beheren</h4>
          <p>Capaciteit, tijdvensters, kwaliteitspogingen en automatisch betere bronnen zoeken staan samen bij Instellingen. Een pauze op nieuwe toelating laat reeds aangeboden Tdarr-taken en healthchecks doorlopen.</p>
          <a href="/settings#automation">Automatisering instellen</a>
        </section>
        <details
          className="processing-submission"
          open={pilotReportIds.length > 0}
        >
        <summary>
          <span>
            <strong>
              {pilotReportIds.length > 0
                ? "Gekozen items handmatig versnellen"
                : "Handmatige tussenkomst"}
            </strong>
            <small>
              {pilotReportIds.length > 0
                ? `${formatCount(pilotReportIds.length)} gekozen items · opnieuw valideren vóór Tdarr`
                : "Alleen nodig voor een gerichte test of wanneer de automatische werkvoorraad is uitgeschakeld"}
            </small>
          </span>
          <b>
            {pilotReportIds.length > 0 ? "Selectie geopend" : "Geavanceerd"}
          </b>
        </summary>
        <TdarrControlPanel
          initialReportIds={pilotReportIds}
          ready={data?.ready ?? []}
        />
      </details>
      </DialogDrawer>
    </section>
  );
}
