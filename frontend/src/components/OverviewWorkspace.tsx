// Overzicht (Regiekamer spec 6.1, Afwerking slice 5): "Draait alles, en wat vraagt mij?" Status sentence,
// conditions, pipeline, what runs now, Te doen (the one action list), what is next and what just arrived,
// grouped per series. All values come from the existing projections; styling uses only tokens.
import { useId, useRef, useState, type MouseEvent, type RefObject } from "react";
import { Activity, ArrowDown, CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";

import { toArtworkProxyUrl } from "../lib/artwork";
import { formatCodec, formatCount, titleWithEpisode } from "../lib/formatters";
import { getRecentImportReceipts, type ImportPipelineEvidence } from "../lib/importPipeline";
import { ROUTE_PATHS } from "../lib/navigation";
import {
  getOverviewActiveTask, getOverviewHealthItems, getOverviewIdle, getOverviewQueuePreview, getOverviewStages, getOverviewStatusSentence, getRecentGroupStatus, groupRecentImports, seriesIdFor,
  type OverviewHealthItem, type OverviewStageKey,
} from "../lib/overviewPresentation";
import { getOverviewTodo, type TodoItem, type TodoSeverity, type TodoTarget } from "../lib/overviewTodo";
import type { ProcessingQueueRow } from "../lib/processingProjection";
import type { DashboardItem, DashboardShellSnapshot, LiveOperations, QualityControlWorkspace } from "../lib/types";
import { getRunningTaskView } from "../lib/regiePresentation";
import { DataRows, EmptyState, HealthLine, Icon, NowPlaying, Pipeline, PosterThumb, SectionHeader, Skeleton, type DataColumn, type PipelineStage } from "./ui";
import "./OverviewWorkspace.css";

export type ProcessingTab = "problemen" | "beheer";
export type SettingsSection = "source-monitoring";

export type OverviewWorkspaceProps = {
  data: QualityControlWorkspace | null;
  /** Why the overview could not be (re)loaded. Without data it replaces the skeleton; with data it marks it as possibly outdated. */
  error?: string | null;
  live?: LiveOperations | null;
  onOpenHistory: () => void;
  onOpenItem?: (reportItemId: string) => void;
  onOpenLibrary?: () => void;
  /** Bibliotheek, view "Grootste besparing" (`/priorities`). */
  onOpenPriority: () => void;
  /** Verwerking; with a tab, that tab (`?tab=`). */
  onOpenProcessing: (tab?: ProcessingTab) => void;
  onOpenReview: () => void;
  /** Bibliotheek, the detail of one series (a Net binnen group of several episodes). */
  onOpenSeries?: (seriesId: string, title: string) => void;
  /** Instellingen; with a section, that section (`#…`). */
  onOpenSettings?: (section?: SettingsSection) => void;
  onRetry?: () => void;
  /** A retry is running: the error view stays, with a busy button, until there is an answer. */
  retrying?: boolean;
  shell?: DashboardShellSnapshot;
  /** Length of the source-problems list of Verwerking: undefined while it loads, null when it could not be read. */
  sourceProblemCount?: number | null;
};

const SHELF_SIZE = 7;
const TODO_LIMIT = 5;

/** Severity is never colour alone: each has its own icon shape and a label for screen readers. */
const SEVERITY: Record<TodoSeverity, { icon: typeof CircleAlert; label: string }> = {
  danger: { icon: CircleAlert, label: "Blokkeert" },
  warning: { icon: TriangleAlert, label: "Aandacht" },
  info: { icon: Info, label: "Ter info" },
};

function todoCount(item: TodoItem): string | null {
  return item.count === undefined ? null : item.count === null ? "onbekend" : formatCount(item.count);
}

/** Te doen: one line per cause, the most severe first, each with one navigation button. */
function TodoPanel({ items, onOpen, sectionRef }: { items: TodoItem[]; onOpen: (target: TodoTarget) => void; sectionRef: RefObject<HTMLElement> }) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  // A blocking line is never hidden: the cap applies to the other lines only.
  const danger = items.filter((item) => item.severity === "danger");
  const rest = items.filter((item) => item.severity !== "danger");
  const shown = expanded ? items : [...danger, ...rest.slice(0, Math.max(0, TODO_LIMIT - danger.length))];
  return <section aria-labelledby="overview-todo-title" className="ov-block ov-todo" ref={sectionRef} tabIndex={-1}>
    <SectionHeader id="overview-todo-title" level={2} title="Te doen" />
    {items.length === 0
      ? <p className="ov-calm"><Icon icon={CircleCheck} />Niets vraagt je aandacht.</p>
      : <ul className="ov-todo__list" id={listId}>
        {shown.map((item) => {
          const count = todoCount(item);
          const severity = SEVERITY[item.severity];
          return <li className={`ov-todo__item ov-todo__item--${item.severity}`} key={item.key}>
            <Icon icon={severity.icon} />
            <span className="ov-todo__text">
              <span className="ov-todo__title" title={item.detail}><span className="sr-only">{severity.label}: </span>{item.title}</span>
              {/* What blocks is said on the line itself, not only in a tooltip. */}
              {item.severity === "danger" && item.detail ? <span className="ov-todo__detail" title={item.detail}>{item.detail}</span> : null}
            </span>
            {count != null ? <span className={item.count === null ? "ov-todo__count ov-todo__count--unknown" : "ov-todo__count"}>{count}</span> : null}
            <button aria-label={`Bekijken: ${item.title}${count != null ? ` (${count})` : ""}`} className="ds-button" onClick={() => onOpen(item.target)} type="button">Bekijken</button>
          </li>;
        })}
      </ul>}
    {shown.length < items.length || expanded
      ? <button aria-controls={listId} aria-expanded={expanded} className="ov-link" onClick={() => setExpanded(!expanded)} type="button">{expanded ? "Minder tonen" : `Alles bekijken (${formatCount(items.length)})`}</button>
      : null}
  </section>;
}

type RecentImport = DashboardItem & { importPipeline?: ImportPipelineEvidence };

function RecentShelf({ onOpenHistory, onOpenItem, onOpenReceipts, onOpenSeries, shell }: { onOpenHistory: () => void; onOpenItem?: (reportItemId: string) => void; onOpenReceipts: () => void; onOpenSeries?: (seriesId: string, title: string) => void; shell?: DashboardShellSnapshot }) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const groups = groupRecentImports<RecentImport>(shell?.recentImports ?? []);
  const receipts = getRecentImportReceipts(shell?.operations.webhooks.recent ?? []).length;
  const shown = expanded ? groups : groups.slice(0, SHELF_SIZE);
  return <section aria-labelledby="overview-recent-title" className="ov-block ov-recent">
    <SectionHeader actions={<button className="ov-link" onClick={onOpenHistory} type="button">Geschiedenis</button>} id="overview-recent-title" level={2} title="Net binnen" />
    {!shell ? <EmptyState title="Recente imports nog niet bevestigd">De bibliotheekmomentopname is nog niet beschikbaar.</EmptyState> : groups.length === 0 ? <EmptyState
      action={receipts > 0 ? <button className="ov-link" onClick={onOpenReceipts} type="button">{formatCount(receipts)} {receipts === 1 ? "ontvangstbewijs" : "ontvangstbewijzen"} in Instellingen</button> : undefined}
      title="Geen recente imports in deze momentopname"
    >Nieuwe Sonarr- en Radarr-events verschijnen na de volgende geslaagde sync.</EmptyState> : <ul className="ov-shelf" id={listId}>
      {shown.map((group) => {
        const { code, items, key, lead } = group;
        const reportId = lead.importPipeline?.reportItemId;
        const status = getRecentGroupStatus(group);
        const seriesId = items.length > 1 ? seriesIdFor(lead) : null;
        // A group shows which episode came last; a single import the reason of its last proven step.
        const note = items.length > 1 ? (lead.secondaryTitle ? `laatste ${lead.secondaryTitle}` : null) : lead.importPipeline?.reason ?? null;
        const open = () => seriesId && onOpenSeries ? onOpenSeries(seriesId, lead.title) : reportId && onOpenItem ? onOpenItem(reportId) : onOpenHistory();
        return <li key={key}>
          <button className="ov-shelf__item" onClick={open} title={[lead.title, code, status, note].filter(Boolean).join(" · ")} type="button">
            <PosterThumb size="grid" src={toArtworkProxyUrl(lead.posterUrl, "card")} title={lead.title} titled />
            {/* One poster per series: the line under the title names the episodes and their status. */}
            <span className="ov-shelf__name">{lead.title}</span>
            <span className="ov-shelf__state">{code ? `${code} · ` : ""}{status}</span>
            {note ? <span className="ov-shelf__note">{note}</span> : null}
          </button>
        </li>;
      })}
    </ul>}
    {groups.length > SHELF_SIZE
      ? <button aria-controls={listId} aria-expanded={expanded} className="ov-link" onClick={() => setExpanded(!expanded)} type="button">{expanded ? "Minder tonen" : `Alle ${formatCount(groups.length)} tonen`}</button>
      : null}
  </section>;
}

const QUEUE_COLUMNS: DataColumn<ProcessingQueueRow>[] = [
  {
    header: "Titel",
    key: "title",
    render: (row) => {
      const sub = row.priority?.label ?? formatCodec(row.item.sourceCodec);
      return <span className="ov-next__title">
        <PosterThumb src={toArtworkProxyUrl(row.posterUrl, "thumb")} title={row.item.title} />
        <span><span className="ov-next__name">{titleWithEpisode(row.qualityItem?.title ?? row.item.title, row.item.sourcePath)}</span>{sub ? <small>{sub}</small> : null}</span>
      </span>;
    },
  },
  { align: "end", header: "Wacht al", key: "wait", render: (row) => row.waitLabel ?? "—", width: "30%" },
];

function UpNext({ data, live, onOpenPriority, onOpenProcessing }: { data: QualityControlWorkspace; live?: LiveOperations | null; onOpenPriority: () => void; onOpenProcessing: () => void }) {
  const preview = getOverviewQueuePreview(data, live);
  return <section aria-labelledby="overview-next-title" className="ov-block">
    <SectionHeader
      actions={<>
        <button className="ov-link" onClick={onOpenProcessing} type="button">Wachtrij{preview.waiting > preview.rows.length ? ` (${formatCount(preview.waiting)})` : ""}</button>
        {/* The largest codec chance (formerly under "Meer details") is the first row of this Bibliotheek view. */}
        <button className="ov-link" onClick={onOpenPriority} type="button">Grootste besparing</button>
      </>}
      id="overview-next-title"
      level={2}
      title="Straks"
    />
    {!preview.reachable
      ? <EmptyState title="Wachtrij onbekend">De live verwerkingsstatus is nog niet bevestigd; een lege wachtrij kan daarom niet worden aangenomen.</EmptyState>
      : preview.rows.length === 0 && !preview.known
        ? <EmptyState title="Wachtrij niet volledig bevestigd">Tdarr meldt taken met een onbekende status; een lege wachtrij kan daarom niet worden aangenomen.</EmptyState>
      : preview.rows.length === 0 && preview.handoff > 0
        ? <EmptyState title="Overdracht naar Tdarr bezig">{formatCount(preview.handoff)} {preview.handoff === 1 ? "taak is" : "taken zijn"} aangeboden en {preview.handoff === 1 ? "wacht" : "wachten"} op bevestiging; er wacht nog geen taak op een worker.</EmptyState>
      : preview.rows.length === 0
        ? <EmptyState title="Wachtrij is leeg">Er wacht nu geen taak op een worker.</EmptyState>
        : <>
          <DataRows caption="Eerste wachtende taken" columns={QUEUE_COLUMNS} groups={[{ key: "waiting", rows: preview.rows }]} rowKey={(row) => String(row.item.id)} />
          <p className="ov-block__note">Volgorde zoals gemeld; Tdarr bevestigt geen startpositie.</p>
        </>}
  </section>;
}

function RunningTask({ data, live, onOpenProcessing }: { data: QualityControlWorkspace; live?: LiveOperations | null; onOpenProcessing: () => void }) {
  const active = getOverviewActiveTask(data, live);
  if (!active) {
    // Nothing runs, or it cannot be confirmed: one compact line, so Te doen gets the space.
    const idle = getOverviewIdle(live?.tdarr);
    return <section aria-label="Lopende taak" className="ov-idle">
      <span className="ov-idle__eyebrow">Nu bezig</span>
      <h2 className="ov-idle__title">{idle.title ?? "Er loopt nu niets"}</h2>
      {idle.reason ? <span className="ov-idle__reason">{idle.reason}</span> : null}
      <button className="ov-link" onClick={onOpenProcessing} type="button">Bekijk verwerking</button>
    </section>;
  }
  const { worker } = active;
  const view = getRunningTaskView(active);
  return <NowPlaying
    aside={<>
      {active.title === active.fileName ? null : <p className="ov-now__file" title={worker.file ?? undefined}>{active.fileName}</p>}
      <button className="ds-button" onClick={onOpenProcessing} type="button">Bekijk verwerking</button>
    </>}
    eyebrow={view.eyebrow}
    task={{ meta: view.meta, posterSrc: toArtworkProxyUrl(active.posterUrl, "card"), steps: [view.step], subtitle: active.subtitle ?? undefined, title: active.title }}
  />;
}

function SkeletonBars({ lines }: { lines: number }) {
  return <div className="ds-skeleton">{Array.from({ length: lines }, (_, index) => <span className="ds-skeleton__line" key={index} />)}</div>;
}

export function OverviewWorkspace({ data, error = null, live, onOpenHistory, onOpenItem, onOpenLibrary, onOpenPriority, onOpenProcessing, onOpenReview, onOpenSeries, onOpenSettings, onRetry, retrying = false, shell, sourceProblemCount }: OverviewWorkspaceProps) {
  // The last error stays on screen during a retry, so the view does not flash to a skeleton and back.
  const todoRef = useRef<HTMLElement>(null);
  const [lastError, setLastError] = useState(error);
  if (error && error !== lastError) setLastError(error);
  const shownError = error ?? (retrying ? lastError : null);
  const retry = onRetry
    ? <button aria-busy={retrying || undefined} className="ds-button" disabled={retrying} onClick={onRetry} type="button">{retrying ? "Opnieuw proberen…" : "Opnieuw proberen"}</button>
    : undefined;
  if (!data && shownError) {
    return <div className="ov" role="alert"><EmptyState action={retry} title="Overzicht kon niet worden geladen">{shownError}</EmptyState></div>;
  }
  if (!data) {
    // Skeletons in the final layout; one status message, the bars are decoration.
    return <div aria-busy="true" className="ov ov--loading">
      <Skeleton label="Status wordt geladen" lines={2} />
      <div aria-hidden="true" className="ov-duo"><SkeletonBars lines={5} /><SkeletonBars lines={5} /></div>
      <div aria-hidden="true" className="ov-duo"><SkeletonBars lines={4} /><SkeletonBars lines={4} /></div>
    </div>;
  }

  const openSettings = (section?: SettingsSection) => onOpenSettings ? onOpenSettings(section) : onOpenReview();
  const openProcessing = () => onOpenProcessing();
  const openLibrary = onOpenLibrary ?? onOpenHistory;
  const todo = getOverviewTodo(data, live, shell, sourceProblemCount);
  const status = getOverviewStatusSentence(data, live, shell, todo.length);
  const openTarget = (target: TodoTarget) => {
    if (target.route === "processing") onOpenProcessing(target.tab);
    else if (target.route === "settings") openSettings(target.section);
    else onOpenReview();
  };
  const stageActions: Record<OverviewStageKey, () => void> = { library: openLibrary, processing: openProcessing, queue: openProcessing, ready: openProcessing, verification: openProcessing };
  // Same rule as the app's own links: only a plain primary click navigates in place.
  const plainClick = (event: MouseEvent<HTMLAnchorElement>) => !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
  const followStage = (event: MouseEvent<HTMLAnchorElement>, stage: PipelineStage) => {
    if (!plainClick(event)) return;
    event.preventDefault();
    stageActions[stage.key as OverviewStageKey]();
  };
  const followHealth = (event: MouseEvent<HTMLAnchorElement>, item: { href?: string }) => {
    if (!plainClick(event)) return;
    event.preventDefault();
    if (item.href?.startsWith(ROUTE_PATHS.settings)) openSettings("source-monitoring");
    else openProcessing();
  };
  const health: OverviewHealthItem[] = getOverviewHealthItems(live?.tdarr, shell?.warnings ?? []);

  return <div className="ov">
    {/* A failed refresh keeps the last overview and says so, once. */}
    {error ? <div className="ov-stale" role="alert"><p>{error} De laatst geladen gegevens blijven zichtbaar.</p>{retry}</div> : null}
    <div className="ov-board">
      <div className="ov-board__summary">
        <span aria-hidden="true" className="ov-board__icon"><Icon icon={Activity} /></span>
        <p className="ov-say">
          <strong className="ov-say__lead">{status.lead}</strong>
          {status.parts.length > 0 ? <>{" "}<span>{status.parts.join(", ")}{status.attention ? "," : "."}</span></> : null}
          {status.attention ? <>{" "}<button className="ov-say__attention" onClick={() => todoRef.current?.focus()} type="button">{status.attention}. <Icon icon={ArrowDown} /></button></> : null}
        </p>
      </div>
      <RunningTask data={data} live={live} onOpenProcessing={openProcessing} />
      <HealthLine items={health} onFollow={followHealth} />
    </div>
    <Pipeline onFollow={followStage} stages={getOverviewStages(data, live, onOpenLibrary ? ROUTE_PATHS.films : ROUTE_PATHS.ledger)} />
    <div className="ov-duo">
      <TodoPanel items={todo} onOpen={openTarget} sectionRef={todoRef} />
      <UpNext data={data} live={live} onOpenPriority={onOpenPriority} onOpenProcessing={openProcessing} />
    </div>
    <RecentShelf onOpenHistory={onOpenHistory} onOpenItem={onOpenItem} onOpenReceipts={() => openSettings("source-monitoring")} onOpenSeries={onOpenSeries} shell={shell} />
  </div>;
}
