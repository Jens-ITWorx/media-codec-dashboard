import { useId, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from "react";
import { ArrowDown, ChevronRight, RefreshCw } from "lucide-react";

import type { CandidatePreview } from "../hooks/useCandidates";
import { useCountUp } from "../hooks/useCountUp";
import type { OverviewShelfSources } from "../hooks/useOverviewShelf";
import { toArtworkProxyUrl } from "../lib/artwork";
import { formatBytes, formatCodec, formatCount, formatEstimate, formatPercent } from "../lib/formatters";
import { getRecentImportReceipts, type ImportPipelineEvidence } from "../lib/importPipeline";
import { getOverviewIdle, getOverviewStatusKind, getOverviewStatusSentence, getRecentGroupStatus, groupRecentImports, seriesIdFor, type OverviewStatusKind } from "../lib/overviewPresentation";
import { DENSE_SHELF, getOverviewShelf, type OverviewShelfItem, type RunningSpine, type SpinePick } from "../lib/overviewShelf";
import { getOverviewTodo, type TodoItem, type TodoSeverity, type TodoTarget } from "../lib/overviewTodo";
import { withoutStaleTdarr, type Freshness, type SignalEvent } from "../lib/systemSignal";
import type { DashboardItem, DashboardRoute, DashboardShellSnapshot, LedgerItem, LiveOperations, QualityControlWorkspace } from "../lib/types";
import { EmptyState, Icon, Shelf, ShelfGhost, Skeleton } from "./ui";
import { BlockerAnnouncement, blockerAnnouncement, currentBlocker, OwnBlocker, staleText } from "./ui/BlockerLine";
import { processingLine, processingLineLabel } from "../lib/processingLine";
import { HeroMeter, heroCodecLine, heroSizes } from "./ui/HeroMeter";
import { Sparkline } from "./ui/Sparkline";
import { SeverityMark } from "./ui/Tag";
import "./OverviewWorkspace.css";

export type ProcessingTab = "problemen" | "beheer" | "queue";
export type SettingsSection = "source-monitoring";

export type OverviewWorkspaceProps = {
  data: QualityControlWorkspace | null;
  /** AV1 files per physical file, as Resultaten counts them; the shell's per-record counts stand in until known. */
  libraryCoverage?: { av1Files: number; physicalFiles: number } | null;
  /** Why the overview could not be (re)loaded. Without data it replaces the skeleton; with data it marks it as possibly outdated. */
  error?: string | null;
  /** The live payload as last read; with `tdarrStale` its Tdarr part is the last known state, not the current one. */
  live?: LiveOperations | null;
  /** The last Tdarr read failed after an earlier success: the shelf is the last known one, nothing runs on it. */
  tdarrStale?: boolean;
  /** How old the live data is (App's live dot); when stale, the time of the last good read is said under the heading. */
  freshness?: Freshness;
  /** The blocker the system signal names; it becomes the heading. */
  event?: SignalEvent | null;
  /** The most recent proven conversions, newest first (`useOverviewShelf`); null until the first answer. */
  ledger?: LedgerItem[] | null;
  ledgerFailed?: boolean;
  /** Totals of every proven conversion in the ledger: what the conversions saved. Null while unknown. */
  ledgerSummary?: OverviewShelfSources["ledgerSummary"];
  onRetryLedger?: () => void;
  /** The files the automation would pick after the queue. */
  candidates?: CandidatePreview | null;
  /** The candidates are not known (no answer yet, failed or stale): "Hierna" and an empty shelf are then not claimed. */
  candidatesUnknown?: boolean;
  /** Geschiedenis with the bewijsdossier of one converted file, found by its title. */
  onOpenDossier?: (title: string) => void;
  onOpenHistory: () => void;
  onOpenItem?: (reportItemId: string) => void;
  /** Verwerking; with a tab, that tab (`?tab=`). */
  onOpenProcessing: (tab?: ProcessingTab) => void;
  onOpenReview: () => void;
  /** Bibliotheek, the detail of one series (a Net binnen group of several episodes). */
  onOpenSeries?: (seriesId: string, title: string) => void;
  /** Instellingen; with a section, that section (`#…`). */
  onOpenSettings?: (section?: SettingsSection) => void;
  onRetry?: () => void;
  /** Vernieuwen: reads the signal again (the route header's action, which Overzicht does not show). */
  onRefresh?: () => void;
  refreshing?: boolean;
  /** A retry is running: the error view stays, with a busy button, until there is an answer. */
  retrying?: boolean;
  shell?: DashboardShellSnapshot;
  /** Length of the source-problems list of Verwerking: undefined while it loads, null when it could not be read. */
  sourceProblemCount?: number | null;
  /** Voor jou as App computed it once for every route (`getSystemSignal`); without it the list is built here. */
  todo?: TodoItem[];
  /** The operating status as App computed it (`getSystemSignal`); without it the lead derives its own. */
  statusKind?: OverviewStatusKind;
  qualityStale?: boolean;
};

const SEVERITY: Record<TodoSeverity, string> = { danger: "Blokkeert", warning: "Aandacht", info: "Ter info" };
const CLOCK = new Intl.DateTimeFormat("nl-BE", { hour: "2-digit", minute: "2-digit", hour12: false });
const RUNNING_KEY = "nu-bezig";
const TDARR_SILENT = { title: "Tdarr antwoordt niet", detail: "Of er nu iets loopt, is niet te zien.", route: "processing" as DashboardRoute };

function todoCount(item: TodoItem): string | null {
  return item.count === undefined ? null : item.count === null ? "onbekend" : formatCount(item.count);
}

type RecentImport = DashboardItem & { importPipeline?: ImportPipelineEvidence };

const HERO_STEPS = ["Bron", "Kwaliteit", "Encode", "VMAF", "Controle", "Klaar"] as const;

function activeHeroStep(phase: string): number {
  const lower = phase.toLowerCase();
  if (lower.includes("vmaf")) return 3;
  if (lower.includes("control") || lower.includes("verif")) return 4;
  if (lower.includes("klaar") || lower.includes("vervang")) return 5;
  if (lower.includes("kwaliteit") || lower.includes("bron")) return 1;
  return 2;
}

/** The colour of a Net binnen state: green once it is checked or AV1, sky when it asks for a look, muted while it waits. */
function recentTone(status: string): "done" | "review" | "wait" {
  if (/aandacht|beoordel|nakijken|mislukt|controle nodig/i.test(status)) return "review";
  if (/gecontroleerd|geverifieerd|av1|klaar|behouden/i.test(status)) return "done";
  return "wait";
}

/** Always-visible 6-column Net binnen poster strip at the bottom of Overzicht (Hybride v3). */
function RecentStrip({ onOpenHistory, onOpenItem, onOpenReceipts, onOpenSeries, shell }: { onOpenHistory: () => void; onOpenItem?: (reportItemId: string) => void; onOpenReceipts: () => void; onOpenSeries?: (seriesId: string, title: string) => void; shell?: DashboardShellSnapshot }) {
  const groups = groupRecentImports<RecentImport>(shell?.recentImports ?? []);
  const receipts = getRecentImportReceipts(shell?.operations.webhooks.recent ?? []).length;
  return <section aria-labelledby="overview-recent-title" className="ov-recent-sec">
    <div className="ov-sec-head">
      <h2 className="ov-sec-head__title" id="overview-recent-title">Net binnen</h2>
      {!shell || groups.length > 0 ? <span className="ov-sec-head__meta">{shell ? `${formatCount(groups.length)} recent` : "onbekend"}</span> : null}
    </div>
    {!shell
      ? <p className="ov-calm">De bibliotheek is nog niet geladen.</p>
      : groups.length === 0
        ? <div className="ov-recent-empty">
          <p className="ov-calm">Geen recente imports</p>
          {receipts > 0 ? <button className="ov-link" onClick={onOpenReceipts} type="button">{formatCount(receipts)} {receipts === 1 ? "ontvangstbewijs" : "ontvangstbewijzen"} in Instellingen</button> : null}
        </div>
        : <ul aria-label="Net binnen" className="ov-recent-grid">
          {groups.slice(0, 6).map((group) => {
            const { code, items, key, lead } = group;
            const reportId = lead.importPipeline?.reportItemId;
            const seriesId = items.length > 1 ? seriesIdFor(lead) : null;
            const open = () => seriesId && onOpenSeries ? onOpenSeries(seriesId, lead.title) : reportId && onOpenItem ? onOpenItem(reportId) : onOpenHistory();
            // Hybride v3: a wide still (the backdrop) where there is one, the poster otherwise.
            const still = toArtworkProxyUrl(lead.backdropUrl, "card");
            const poster = still ?? toArtworkProxyUrl(lead.posterUrl, "card");
            const status = getRecentGroupStatus(group);
            return <li key={key}>
              <button className="ov-recent-card" onClick={open} title={lead.importPipeline?.reason ?? undefined} type="button">
                <span className={still ? "ov-recent-card__poster ov-recent-card__poster--still" : "ov-recent-card__poster"}>
                  {poster ? <img alt="" src={poster} /> : <span aria-hidden="true" className="ov-recent-card__empty" />}
                </span>
                <span className="ov-recent-card__name">{lead.title}</span>
                <span className="ov-recent-card__state">{code ? `${code} · ` : ""}<span className={`ov-recent-card__state--${recentTone(status)}`}>{status}</span>{lead.codecNormalized && !status.includes(formatCodec(lead.codecNormalized)) ? ` · ${formatCodec(lead.codecNormalized)}` : ""}</span>
              </button>
            </li>;
          })}
        </ul>}
  </section>;
}

/**
 * Compact open impact strip (Hybride v3): what the proven conversions saved, from the ledger's totals, beside the
 * luminous AV1 coverage arc from shell.summary. Until the ledger has answered, the AV1 footprint stands in its place.
 */
function OverviewImpact({ coverage, ledgerSummary, shell }: { coverage?: OverviewWorkspaceProps["libraryCoverage"]; ledgerSummary: OverviewShelfSources["ledgerSummary"]; shell?: DashboardShellSnapshot }) {
  if (!shell?.summary || !shell.conversionInsights || shell.summary.total <= 0) return null;
  const saved = ledgerSummary && ledgerSummary.verifiedConversions > 0 && ledgerSummary.savedBytes > 0 ? ledgerSummary : null;
  // A multi-episode file is one file: count per physical file so Overzicht and Resultaten show the same share.
  const physical = coverage && coverage.physicalFiles > 0 ? coverage : null;
  return <OverviewImpactFigures av1={physical ? physical.av1Files : shell.summary.av1} bytes={saved ? saved.savedBytes : shell.conversionInsights.av1SizeBytes} saved={saved} total={physical ? physical.physicalFiles : shell.summary.total} />;
}

/** The figures count up once when Overzicht opens; the real value stays in the text for assistive technology. */
function OverviewImpactFigures({ av1, bytes, saved, total }: { av1: number; bytes: number; saved: OverviewShelfSources["ledgerSummary"]; total: number }) {
  const pct = Math.min(100, Math.max(0, (av1 / total) * 100));
  const countedBytes = useCountUp(bytes);
  const countedPct = useCountUp(pct);
  const circumference = 2 * Math.PI * 42;
  const dash = (pct / 100) * circumference;
  return <div aria-label="Bibliotheek-impact" className="ov-impact">
    <div>
      <strong className="ov-impact__value"><span className="sr-only">{formatBytes(bytes)}</span><span aria-hidden="true">{formatBytes(countedBytes)}</span></strong>
      {saved
        ? <span className="ov-impact__label">bespaard met {formatCount(saved.verifiedConversions)} {saved.verifiedConversions === 1 ? "omzetting" : "omzettingen"}{saved.savingPercent != null ? <> · <span className="ov-impact__saving">−{formatPercent(saved.savingPercent, 0)}</span></> : null}</span>
        : <span className="ov-impact__label">In AV1 ({formatCount(av1)} van {formatCount(total)})</span>}
    </div>
    {saved ? <span className="sr-only">{formatPercent(pct, 1)} van de bibliotheek in AV1 ({formatCount(av1)} van {formatCount(total)})</span> : null}
    <div aria-hidden="true" className="ov-impact__arc">
      <svg viewBox="0 0 100 100">
        <circle className="ov-impact__track" cx="50" cy="50" r="42" />
        <circle className="ov-impact__fill" cx="50" cy="50" r="42" strokeDasharray={`${dash.toFixed(1)} ${circumference.toFixed(1)}`} />
      </svg>
      <span className="ov-impact__pct">{formatPercent(countedPct, 1)}<small>AV1</small></span>
    </div>
  </div>;
}

/** Voor jou: every line of the system signal, the most severe first, each with one navigation button; then Net binnen. */
function ForYou({ impact, items, onOpen, sectionRef }: { impact?: JSX.Element | null; items: TodoItem[]; onOpen: (target: TodoTarget) => void; sectionRef: RefObject<HTMLElement> }) {
  const listId = useId();
  return <section aria-labelledby="overview-todo-title" className="ov-todo" ref={sectionRef} tabIndex={-1}>
    {impact}
    <h2 className="ov-todo__heading" id="overview-todo-title">Voor jou</h2>
    {items.length === 0
      ? <p className="ov-calm">Niets vraagt je aandacht.</p>
      : <ul aria-label="Wat je aandacht vraagt" className="ov-todo__list">
        {items.map((item) => {
          const count = todoCount(item);
          return <li className={`ov-todo__item ov-todo__item--${item.severity}`} key={item.key}>
            <button aria-describedby={`${listId}-${item.key}`} aria-label={`Bekijken: ${item.title}${count != null ? ` (${count})` : ""}`}
              className="ov-todo__open" onClick={() => onOpen(item.target)} type="button">
              <SeverityMark severity={item.severity} />
              <span className="ov-todo__text" id={`${listId}-${item.key}`}>
                <span className="ov-todo__title" title={item.detail}><span className="sr-only">{SEVERITY[item.severity]}: </span>{item.title}</span>
                {/* What blocks is said on the line itself, not only in a tooltip. */}
                {item.severity === "danger" && item.detail ? <span className="ov-todo__detail" title={item.detail}>{item.detail}</span> : null}
              </span>
              {count != null ? <span className={item.count === null ? "ov-todo__count ov-todo__count--unknown" : "ov-todo__count"}>{count}</span> : null}
              <span aria-hidden="true" className="ov-todo__go"><Icon icon={ChevronRight} /></span>
            </button>
          </li>;
        })}
      </ul>}
  </section>;
}

/** Slim emerald "Nu" marker on the shelf (the full poster lives in the Hero above, never duplicated). */
function RunningCover({ onOpen, running }: { onOpen: () => void; running: RunningSpine }) {
  const percent = running.progress != null ? `, ${formatPercent(running.progress, 0)}` : "";
  return <button aria-label={`Nu bezig: ${running.title}${percent}`} className="ov-run" onClick={onOpen} title={running.title} type="button">
    <span aria-hidden="true" className="ov-run__gauge"><span className="ov-run__fill" style={{ "--ov-progress": `${running.progress ?? 100}%` } as CSSProperties} /></span>
  </button>;
}

function runningItem(running: RunningSpine): OverviewShelfItem {
  const estimate = running.share != null && running.bytes != null ? `geschat ${formatEstimate(running.bytes, running.share)}` : "nog onbekend";
  return {
    key: RUNNING_KEY,
    title: running.title,
    detail: "nu bezig",
    tone: "now",
    bytes: running.bytes,
    share: running.share,
    estimated: running.share != null,
    posterUrl: toArtworkProxyUrl(running.posterUrl, "thumb"),
    pick: {
      title: running.title,
      source: running.bytes != null ? formatBytes(running.bytes) : "grootte onbekend",
      now: estimate,
      outcome: running.progress != null ? `${running.phase}, ${formatPercent(running.progress, 0)} klaar` : running.phase,
      open: { kind: "processing" },
    },
  };
}

function runningSentence(running: RunningSpine): string {
  const phase = running.progress != null ? `${running.phase}: ${formatPercent(running.progress, 0)} klaar.` : `${running.phase}. Deze fase meldt nog geen betrouwbaar percentage.`;
  return running.share != null ? `${phase} De gestreepte maat is een schatting tot de controle slaagt.` : phase;
}

const PICK_ACTION: Record<SpinePick["open"]["kind"], string> = { dossier: "Dossier openen", processing: "Verwerking bekijken", queue: "Wachtrij bekijken" };

/** The fixed block under the shelf for a chosen spine: what it is, how big it was and is, and where its file leads. */
function Pick({ featured = false, onClose, onOpen, pick }: { featured?: boolean; onClose: () => void; onOpen: (open: SpinePick["open"]) => void; pick: SpinePick }) {
  const escape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && !featured) onClose();
  };
  return <section aria-label={featured ? `Uitgelicht: ${pick.title}` : pick.title} className={featured ? "ov-pick ov-pick--featured" : "ov-pick"} onKeyDown={escape}>
    <p className="ov-pick__title">{pick.title}</p>
    <dl className="ov-pick__facts">
      <div><dt>Bron</dt><dd>{pick.source}</dd></div>
      <div><dt>Nu</dt><dd>{pick.now}</dd></div>
      <div><dt>Uitkomst</dt><dd>{pick.outcome}</dd></div>
    </dl>
    <button className="ds-button" onClick={() => onOpen(pick.open)} type="button">{PICK_ACTION[pick.open.kind]}</button>
  </section>;
}

function SkeletonBars({ lines }: { lines: number }) {
  return <div className="ds-skeleton">{Array.from({ length: lines }, (_, index) => <span className="ds-skeleton__line" key={index} />)}</div>;
}

export function OverviewWorkspace({
  candidates = null, candidatesUnknown = false, data, error = null, event = null, freshness, ledger = null, libraryCoverage = null, ledgerFailed = false, ledgerSummary = null, live, onOpenDossier, onOpenHistory, onOpenItem,
  onOpenProcessing, onOpenReview, onOpenSeries, onOpenSettings, onRefresh, onRetry, onRetryLedger, qualityStale = false, refreshing = false, retrying = false, shell, sourceProblemCount,
  statusKind, tdarrStale = false, todo: precomputedTodo,
}: OverviewWorkspaceProps) {
  // The last error stays on screen during a retry, so the view does not flash to a skeleton and back.
  const todoRef = useRef<HTMLElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [lastError, setLastError] = useState(error);
  const [selectedKey, select] = useState<string | null>(null);
  if (error && error !== lastError) setLastError(error);
  const shownError = error ?? (retrying ? lastError : null);
  const retry = onRetry
    ? <button aria-busy={retrying || undefined} className="ds-button" disabled={retrying} onClick={onRetry} type="button">{retrying ? "Opnieuw proberen…" : "Opnieuw proberen"}</button>
    : undefined;
  // Before the snapshot is there the screen still says what blocks (it claims the blocker from the shell's line).
  const earlyBlocker = data ? null : <OwnBlocker
    block={currentBlocker({ event, status: statusKind ?? "active" }) ?? (tdarrStale ? TDARR_SILENT : null)}
    classes={{ root: "ov-lead", title: "ov-lead__title ov-lead__title--blocked", detail: "ov-lead__text", stale: "ov-lead__stale" }}
    heading="h1"
    stale={freshness ? staleText(freshness) : null}
  />;
  if (!data && shownError) {
    return <div className="ov">
      {earlyBlocker}
      <div role="alert"><EmptyState action={retry} title="Overzicht kon niet worden geladen">{shownError}</EmptyState></div>
    </div>;
  }
  if (!data) {
    // Skeletons in the final layout; one status message, the bars are decoration.
    // The blocker stays outside the busy part, so its announcement is not held back while the skeleton shows.
    return <div className="ov">
      {earlyBlocker}
      <div aria-busy="true" className="ov ov--loading">
        <div className="ov-under">
          <div className="ov-lead ov-lead--hero">
            <span aria-hidden="true" className="ov-lead__art ov-lead__art--empty" />
            <div className="ov-lead__body"><Skeleton label="Status wordt geladen" lines={4} /></div>
          </div>
          <div aria-hidden="true"><SkeletonBars lines={4} /></div>
        </div>
        <ShelfGhost />
      </div>
    </div>;
  }

  // An old Tdarr snapshot is not "now": the sentence and Voor jou read the live state the way the signal does.
  const current = withoutStaleTdarr(live, tdarrStale);
  const openSettings = (section?: SettingsSection) => onOpenSettings ? onOpenSettings(section) : onOpenReview();
  const todo = precomputedTodo ?? getOverviewTodo(data, current, shell, sourceProblemCount)
    .map(item => (qualityStale || error) && item.key === "quality-decisions" ? { ...item, count: null } : item);
  const kind = statusKind ?? getOverviewStatusKind(data, current, shell);
  const status = getOverviewStatusSentence(data, current, shell, todo.length, kind);
  const openTarget = (target: TodoTarget) => {
    if (target.route === "processing") onOpenProcessing(target.tab);
    else if (target.route === "settings") openSettings(target.section);
    else onOpenReview();
  };
  const openRoute = (route: DashboardRoute) => {
    if (route === "settings") openSettings();
    else if (route === "quality") onOpenReview();
    else onOpenProcessing();
  };

  const shelf = getOverviewShelf({ candidates, candidatesUnknown, data: qualityStale || error ? null : data, ledger, limits: DENSE_SHELF, live, tdarrStale });
  const running = shelf.running;
  const items: OverviewShelfItem[] = [...shelf.finished, ...(running ? [runningItem(running)] : []), ...shelf.next];
  const picked = items.find((item) => item.key === selectedKey) ?? null;
  // Hybride v3: the line under the cabinet is never empty. Without a choice it describes what runs, else the newest
  // conversion; choosing a spine replaces it.
  const featured = picked ? null : items.find((item) => item.tone === "now") ?? shelf.finished.at(-1) ?? null;
  // Escape in the block under the shelf: the block goes away while focus is in it, so focus goes back to the spine
  // that was chosen (then the shelf's tab stop, then the heading), never to the page body.
  const closePick = () => {
    const shelfRoot = rootRef.current?.querySelector(".ds-shelf");
    const target = shelfRoot?.querySelector<HTMLElement>('[aria-pressed="true"]')
      ?? shelfRoot?.querySelector<HTMLElement>('button[tabindex="0"]')
      ?? headingRef.current;
    target?.focus();
    select(null);
  };
  const openPick = (open: SpinePick["open"]) => {
    if (open.kind === "dossier") {
      if (onOpenDossier) onOpenDossier(open.title);
      else onOpenHistory();
    } else if (open.kind === "queue") onOpenProcessing("queue");
    else onOpenProcessing();
  };

  // The heading: what blocks; else what runs; else why nothing runs. A stale Tdarr read is said as Tdarr not answering.
  const block = currentBlocker({ event, status: kind }) ?? (tdarrStale ? TDARR_SILENT : null);
  const stale = freshness ? staleText(freshness) : null;
  const idle = running ? null : getOverviewIdle(current?.tdarr);
  const title = block?.title ?? running?.title ?? idle?.title ?? "Er loopt nu niets";
  const text = block ? block.detail ?? null : running ? runningSentence(running) : idle?.reason ?? null;
  const blockTarget = event ? todo.find((item) => item.key === event.key)?.target : undefined;
  const action = block && event
    ? <button className="ds-button ds-button--primary" onClick={() => blockTarget ? openTarget(blockTarget) : openRoute(event.route)} type="button">Blokkade bekijken</button>
    : <button className="ds-button ds-button--primary" onClick={() => onOpenProcessing()} type="button">Verwerking bekijken</button>;

  const lastKnown = freshness?.lastSuccessfulAt != null ? ` van ${CLOCK.format(freshness.lastSuccessfulAt)}` : "";
  const handoff = `Overdracht naar Tdarr bezig, ${formatCount(shelf.handoff)} ${shelf.handoff === 1 ? "taak wacht" : "taken wachten"} op bevestiging`;
  const nextCaption = shelf.nextKnown ? "Hierna"
    : tdarrStale ? `Laatst bekende volgorde${lastKnown}`
      : shelf.handoff > 0 ? handoff
        : "Hierna: volgorde onbekend";
  // Emptiness is said only when it is known: the ledger answered, nothing runs and the next side is confirmed empty.
  // While the ledger loads the shelf says so; after a failure the alert with "Opnieuw" explains it.
  const emptyText = ledger !== null && !ledgerFailed ? (shelf.nextKnown && !running ? "Er staat nog niets op de plank." : undefined)
    : !ledgerFailed ? "Afgeronde omzettingen worden geladen." : undefined;

  // Hybride v3: while nothing runs, the newest proven conversion holds the hero (poster, what it was and what it
  // saved), with the processing line of the last hour under it. The heading still says that nothing runs.
  const lastDone = !running && !block && ledger && ledger.length > 0 ? ledger[0]! : null;
  const idleLine = lastDone ? processingLine(tdarrStale ? null : current?.tdarr?.history) : null;
  const heroPoster = running && !block ? toArtworkProxyUrl(running.posterUrl, "card") : lastDone ? toArtworkProxyUrl(lastDone.posterUrl ?? null, "card") : null;
  const heroStep = running ? activeHeroStep(running.phase) : -1;
  // Hybride v3: one quiet line under the title: codec, sizes, the estimated saving in green and the speed now.
  const heroSizes_ = running ? heroSizes(running) : null;
  const heroMeta = running ? <p className="ov-lead__meta">
    <span>{heroCodecLine(running)}</span>
    {heroSizes_ ? <span>{heroSizes_.text}</span> : null}
    {heroSizes_?.saving ? <span className="ov-lead__saving">{heroSizes_.saving}</span> : null}
    {running.fps ? <span>{formatCount(Math.round(running.fps))} fps</span> : null}
  </p> : null;

  return <div className="ov" ref={rootRef}>
    {/* What blocks is announced once (by the shell, which this screen claims it from); the same text on the next poll is not announced again. */}
    <BlockerAnnouncement text={blockerAnnouncement(block, stale)} />
    {/* A failed refresh keeps the last overview and says so, once. */}
    {error ? <div className="ov-stale" role="alert"><p>{error} De laatst geladen gegevens blijven zichtbaar.</p>{retry}</div> : null}
    <div className="ov-under">
      <div className={["ov-lead", heroPoster || (running && !block) ? "ov-lead--hero" : "", running && !block ? "ov-lead--running" : ""].filter(Boolean).join(" ")}>
        {/* The poster lights the room around it: a blurred copy of itself breathes behind it. Without a poster an
            empty case with the title takes its place, so the hero keeps its shape. */}
        {heroPoster
          ? running && !block
            ? <button aria-label={`Verwerking bekijken: ${running.title}`} className="ov-lead__art ov-lead__art--open" onClick={() => onOpenProcessing()} type="button"><img alt="" className="ov-lead__glow" src={heroPoster} /><img alt="" className="ov-lead__poster" src={heroPoster} /></button>
            : <span aria-hidden="true" className="ov-lead__art"><img alt="" className="ov-lead__glow" src={heroPoster} /><img alt="" className="ov-lead__poster" src={heroPoster} /></span>
          : running && !block ? <span aria-hidden="true" className="ov-lead__art ov-lead__art--empty"><span>{running.title.split(" · ")[0]}</span></span> : null}
        <div className="ov-lead__body">
          <p className={block ? "ov-lead__eyebrow ov-lead__eyebrow--blocked" : "ov-lead__eyebrow"}>
            {block ? "Blokkade" : running ? "Nu aan het omzetten" : "Overzicht"}
          </p>
          <h1 className={block ? "ov-lead__title ov-lead__title--blocked" : "ov-lead__title"} ref={headingRef} tabIndex={-1}>{title}</h1>
          {heroMeta && !block && !picked ? heroMeta : null}
          {/* A chosen spine takes the place of the sentence; what blocks and how old the data is stay. */}
          {text && (block || !picked) ? <p className="ov-lead__text">{text}</p> : null}
          {lastDone && !picked ? <div className="ov-last">
            <p className="ov-last__title">Laatst omgezet: <button className="ov-last__open" onClick={() => onOpenDossier ? onOpenDossier(lastDone.title) : onOpenHistory()} type="button">{lastDone.secondaryTitle ? `${lastDone.title} · ${lastDone.secondaryTitle}` : lastDone.title}</button></p>
            <p className="ov-lead__meta">
              <span>{lastDone.sourceCodec ? `${formatCodec(lastDone.sourceCodec)} → AV1` : "Naar AV1"}</span>
              {lastDone.sourceSizeBytes && lastDone.outputSizeBytes ? <span>{formatBytes(lastDone.sourceSizeBytes)} → {formatBytes(lastDone.outputSizeBytes)}</span> : null}
              {lastDone.savingPercent != null && lastDone.savingPercent > 0 ? <span className="ov-lead__saving">−{formatPercent(lastDone.savingPercent, 0)}</span> : null}
            </p>
            {idleLine ? <div className="ds-meter"><div className="ds-meter__top"><Sparkline samples={idleLine.values} title={processingLineLabel(idleLine)} /></div></div> : null}
          </div> : null}
          {running && !block && !picked ? <HeroMeter caption history={current?.tdarr?.history} readAt={current?.tdarr?.checkedAt} task={running} /> : null}
          {running && !block && !picked
            ? <ol aria-hidden="true" className="ov-steps">
              {HERO_STEPS.map((step, index) => <li className={index < heroStep ? "ov-steps__done" : index === heroStep ? "ov-steps__active" : undefined} key={step}>{step}</li>)}
            </ol>
            : null}
          {stale ? <p className="ov-lead__stale">{stale}</p> : null}
          {/* Hybride v3: one quiet line closes the hero: the state, what asks attention, the way to Verwerking and a
              small refresh. Only what blocks keeps a full button. */}
          {/* While a conversion runs the poster is the way to Verwerking, so the line keeps only the state and refresh. */}
          <div className={running && !block ? "ov-lead__foot ov-lead__foot--quiet" : "ov-lead__foot"}>
            <p className="ov-sentence">
              <strong className="ov-sentence__lead">{status.lead}</strong>
              {status.parts.length > 0 ? <>{" "}<span>{status.parts.join(", ")}.</span></> : null}
              {status.attention ? <>{" "}<button className="ov-sentence__attention" onClick={() => todoRef.current?.focus()} type="button">{status.attention}. <Icon icon={ArrowDown} /></button></> : null}
            </p>
            {block || picked || running ? null : <button className="ov-link ov-lead__go" onClick={() => onOpenProcessing()} type="button">Verwerking bekijken</button>}
            {onRefresh
              ? <button aria-busy={refreshing || undefined} aria-label={refreshing ? "Vernieuwen…" : "Vernieuwen"} className="ov-refresh ov-refresh--icon" disabled={refreshing} onClick={onRefresh} title={refreshing ? "Vernieuwen…" : "Vernieuwen"} type="button"><Icon icon={RefreshCw} /></button>
              : null}
          </div>
          {block ? <div className="ov-lead__actions">{action}</div> : null}
        </div>
      </div>
      <ForYou
        impact={<OverviewImpact coverage={libraryCoverage} ledgerSummary={ledgerSummary} shell={shell} />}
        items={todo}
        onOpen={openTarget}
        sectionRef={todoRef}
      />
    </div>
    <section aria-label="De plank" className="ov-shelf-sec">
      <div className="ov-sec-head">
        <h2 className="ov-sec-head__title">De plank</h2>
        <div aria-hidden="true" className="ov-legend">
          <span><i className="ov-legend__done" />AV1 klaar</span>
          <span><i className="ov-legend__now" />Nu bezig</span>
          <span><i className="ov-legend__est" />Schatting</span>
        </div>
      </div>
      <Shelf
        between={running ? { at: shelf.finished.length, node: <RunningCover onOpen={() => onOpenProcessing()} running={running} /> } : undefined}
        dense
        empty={emptyText}
        featuredKey={featured?.key ?? null}
        items={items}
        label="Klaar, nu bezig, hierna"
        onSelect={select}
        selectedKey={picked?.key ?? null}
        shrink
      />
      {/* Hybride v3: the plain reading order is said to screen readers only; a caption that warns (an old or
          unknown order, a handoff) stays visible. */}
      <p className={nextCaption === "Hierna" ? "ov-caption sr-only" : "ov-caption"}>
        <span>Klaar<span className="ov-caption__long">: nieuwste het dichtst bij wat nu loopt</span></span>
        <span className="ov-caption__now">{running ? "Nu bezig" : ""}</span>
        <span>{nextCaption}</span>
      </p>
      {picked ? <Pick onClose={closePick} onOpen={openPick} pick={picked.pick} />
        : featured ? <Pick featured onClose={closePick} onOpen={openPick} pick={featured.pick} /> : null}
      {ledgerFailed ? <p className="ov-shelf-failure" role="alert">
        Afgeronde omzettingen konden niet worden geladen.{" "}
        {onRetryLedger ? <button className="ov-link" onClick={onRetryLedger} type="button">Opnieuw</button> : null}
      </p> : null}
    </section>
    <RecentStrip onOpenHistory={onOpenHistory} onOpenItem={onOpenItem} onOpenReceipts={() => openSettings("source-monitoring")} onOpenSeries={onOpenSeries} shell={shell} />
  </div>;
}
