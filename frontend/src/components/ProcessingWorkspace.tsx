import { sourceProblemCount as problemFiles, useSourceProblems, type SourceProblemsState } from "../hooks/useSourceProblems";
import { getTdarrLiveCounts } from "../lib/tdarrStatus";
// Verwerking (Regiekamer spec 6.4, Afwerking slice 1, De plank): what blocks is the heading, the running conversion
// lies on its side with its six steps under it, and what runs and the conditions stay above four tabs. Nu: the
// sub-views and the flow summary. Problemen: everything that asks the operator. Volgende: the candidates. Beheer:
// manual operation and the recovery history. This file only arranges; every mutating control lives in its own
// component and is rendered here unchanged.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Check, CircleAlert, CircleHelp, TriangleAlert } from "lucide-react";
import { formatBytes, formatCodec, formatCount, formatDateTime, titleWithEpisode } from "../lib/formatters";
import type { OverviewStatusKind } from "../lib/overviewPresentation";
import { toRunningSpine } from "../lib/overviewShelf";
import { getProcessingConditions, getProcessingIdle, getProcessingResultSummary, getProcessingWindow, getProcessSteps } from "../lib/processingPresentation";
import { getRunningTask, getRunningTaskView } from "../lib/regiePresentation";
import type { Freshness, SignalEvent } from "../lib/systemSignal";
import { getWorkflowStateLabel } from "../lib/statusDictionary";
import { getOperationalIssueCounts, getProblemCount, getProcessingProjection, getProcessingQueueRows } from "../lib/processingProjection";
import type { LiveOperations, QualityControlItem, QualityControlWorkspace } from "../lib/types";
import { TdarrControlPanel } from "./TdarrControlPanel";
import { useCandidates } from "../hooks/useCandidates";
import { ProcessingPauseControl } from "./ProcessingPauseControl";
import { TdarrNodeControls, tdarrNodeLabel } from "./TdarrNodeControls";
import { ProcessingCandidatePreview } from "./ProcessingCandidatePreview";
import { ProcessingQueuePanel } from "./ProcessingQueuePanel";
import { ProcessingActiveTasks } from "./ProcessingActiveTasks";
import { ProcessingRecovery, ProcessingRecoveryHistory, useRecoveryState } from "./ProcessingRecovery";
import { VerifiedCompletionCandidates } from "./VerifiedCompletionCandidates";
import { ProcessingConditions } from "./ProcessingConditions";
import { ProcessingStartControls } from "./ProcessingStartControls";
import { LyingSpine, ProcessSteps } from "./LyingSpine";
import { LyingGhost } from "./PlankGhosts";
import "./ProcessingWorkspace.css";
import "./ProcessingWorkspaceRegie.css";
import { getSegmentedPanelId, getSegmentedTabId, SegmentedTabs } from "./SegmentedTabs";
import { breakableName, durationLabel, fileName, sourceUpgradeLabel } from "./processingWorkspaceHelpers";
import { ProcessingResultCard } from "./ProcessingResultCard";
import { OperationalIssuesPanel } from "./OperationalIssuesPanel";
import { SourceProblemsPanel } from "./SourceProblemsPanel";
import { DataRows, EmptyState, SectionHeader, Skeleton, Tag, type DataColumn } from "./ui";
import { currentBlocker, OwnBlocker, staleText } from "./ui/BlockerLine";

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
const NBSP = "\u00a0";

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
function readNowView(): NowView | null {
  const view = new URLSearchParams(location.search).get("view");
  return view === "queue" || view === "active" || view === "verification" || view === "recent" ? view : null;
}

function writeMainTab(tab: MainTab) {
  const url = new URL(window.location.href);
  url.searchParams.set("tab", tab);
  url.searchParams.delete("view");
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

export function ProcessingWorkspace({
  data,
  error,
  loading,
  live,
  liveError = null,
  onMutated,
  onRetry,
  pilotReportIds = [],
  tdarrStale = false,
  sharedProblems,
  qualityStale = false,
  event = null,
  freshness,
  statusKind,
  onFollowBlocker,
}: {
  data: QualityControlWorkspace | null;
  error: string | null;
  loading: boolean;
  live?: LiveOperations | null;
  liveError?: string | null;
  /** Reads the signal again (live, quality, source problems) right after a confirmed action in one of the controls. */
  onMutated?: () => void;
  /** Reloads the quality workspace; the error blocks only offer "Opnieuw" when it is given. */
  onRetry?: () => void;
  pilotReportIds?: string[];
  /** The last Tdarr read failed after a success: `live.tdarr` is the last snapshot, not live. */
  tdarrStale?: boolean;
  sharedProblems?: SourceProblemsState;
  qualityStale?: boolean;
  /** The blocker the system signal names; it becomes the heading (the screen claims it from the shell's blocker line while mounted). */
  event?: SignalEvent | null;
  /** How old the live data is; when stale, the time of the last good read is said under the heading. */
  freshness?: Freshness;
  /** The operating status as App computed it (`getSystemSignal`): "unreachable" makes "Tdarr antwoordt niet" the heading. */
  statusKind?: OverviewStatusKind;
  /** Opens the tab or section that holds the blocker the event names. */
  onFollowBlocker?: () => void;
}) {
  // One projection per render; every block below reads from it.
  const tdarr = tdarrStale ? null : live?.tdarr;
  const processing = useMemo(() => getProcessingProjection(tdarr, data), [tdarr, data]);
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
  // Hybride v3: with nothing waiting in Tdarr, Nu names the next candidates of the automatic selection instead.
  const candidateState = useCandidates(processing.reachable);
  const tabChosenRef = useRef(pilotReportIds.length > 0 || readAddressTab() != null);
  /** The tab of the address without `?tab=`: what Back to that entry shows again. */
  const untabbedTabRef = useRef<MainTab>("nu");
  const [activeTab, setActiveTab] = useState<NowView>("active");
  /** undefined while the list loads, null when it could not be read. */
  const localProblems = useSourceProblems(!sharedProblems);
  const problems = sharedProblems ?? localProblems;
  const sourceProblemCount = problemFiles(problems);
  // One poll for the recovery queue: its counts under Problemen and its history under Beheer.
  const recovery = useRecoveryState((mainTab === "problemen" || mainTab === "beheer") && !((loading || error != null) && !data));
  const initialTabResolvedRef = useRef(false);
  // Files chosen in Kwaliteit open Beheer with its panel already open, so the selection is in view.
  const [managementOpen, setManagementOpen] = useState(pilotReportIds.length > 0);
  const hasPilot = pilotReportIds.length > 0;
  useEffect(() => { if (hasPilot) setManagementOpen(true); }, [hasPilot]);
  // Handmatig beheer opens in place under its button (De plank); it belongs to Beheer and closes when that tab is left.
  useEffect(() => {
    if (mainTab !== "beheer") setManagementOpen(false);
  }, [mainTab]);
  const [verificationLimit, setVerificationLimit] = useState(12);
  const [recentLimit, setRecentLimit] = useState(8);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const managementTriggerRef = useRef<HTMLButtonElement>(null);
  /** Escape inside Handmatig beheer closes it and returns to its button. */
  const closeManagement = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    setManagementOpen(false);
    managementTriggerRef.current?.focus();
  };
  const selectMainTab = useCallback((tab: MainTab) => { tabChosenRef.current = true; setMainTab(tab); writeMainTab(tab); }, []);
  useEffect(() => { dropUnknownAddressTab(); }, []);
  // Back and Forward between tabs: the address is the source.
  useEffect(() => {
    const restore = () => {
      setMainTab(readAddressTab() ?? untabbedTabRef.current);
      const view = readNowView();
      if (view) setActiveTab(view);
    };
    window.addEventListener("popstate", restore);
    window.addEventListener("mcd:processing-section", restore);
    return () => {
      window.removeEventListener("popstate", restore);
      window.removeEventListener("mcd:processing-section", restore);
    };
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

    setActiveTab(readNowView() ?? preferredTab);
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
  // The heading: what blocks; else Tdarr not answering (unreachable, or only an old snapshot). This screen claims
  // the blocker from the shell's line while mounted, so the blocker and the age of the data are shown here, also while
  // the first load runs or after it failed.
  const unreachable = statusKind === "unreachable" || tdarrStale || live?.tdarr?.reachable === false;
  const block = currentBlocker({ event, status: unreachable ? "unreachable" : statusKind ?? "active" });
  const stale = freshness ? staleText(freshness) : null;
  const blocker = <OwnBlocker
    action={event && block === event && onFollowBlocker ? <button className="ds-button" onClick={onFollowBlocker} type="button">Blokkade bekijken</button> : null}
    block={block}
    classes={{ root: "pw-block", title: "pw-block__title", detail: "pw-block__detail", stale: "pw-block__stale" }}
    stale={stale}
  />;
  if (loading && !data) {
    // Skeletons in the final layout; one status message, the bars are decoration.
    // The blocker stays outside the busy part, so its announcement is not held back while the skeleton shows.
    return <section className="pw pw-early">
      {blocker}
      <div aria-busy="true" className="pw--loading">
        <Skeleton label="Verwerkingsgeschiedenis laden…" lines={1} />
        <LyingGhost />
      </div>
    </section>;
  }
  if (error && !data) {
    return <section className="pw pw-early">
      {blocker}
      <div className="pw-error" role="alert"><strong>Verwerkingsgegevens konden niet worden geladen</strong><p>{error}</p>{retry}</div>
    </section>;
  }
  const liveCounts = getTdarrLiveCounts(tdarr);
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
    currentWorker?.progress == null || hasUntimedAnalysisSignal;
  const gpu = tdarrReachable ? tdarr?.gpu?.devices[0] ?? null : null;
  const funnel = tdarrReachable ? tdarr?.funnel : null;
  const sourceUpgrades = tdarrReachable ? tdarr?.sourceUpgrades ?? [] : [];
  const hasActiveWork = currentWorker !== null || hero.kind === "worker-count-only";
  const currentRun = currentQualityItem?.latestRun ?? null;
  const processSteps = getProcessSteps({ current, run: currentRun, worker: currentWorker });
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
    // Hybride v3: how many files the admission may offer next, as the candidates read counted them.
    candidateState.data && !candidateState.stale && candidateState.data.totalEligible > 0
      ? { value: "volgende" as const, label: "Volgende", badge: formatCount(candidateState.data.totalEligible) }
      : { value: "volgende" as const, label: "Volgende" },
    { value: "beheer" as const, label: "Beheer" },
  ];
  const tabs = [
    { value: "active" as const, label: `Actief ${liveCounts.transcoding == null ? "—" : formatCount(liveCounts.transcoding)}` },
    { value: "queue" as const, label: `Wachtrij ${queueStatusUnknown || groups.unknown.length ? "—" : formatCount(groups.waiting.length)}` },
    { value: "verification" as const, label: `Verifiëren ${qualityStale || !data ? "—" : formatCount(data.summary?.states?.["qc-pending"] ?? verificationItems.length)}` },
    { value: "recent" as const, label: `Recent ${formatCount(recentItems.length)}` },
  ];

  const selectProcessingTab = (value: NowView) => {
    initialTabResolvedRef.current = true;
    setActiveTab(value);
    const url = new URL(location.href);
    url.searchParams.set("view", value);
    url.searchParams.set("tab", "nu");
    window.history.replaceState(window.history.state, "", url);
  };
  const running = getRunningTask(processing, data);
  const runningView = running ? getRunningTaskView(running) : null;
  const idle = getProcessingIdle(processing, tdarr);
  const phaseLine = runningView
    ? runningView.step.percent != null
      ? `${runningView.step.label} · ${Math.round(runningView.step.percent)}${NBSP}%`
      : `${runningView.step.label}. ${runningView.step.detail ?? ""}`.trim()
    : null;
  // What runs belongs to Nu. A condition that is not in order stays in full above every tab.
  const onNow = mainTab === "nu";
  const conditions = onNow || !getProcessingConditions(tdarr).compact ? <ProcessingConditions tdarr={tdarr} /> : null;
  const timeWindow = getProcessingWindow(tdarr);
  const liveLabel = tdarrStale ? "Tdarr-status verouderd" : tdarr == null ? liveError ? "Status niet beschikbaar" : "Status wordt opgehaald" : tdarr.reachable ? `Live · Tdarr ${tdarr.version ?? ""}`.trim() : "Tdarr offline";
  // As long as the live state cannot be trusted it stays on every tab; in order, it belongs to Nu.
  const liveTrouble = tdarrStale || (tdarr == null ? Boolean(liveError) : !tdarr.reachable);
  const lead = <section aria-label="Lopende taak" className="pw-lead">
    {runningView ? <p className="pw-lead__eyebrow">{runningView.eyebrow}</p> : null}
    <h2 className="pw-lead__title">{running ? running.title : idle.title ?? "Er loopt nu niets"}</h2>
    {running ? <p className="pw-lead__codec">{[running.codec ? `${formatCodec(running.codec)} → AV1` : "Naar AV1", running.worker.nodeName ? `${/gpu/i.test(running.worker.type) ? "GPU-worker" : "Worker"} ${running.worker.nodeName}` : null, running.worker.fps && running.worker.fps > 0 ? `${formatCount(Math.round(running.worker.fps))} fps` : null].filter(Boolean).join(" · ")}</p> : null}
    {running?.subtitle ? <p className="pw-lead__meta">{running.subtitle}</p> : null}
    {running && running.title !== running.fileName ? <p className="pw-now__file" title={running.worker.file ?? undefined}>{breakableName(running.fileName)}</p> : null}
    {phaseLine ? <p className="pw-lead__text">{phaseLine}</p> : idle.reason ? <p className="pw-lead__text">{idle.reason}</p> : null}
    {runningView?.meta ? <p className="pw-lead__meta">{runningView.meta}</p> : null}
    {timeWindow ? <p className="pw-lead__meta">{timeWindow}</p> : null}
  </section>;
  // The first files that wait in the queue, in Tdarr's order: title, codec and source size (Nu only).
  const upcoming = mainTab === "nu" && !queueStatusUnknown ? getProcessingQueueRows(groups.waiting, data?.processing ?? [], processing.workers).filter((row) => row.worker == null && (!running?.worker.file || row.item.tdarrPath !== running.worker.file)).slice(0, 5) : [];
  const candidates = mainTab === "nu" && upcoming.length === 0 && !queueStatusUnknown && !candidateState.stale ? (candidateState.data?.items ?? []).slice(0, 5) : [];
  const candidateList = candidates.length > 0 ? <section aria-label="Volgende kandidaten" className="pw-next">
    <h2 className="pw-next__title">Volgende kandidaten</h2>
    <ol className="pw-next__list">
      {candidates.map((item) => <li key={item.mediaId}>
        <span className="pw-next__name">{item.secondaryTitle ? `${item.title} · ${item.secondaryTitle}` : item.title}</span>
        <span>{item.codec ? formatCodec(item.codec) : ""}</span>
        <span>{item.sizeBytes != null && item.sizeBytes > 0 ? formatBytes(item.sizeBytes) : ""}</span>
      </li>)}
    </ol>
    <p className="pw-next__note">De wachtrij is leeg; de automatische toelating biedt deze pas aan na haar eigen controle.</p>
    <button className="pw-next__more" onClick={() => selectMainTab("volgende")} type="button">Alle kandidaten in Volgende</button>
  </section> : null;
  const nextList = upcoming.length > 0 ? <section aria-label="Volgende in wachtrij" className="pw-next">
    <h2 className="pw-next__title">Volgende in wachtrij</h2>
    <ol className="pw-next__list">
      {upcoming.map((row) => {
        const codec = row.item.sourceCodec ?? row.qualityItem?.codec ?? null;
        const bytes = row.item.sourceSizeBytes ?? null;
        return <li key={row.item.id}>
          <span className="pw-next__name">{titleWithEpisode(row.qualityItem?.title ?? row.item.title, row.item.sourcePath)}</span>
          <span>{codec ? formatCodec(codec) : ""}</span>
          <span>{bytes != null && bytes > 0 ? formatBytes(bytes) : ""}</span>
        </li>;
      })}
    </ol>
    {groups.waiting.length > upcoming.length ? <button className="pw-next__more" onClick={() => selectMainTab("volgende")} type="button">Alle {formatCount(groups.waiting.length)} in Volgende</button> : null}
  </section> : candidateList;
  const selectedRecent = recentItems.find((item) => item.latestRun?.externalRunId === selectedRunId) ?? recentItems[0] ?? null;
  return (
    <section className="pw processing-live processing-live--composed">
      {tdarr?.activityWarnings?.length ? <section className="processing-activity-warnings" aria-label="Voortgang controleren">{tdarr.activityWarnings.map(warning=><article key={warning.id}><h3>{warning.title}</h3><p>{warning.message}</p><small>Waargenomen sinds {formatDateTime(warning.observedSince)}</small></article>)}</section> : null}
      {error ? <div className="pw-error" role="alert">
        <strong>Verwerkingsgegevens konden niet worden vernieuwd</strong>
        <p>{error} De laatst bekende gegevens blijven hieronder staan en kunnen verouderd zijn.</p>
        {retry}
      </div> : null}
      {/* What blocks is announced once; the same text on the next poll is not announced again. */}
      {blocker}
      {/* Hybride v3: the tabs stand right under the title; what runs and the conditions stay visible above every tab. */}
      <div className="processing-workspace-tabs pw-tabs">
        <SegmentedTabs activeValue={mainTab} ariaLabel="Verwerking" idPrefix={MAIN_TAB_PREFIX} onChange={selectMainTab} options={mainTabs} />
        <ProcessingPauseControl onMutated={onMutated} tdarr={tdarrStale ? null : tdarr} />
      </div>
      {/* Nu: the lying spine with its steps, what runs and the live state. The other tabs start with their own content;
          a condition that is not in order stays above every tab, in full. */}
      {/* Hybride v3: while a task runs, its title and steps stand beside its cover in one hero. */}
      {onNow ? <LyingSpine
        after={running && (current || currentWorker) ? <ProcessSteps steps={processSteps} /> : null}
        history={tdarrStale ? null : tdarr?.history}
        idle={idle}
        lead={running ? lead : null}
        readAt={tdarr?.checkedAt}
        task={running ? toRunningSpine(running) : null}
      /> : null}
      {onNow && !running && (current || currentWorker) ? <ProcessSteps steps={processSteps} /> : null}
      {/* All in order: the one-line state belongs to the spine and its steps. Anything open stands in full beside
          the running task. */}
      {!onNow || running ? null : <div className="pw-head pw-head--solo">{lead}</div>}
      {/* Hybride v3: what comes next beside the conditions, under the hero, also while a condition is open: the
          conditions then list what is not in order first, in full (ProcessingConditions). */}
      {nextList || conditions ? <div className={nextList ? "pw-under" : "pw-under pw-under--solo"}>
        {nextList}
        {conditions}
      </div> : null}
      {onNow || liveTrouble ? <div className="pw-bar ds-reveal-host">
        {onNow && !qualityStale && data?.summary?.states?.["qc-pending"] ? <span>{formatCount(data.summary.states["qc-pending"])} wachten op eindcontrole</span> : null}
        <p className="pw-bar__context ds-reveal-row">{tdarr?.checkedAt ? `Tdarr bijgewerkt ${formatDateTime(tdarr.checkedAt)}` : "Live status wordt opgehaald"}</p>
        <Tag icon={tdarr?.reachable && !tdarrStale ? Check : tdarr == null && !liveError ? CircleHelp : TriangleAlert} tone={tdarrStale ? "warning" : tdarr?.reachable ? "ok" : tdarr == null ? liveError ? "warning" : "unknown" : "danger"}>{liveLabel}</Tag>
        {onNow ? <div className="pw-bar__actions">
          <button className="ds-button" onClick={() => selectMainTab("problemen")} type="button">Fouten en herstel</button>
        </div> : null}
      </div> : null}
      {data?.cache?.stale ? (
        <div className="workspace-freshness" role="status">
          <span /> <strong>Beslisoverzicht wordt vernieuwd</strong>
          <small>
            Live Tdarr-data blijft actief; aantallen tonen tijdelijk de laatste
            complete momentopname.
          </small>
        </div>
      ) : null}

      <div
        aria-labelledby={getSegmentedTabId(MAIN_TAB_PREFIX, "nu")}
        className="pw-tabs__panel"
        hidden={mainTab !== "nu"}
        id={getSegmentedPanelId(MAIN_TAB_PREFIX, "nu")}
        role="tabpanel"
      >
        {mainTab === "nu" ? <>
        <section className="processing-records ds-section" aria-label="Verwerkingsoverzicht">
          <SectionHeader level={2} title="Taken" />
          <header className="processing-records__header">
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
            <ProcessingActiveTasks workers={processing.workers} queue={trackedWork} qualityItems={data?.processing ?? []} unknown={queueStatusUnknown} activeCount={processing.activeWorkerCount} shownAbove={running?.worker.file ?? null} />
          <details className="processing-detail-group">
            <summary>
              <strong>Wachtrij, kwaliteitscontrole en volledige doorstroom</strong>
              <span>
                {queueStatusUnknown
                  ? "Status onbekend"
                  : processing.activeWorkerCount && processing.activeWorkerCount > 0
                  ? `${processing.activeWorkerCount} worker actief`
                  : groups.processing.length > 0
                    ? `${groups.processing.length} verwerkingssignaal zonder workertelemetrie`
                  : null}
              </span>
            </summary>
          <section
            className="processing-stage"
          >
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
                      : currentWorker.progress == null
                        ? "Voortgang niet bevestigd"
                        : currentWorkerIsHealthcheck
                          ? `Healthcheckvoortgang ${currentWorker.progress}%`
                          : `Encodevoortgang ${currentWorker.progress}%`
                  }
                >
                  <span
                    style={
                      hasIndeterminateWorker || currentWorker.progress == null
                        ? undefined
                        : {
                            width: `${Math.min(100, Math.max(0, currentWorker.progress))}%`,
                          }
                    }
                  />
                </div>
              ) : null}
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
            <dl className="ds-figures ds-figures--text">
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
                <dt>Node</dt>
                <dd>
                  {currentWorker
                    ? `${currentWorker.nodeName}${hasLiveEncodeSignal ? " · ETA nog niet betrouwbaar" : hasUntimedAnalysisSignal ? " · ETA wordt tijdens analyse niet berekend" : ""}`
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
          </section>
            {funnel ? (
              <section
                className="processing-funnel"
                aria-label="Status van alle media"
              >
                <h3>Van bron naar eindbesluit</h3>
                <ol className="ds-figures">
                  {([
                    [funnel.assessed, "beoordeeld"],
                    [funnel.replace, "bron vervangen verplicht"],
                    [funnel.upgradeRecommended, "bronupgrade aanbevolen"],
                    [funnel.review, "handmatig controleren"],
                    [funnel.ready, "klaar voor AV1"],
                    [funnel.active, "in verwerking"],
                    [funnel.verification, "wacht op eindcontrole"],
                    [funnel.verified, "geverifieerd"],
                  ] as const).map(([count, label]) => <li key={label}><strong>{formatCount(count)}</strong><small>{label}</small></li>)}
                </ol>
                <p>
                  {formatCount(funnel.total)} bestanden gevolgd, waarvan {formatCount(funnel.optimalRetain)} optimaal behouden en {formatCount(funnel.existingAv1)} al in AV1.{" "}
                  {funnel.failed > 0 ? <strong>{formatCount(funnel.failed)} vragen actie.</strong> : null}
                </p>
              </section>
            ) : null}
            <section className="flow-safety" aria-label="Kwaliteitscontrole">
              <h3>
                {!tdarrReachable
                  ? "Kwaliteitscontrole: status onbekend"
                  : `${tdarr?.qualityReporting?.ready ? "Kwaliteitscontrole gereed" : "Kwaliteitscontrole nakijken"}: ${tdarr?.qualityReporting?.configuredFlows ?? 0} van ${tdarr?.qualityReporting?.requiredFlows ?? 0} flows ingesteld`}
              </h3>
              <p>Elke omzetting wordt nagekeken op beeldkwaliteit, HDR en kleurdiepte, audio en streams. {tdarrReachable ? "Vervanging gebeurt pas na een geldig rapport." : "Vervanging blijft geblokkeerd totdat Tdarr-status en rapportage opnieuw zijn bevestigd."}</p>
            </section>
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
              visible={mainTab === "nu" && activeTab === "queue"}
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
          className={`processing-automation${automation?.status === "attention" ? " processing-automation--attention" : ""}`}
          aria-label="Automatische Tdarr-doorstroming"
        >
          <div>
            <h3>
              {automation == null ? "Automatiseringsstatus ophalen" : automation.status === "attention"
                ? automation.lastErrorCode === "gpu" ? "Omzettingen wachten op de grafische kaart" : "Doorstroming vraagt aandacht"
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
          <dl className="ds-figures">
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
        </> : null}
      </div>

      <div
        aria-labelledby={getSegmentedTabId(MAIN_TAB_PREFIX, "problemen")}
        className="pw-tabs__panel"
        hidden={mainTab !== "problemen"}
        id={getSegmentedPanelId(MAIN_TAB_PREFIX, "problemen")}
        role="tabpanel"
      >
        {mainTab === "problemen" ? <>
        <p className="processing-context">Een fout bij één bestand betekent niet dat alle verwerking stilstaat.</p>
        <SourceProblemsPanel shared={problems} />
        <div className="processing-attention-grid">
          <OperationalIssuesPanel issues={issues} statusUnknown={queueStatusUnknown} />
          <section className="source-upgrade-timeline">
            <header>
              <h3>Bronvervangingen in Sonarr en Radarr</h3>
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
                    <small>{item.source === "sonarr" ? "Sonarr" : "Radarr"}: {sourceUpgradeLabel(item.status)}</small>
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
        <div id="processing-recovery"><ProcessingRecovery onMutated={onMutated} recovery={recovery} showHistory={false} /></div>
        <VerifiedCompletionCandidates />
        </> : null}
      </div>

      <div
        aria-labelledby={getSegmentedTabId(MAIN_TAB_PREFIX, "volgende")}
        className="pw-tabs__panel"
        hidden={mainTab !== "volgende"}
        id={getSegmentedPanelId(MAIN_TAB_PREFIX, "volgende")}
        role="tabpanel"
      >
        {mainTab === "volgende" ? <>
        <ProcessingCandidatePreview />
        </> : null}
      </div>

      <div
        aria-labelledby={getSegmentedTabId(MAIN_TAB_PREFIX, "beheer")}
        className="pw-tabs__panel"
        hidden={mainTab !== "beheer"}
        id={getSegmentedPanelId(MAIN_TAB_PREFIX, "beheer")}
        role="tabpanel"
      >
        {mainTab === "beheer" ? <>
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
          {managementOpen ? <section aria-labelledby="processing-management-title" className="pw-manage" id="processing-management" onKeyDown={closeManagement}>
            <h3 className="pw-manage__title" id="processing-management-title">Automatisering en uitzonderingen</h3>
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
                onMutated={onMutated}
                ready={data?.ready ?? []}
              />
            </details>
          </section> : null}
          <ProcessingStartControls onMutated={onMutated} tdarr={tdarr} />
          <TdarrNodeControls onMutated={onMutated} tdarr={tdarr} />
        </section>
        <section aria-labelledby="processing-admin-history" className="pw-admin">
          <SectionHeader description="Alle opgeslagen herstelaanvragen, elk in hun actuele fase." id="processing-admin-history" title="Herstelgeschiedenis" />
          {recovery.state?.recoveryProgress && !recovery.stateError
            ? <ProcessingRecoveryHistory recovery={recovery} />
            : <p className="pw-admin__empty">{recovery.stateError ? "Herstelwachtrij tijdelijk onbekend." : recovery.state ? "Nog geen opgeslagen herstelaanvragen." : "Herstelgeschiedenis laden…"}</p>}
        </section>
        </> : null}
      </div>
    </section>
  );
}
