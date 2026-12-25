import { Fragment, useCallback, useEffect, useId, useRef, useState } from "react";
import { useEscapeClose } from "../hooks/useEscapeClose";
import { formatBytes, formatCodec, formatCount, formatDateTime, formatScore, titleWithEpisode } from "../lib/formatters";
import type { Av1HealthStatus, MediaDecisionCode, QualityActivity, QualityAuditItem, QualityCollection, QualityReportFilters, QualityReportWorkspace, QualityWorkflowLane } from "../lib/types";
import "./QualityAuditWorkspace.css";
import "./QualityWorkspaceRegie.css";
import { toArtworkProxyUrl } from "../lib/artwork";
import { Artwork } from "./Artwork";
import { DecisionTags, QualityCollectionList, QualityGroupHeading, QualityReasons, QualityShelf } from "./QualityCollectionList";
import { QualityFileList } from "./QualityFileList";
import { QualitySourceUpgradeFollowups } from "./QualitySourceUpgradeFollowups";
import { actionableRemuxCount, RemuxAdvicePanel } from "./RemuxAdvicePanel";
import { ReleaseEstimatePanel } from "./ReleaseEstimatePanel";
import type { RemuxAdvicePayload } from "../lib/api";
import { QualityDetail } from "./QualityAuditDetail";
import { IntelligenceState, EMPTY_INTELLIGENCE, OllamaReportsModule } from "./QualityIntelligencePanels";
import { Search } from "lucide-react";
import { EmptyState, Icon, SectionHeader, ShelfGhost, Skeleton } from "./ui";
import { type CollectionUrgency, formatBitrate, WORKFLOW_META, DECISION_FILTER_META, DECISION_ORDER, AV1_HEALTH_META, AV1_HEALTH_ORDER, EVIDENCE_META, EVIDENCE_ORDER, PilotItem, COLLECTION_KIND_LABELS, evidenceAge } from "../lib/qualityAuditPresentation";
import { collectionDecisionTags, decisionFilter, decisionSplit, getCollectionGroups, type DecisionTag } from "../lib/qualityRegiePresentation";

const PLAYBACK_OPTIONS = [
  { id: "dolby-vision-only", label: "Vervangen: Dolby Vision zonder HDR10", description: "Bewezen geen HDR10-basislaag" },
  { id: "review", label: "Fallback controleren", description: "Onvolledige of tegenstrijdige profielgegevens" },
  { id: "hdr10-base", label: "HDR10-basislaag aanwezig", description: "Geen vervanging nodig wegens Dolby Vision alleen" },
  { id: "not-assessed", label: "Nog niet beoordeeld", description: "Profielanalyse ontbreekt; compatibiliteit onbekend" },
] as const;

type QualityMode = "collections" | "all" | "health" | "reports" | "playback";

/** The heading of the dossier in the block under the list. */
const DOSSIER_HEADING_ID = "kw-dossier-title";

function SkeletonBars({ lines }: { lines: number }) {
  return <div aria-hidden="true" className="ds-skeleton">{Array.from({ length: lines }, (_, index) => <span className="ds-skeleton__line" key={index} />)}</div>;
}

export function QualityAuditWorkspace(props: {
  data: QualityReportWorkspace | null;
  dataMatchesFilters?: boolean;
  error: string | null;
  filters: QualityReportFilters;
  loading: boolean;
  loadingMore: boolean;
  collectionStep?: number;
  onFiltersChange: (filters: QualityReportFilters) => void;
  onLoadMoreCollections?: () => void;
  onPageChange?: (page: number) => void;
  onRetry?: () => void;
  onSelect: (id: string) => void;
  remuxAdvice?: RemuxAdvicePayload | null;
  selectedId: string | null;
  intelligence?: IntelligenceState;
  activity?: QualityActivity | null;
  /** Live workflow counts differ from the filters in the last quality report. */
  decisionCount?: number | null;
  /** The live decisions behind that count, for the split under it. */
  liveDecisions?: Partial<Record<MediaDecisionCode, number>>;
  analysisCount?: number | null;
  focusDecisions?: boolean;
  sectionRequest?: number;
  onOpenProcessing?: (reportItemIds?: string[]) => void;
  /** Reads the signal again right after a confirmed source search. */
  onMutated?: () => void;
}) {
  const { data, filters } = props;
  const intelligence = props.intelligence ?? EMPTY_INTELLIGENCE;
  // Arriving with a chosen report opens the file list with that dossier, as the former file view did.
  const [mode, setMode] = useState<QualityMode>(() => props.selectedId ? "all" : filters.playback && filters.playback !== "all" ? "playback" : "collections");
  const [pilotItems, setPilotItems] = useState<Map<string, PilotItem>>(new Map());
  const [followupsOpen, setFollowupsOpen] = useState(false);
  const [remuxOpen, setRemuxOpen] = useState(false);
  // Hybride v3: "Per titel" opens on the scannable list; the shelf and posters stay one click away.
  const [collectionLayout, setCollectionLayout] = useState<"shelf" | "list" | "posters">("list");
  // The reason whose titles stand on the shelf; null follows the chosen title, else the most urgent reason.
  const [reason, setReason] = useState<CollectionUrgency | null>(null);
  // Phones only (CSS): every filter but the decision tabs and the search sits behind one button.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  // A file or collection chosen by the operator fills the block under the list, never the default first file.
  const [drawerOpen, setDrawerOpen] = useState(() => props.selectedId !== null || filters.collection !== null);
  // Filters for which only the chosen title differs from the loaded ones: the title list itself is still valid.
  const [collectionOnlyChange, setCollectionOnlyChange] = useState<string | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const blockRef = useRef<HTMLElement>(null);
  const decisionHeading = useRef<HTMLParagraphElement>(null);
  const closing = useRef(false);
  // A decision tag or a part of the split: the same filters and view as the matching chip above the list.
  const filterOnDecision = (tag: Pick<DecisionTag, "code" | "label">) => {
    const next = decisionFilter(filters, tag);
    props.onFiltersChange(next.filters);
    setMode(next.mode);
  };
  const split = decisionSplit(props.liveDecisions, props.decisionCount);
  /**
   * Empties the block and puts the focus back on the chosen spine, or else on what opened the dossier. When that is
   * gone (another view replaced it) the focus goes to the block itself, then to the count above: never to the body.
   */
  const closeBlock = useCallback(() => {
    const spine = rootRef.current?.querySelector<HTMLElement>('.ds-spine[aria-pressed="true"]');
    const target = [spine, triggerRef.current, blockRef.current, decisionHeading.current].find((element) => element?.isConnected);
    setDrawerOpen(false);
    target?.focus();
    closing.current = true;
  }, []);
  // An empty list keeps no empty block: when the block went away with the focus in it, the focus goes to the count.
  useEffect(() => {
    if (!closing.current) return;
    closing.current = false;
    if (document.activeElement === null || document.activeElement === document.body) decisionHeading.current?.focus();
  });
  useEffect(() => {
    setDrawerOpen(props.selectedId !== null || filters.collection !== null);
    // A chosen title brings its own reason onto the shelf, so its spine always stands there, chosen.
    if (filters.collection !== null) setReason(null);
  }, [props.selectedId, filters.collection]);
  useEffect(() => {
    if (!props.focusDecisions) return;
    setMode("collections");
    setDrawerOpen(false);
    decisionHeading.current?.focus();
  }, [props.focusDecisions, props.sectionRequest]);
  const filtersKey = JSON.stringify(filters);
  useEffect(() => {
    setCollectionOnlyChange((pending) => (pending !== null && pending !== filtersKey ? null : pending));
  }, [filtersKey]);
  // A URL entry is applied once; ordinary filter changes must not override an operator's view.
  useEffect(() => {
    if (!props.selectedId && new URLSearchParams(window.location.search).get("view") === "playback") {
      props.onFiltersChange({ ...filters, playback: "dolby-vision-only", search: "", mediaKind: "all", workflow: "all", decision: "all", codec: "all", hdr: "all", deep: "all", sourceReason: "all", av1Health: "all", evidence: "all", minPriority: 0, collection: null, sort: "name", direction: "asc" });
      setMode("playback");
    }
  }, []);
  const sourceView = mode === "collections" || mode === "all";
  const filesMatch = props.dataMatchesFilters !== false;
  // The backend builds the titles without the chosen title, so they stay valid while only that changes.
  const listMatches = filesMatch || (mode === "collections" && collectionOnlyChange === filtersKey);
  // The block under the list holds the dossier of what the operator chose (or why it did not load).
  const blockOpen = drawerOpen && sourceView && (props.selectedId !== null || filters.collection !== null)
    && (listMatches || Boolean(props.error));
  // A field on the page keeps its own Escape (the search clears itself); inside the block Escape lets go.
  useEscapeClose(blockOpen, closeBlock, blockRef);
  const retry = props.onRetry ? <button className="ds-button" onClick={props.onRetry} type="button">Opnieuw</button> : null;
  if (props.error && !data) {
    return <section className="kw"><div className="kw-error" role="alert"><strong>Kwaliteitsrapport niet beschikbaar</strong><p>{props.error}</p>{retry}</div></section>;
  }
  if (props.loading && !data) {
    // A quiet version of the page: the heading area and an empty shelf with a few ghost spines on its base line, so
    // nothing jumps when the titles arrive. One status message; the shapes are decoration.
    return <section aria-busy="true" className="kw kw--loading">
      <Skeleton label="Kwaliteitsrapport laden…" lines={2} />
      <ShelfGhost />
    </section>;
  }
  if (data && !data.available) {
    return (
      <section className="kw">
        <EmptyState title="Er is nog geen bibliotheekscan uitgevoerd">Voer eerst de meegeleverde alleen-lezen audit uit. Een codec geeft nooit automatisch toestemming voor conversie; VMAF/XPSNR hoort bij de controle na de encode. Wordt een bestaand rapport nog ingelezen, dan verschijnt het hier vanzelf: deze pagina vraagt het automatisch opnieuw op.</EmptyState>
        <code className="kw-command">powershell -File tools/library-quality-auditor/run-library-audit.ps1 -Mode quick</code>
      </section>
    );
  }

  const selected = props.selectedId
    ? data?.items.find((item) => item.id === props.selectedId)
      ?? (data?.selectedItem?.id === props.selectedId ? data.selectedItem : null)
    : data?.selectedItem ?? data?.items[0] ?? null;
  const items = data?.items ?? [];
  const currentPage = data?.page.limit ? Math.floor(data.page.offset / data.page.limit) : 0;
  const pageCount = data?.page.limit ? Math.max(1, Math.ceil(data.page.total / data.page.limit)) : 1;
  const rangeStart = (data?.page.returned ?? 0) > 0 ? (data?.page.offset ?? 0) + 1 : 0;
  const rangeEnd = (data?.page.offset ?? 0) + (data?.page.returned ?? 0);
  const activity = props.activity;
  const activityCount = (activity?.total ?? 0) > 0
    ? `${activity?.completed ?? 0} van ${activity?.total ?? 0}`
    : data?.summary.total
      ? `Laatste scan · ${formatCount(data.summary.total)} bestanden`
      : "Nog geen scanresultaat";
  const activeWorkflow = filters.workflow;
  const workflowMeta = activeWorkflow === "all"
    ? { eyebrow: "Bibliotheek", label: "Alle kwaliteitsbeslissingen", description: "Bekijk bronadvies, AV1-verwerking en behouden bestanden samen. Open een bestand voor het meetbewijs en de volgende stap." }
    : WORKFLOW_META[activeWorkflow];
  const activeFilters = [
    filters.search ? { label: `Zoeken: ${filters.search}`, clear: { search: "" } } : null,
    filters.mediaKind !== "all" ? { label: filters.mediaKind === "movies" ? "Films" : "Series", clear: { mediaKind: "all" as const } } : null,
    filters.codec !== "all" ? { label: `Codec: ${formatCodec(filters.codec)}`, clear: { codec: "all" } } : null,
    filters.hdr !== "all" ? { label: `Beeld: ${filters.hdr}`, clear: { hdr: "all" } } : null,
    filters.decision !== "all" ? { label: DECISION_FILTER_META[filters.decision].label, clear: { decision: "all" as const } } : null,
    filters.playback && filters.playback !== "all" ? { label: `Afspelen: ${PLAYBACK_OPTIONS.find(item => item.id === filters.playback)?.label ?? filters.playback}`, clear: { playback: "all" as const } } : null,
    filters.sourceReason && filters.sourceReason !== "all" ? { label: `Bronreden: ${filters.sourceReason}`, clear: { sourceReason: "all" } } : null,
    filters.evidence !== "all" ? { label: EVIDENCE_META[filters.evidence].label, clear: { evidence: "all" as const } } : null,
    filters.av1Health !== "all" ? { label: filters.av1Health === "not-av1" ? "Geen AV1" : AV1_HEALTH_META[filters.av1Health].label, clear: { av1Health: "all" as const } } : null,
    filters.deep !== "all" ? { label: `Meting: ${filters.deep}`, clear: { deep: "all" as const } } : null,
    filters.minPriority > 0 ? { label: `Risico vanaf ${filters.minPriority}`, clear: { minPriority: 0 } } : null,
  ].filter((item) => item !== null);
  // The search stays visible on a phone, so it does not count on the Filters button; the AI reports use no filters.
  const foldedCount = mode === "reports" ? 0 : activeFilters.filter((item) => !("search" in item.clear)).length;
  const filtersControls = [`${filtersId}-views`, sourceView ? `${filtersId}-quick` : null, `${filtersId}-media`, mode !== "reports" ? `${filtersId}-tools` : null, mode !== "reports" && activeFilters.length > 0 ? `${filtersId}-active` : null].filter((part) => part !== null).join(" ");
  const sourcePatterns = Object.entries(items.reduce<Record<string, QualityAuditItem[]>>((groups, item) => {
    const key = item.sourceTier || "Bron onbekend";
    groups[key] = [...(groups[key] ?? []), item];
    return groups;
  }, {})).sort((left, right) => right[1].length - left[1].length);
  const reportCollections = data?.collections ?? [];
  const activeCollection = reportCollections.find((collection) => collection.id === filters.collection) ?? null;
  const collectionGroups = getCollectionGroups(reportCollections, filters.playback, data?.collectionPage.groups);
  const selectedPilotItems = [...pilotItems.values()];
  const scanEmpty = (data?.summary.total ?? 0) === 0;
  const av1HealthTotal = Object.entries(data?.summary.av1Health ?? {}).reduce((total, [status, count]) => status === "not-av1" ? total : total + count, 0);
  const quickAll = filters.workflow === "replace" && filters.decision === "all" && filters.sourceReason === "all";
  // Without reason counts in the scan the number is unknown, which is not the same as zero.
  const dolbyVisionOnlyCount = data?.summary.sourceReasons ? data.summary.sourceReasons.find((reason) => reason.code === "playback-dolby-vision-only")?.count ?? 0 : null;
  // A chosen title can fall outside the loaded titles after sorting or searching; it stays named and clearable.
  const chosenCollectionFile = filesMatch && selected?.collectionId === filters.collection ? selected : null;
  const activeTitle = filters.collection === null ? null : {
    subtitle: activeCollection?.subtitle ?? chosenCollectionFile?.collectionSubtitle ?? "",
    title: activeCollection?.title ?? chosenCollectionFile?.collectionTitle ?? "Gekozen titel",
  };
  function rememberTrigger() {
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  function selectPlayback(playback: QualityReportFilters["playback"]) {
    props.onFiltersChange({ ...filters, playback, search: "", mediaKind: "all", workflow: "all", decision: "all", codec: "all", hdr: "all", deep: "all", sourceReason: "all", av1Health: "all", evidence: "all", minPriority: 0, collection: null, sort: "name", direction: "asc" });
    setMode("playback");
  }
  function changeMode(nextMode: QualityMode) {
    if (nextMode === "playback") { selectPlayback("dolby-vision-only"); return; }
    setMode(nextMode);
    if (nextMode === "reports") void intelligence.loadReports();
    if (nextMode === "health") {
      props.onFiltersChange({ ...filters, search: "", mediaKind: "all", hdr: "all", deep: "all", playback: "all", codec: "av1", workflow: "all", decision: "all", sourceReason: "all", av1Health: "all", evidence: "all", collection: null, minPriority: 0 });
    } else if (filters.av1Health !== "all" || mode === "playback" || (filters.playback && filters.playback !== "all")) {
      props.onFiltersChange({ ...filters, playback: "all", av1Health: "all", collection: null });
    }
  }
  /** Chooses a title (or none): the same filter change as before, with the title list kept in place. */
  function changeCollection(collectionId: string | null) {
    const next = { ...filters, collection: collectionId };
    if (listMatches && mode === "collections") setCollectionOnlyChange(JSON.stringify(next));
    props.onFiltersChange(next);
  }
  function openCollection(collection: QualityCollection) {
    rememberTrigger();
    changeCollection(collection.id);
    setDrawerOpen(true);
  }
  /** Shows one file: in the list of files, with its dossier beside it or in the drawer. */
  function openFile(id: string) {
    rememberTrigger();
    props.onSelect(id);
    setMode("all");
    setDrawerOpen(true);
  }
  function addPilotItems(additions: PilotItem[]) {
    setPilotItems((current) => {
      const next = new Map(current);
      for (const item of additions) {
        if (next.size >= 10) break;
        next.set(item.id, item);
      }
      return next;
    });
  }
  function togglePilotItem(item: PilotItem) {
    setPilotItems((current) => {
      const next = new Map(current);
      if (next.has(item.id)) next.delete(item.id);
      else if (next.size < 10) next.set(item.id, item);
      return next;
    });
  }

  const picker = mode === "collections" && filters.collection !== null && (items.length > 1 || pageCount > 1) ? (
    <div className="kw-pick">
      <label className="kw-field"><span>Bestand in deze titel ({formatCount(data?.page.total ?? items.length)})</span><select onChange={(event) => props.onSelect(event.target.value)} value={selected?.id ?? ""}>
        {selected && !items.some((item) => item.id === selected.id) ? <option value={selected.id}>{titleWithEpisode(selected.collectionTitle, selected.path)} · {selected.decision.label}</option> : null}
        {items.map((item) => <option key={item.id} value={item.id}>{titleWithEpisode(item.collectionTitle, item.path)} · {item.decision.label} · {formatCodec(item.codec)}</option>)}
      </select></label>
      {pageCount > 1 ? <div className="kw-pager"><button aria-label="Vorige bestanden van deze titel" className="ds-button" disabled={currentPage === 0} onClick={() => props.onPageChange?.(currentPage - 1)} type="button">Vorige</button><span>Pagina {currentPage + 1} van {formatCount(pageCount)}</span><button aria-label="Volgende bestanden van deze titel" className="ds-button" disabled={!data?.page.hasMore} onClick={() => props.onPageChange?.(currentPage + 1)} type="button">Volgende</button></div> : null}
    </div>
  ) : null;
  // A failed load must not read as loading forever. The alert above the list already announces the error once.
  const dossierError = props.error && !filesMatch ? <div className="kw-side__error">
    <p>Dossier laden mislukt: {props.error}. Er is nog geen dossier voor deze keuze geladen.</p>
    {retry}
  </div> : null;
  const dossier = !filesMatch
    ? (listMatches ? dossierError ?? <p className="kw-side__status" role="status">Dossier van deze titel laden…</p> : null)
    : <>
      {picker}
      <QualityDetail key={selected?.id ?? "empty"} headingId={DOSSIER_HEADING_ID} intelligence={intelligence} item={selected} onMutated={props.onMutated} onTogglePilot={selected?.decision.code === "ready-for-av1" ? togglePilotItem : undefined} pilotSelected={selected ? pilotItems.has(selected.id) : false} />
    </>;
  // A row is only marked as pressed when the operator chose it; the first file shown by default marks nothing.
  const selectedCollectionId = filters.collection;
  const selectedFileId = props.selectedId;
  // De plank: the shelf shows the titles of one reason; a spine stands chosen only while the block shows its title.
  const onShelf = mode === "collections" && collectionLayout === "shelf";
  const shelfGroup = collectionGroups.find((group) => group.urgency === reason)
    ?? collectionGroups.find((group) => group.collections.some((collection) => collection.id === filters.collection))
    ?? collectionGroups[0] ?? null;
  // An empty shelf is "no open decisions" only when the scan counts no source advice, the live count is a known zero
  // and nothing narrows the selection. With the live count unknown (or not zero) it makes no claim; a narrowed
  // selection says nothing about the rest; an empty scan is not "in orde".
  const unnarrowed = activeFilters.length === 0 && filters.workflow === "replace" && filters.decision === "all" && (filters.sourceReason ?? "all") === "all";
  const scanHasNoAdvice = !scanEmpty && (data?.summary.workflows.replace ?? 0) === 0;
  const noTitles = scanEmpty
    ? <EmptyState title="De laatste scan bevat geen beoordeelde bestanden">Er is dus nog niets beoordeeld; dat is niet hetzelfde als in orde. Bekijk de auditstatus onderaan deze pagina.</EmptyState>
    : onShelf && unnarrowed && scanHasNoAdvice
      ? props.decisionCount === 0
        ? <EmptyState title="Geen open beslissingen">Nieuwe bronnen worden vanzelf beoordeeld. Alleen wat jouw keuze nodig heeft, komt op deze plank.</EmptyState>
        : <EmptyState title="Niets op deze plank">De laatste scan telt geen bronadvies. {props.decisionCount == null ? "Het live aantal open beslissingen is onbekend." : "De open beslissingen van de live beoordeling staan nog niet in deze scan."}</EmptyState>
      : <EmptyState title="Geen titels voor deze filters">Geen collecties voor deze selectie. Pas de werkstroom of filters aan; dit zegt niets over bestanden buiten deze selectie.</EmptyState>;
  const loadMoreTitles = data?.collectionPage.hasMore ? <footer className="kw-list__foot"><span>{formatCount(data.collectionPage.returned)} van {formatCount(data.collectionPage.total)} zichtbaar</span><button className="ds-button" disabled={props.loadingMore} onClick={props.onLoadMoreCollections} type="button">{props.loadingMore ? "Meer titels laden…" : `Toon volgende ${formatCount(Math.min(props.collectionStep ?? 24, data.collectionPage.total - data.collectionPage.returned))} titels`}</button></footer> : null;
  function chooseSpine(collection: QualityCollection | null) {
    // Letting go only empties an open block; with nothing open the focus stays where it is.
    if (collection === null) { if (blockOpen) closeBlock(); }
    else if (collection.id === filters.collection) setDrawerOpen(true);
    else openCollection(collection);
  }
  function chooseReason(urgency: CollectionUrgency) {
    if (urgency !== shelfGroup?.urgency) setDrawerOpen(false);
    setReason(urgency);
  }
  const block = blockOpen || (listMatches && (mode === "collections" ? reportCollections.length > 0 : items.length > 0)) ? (
    // The fixed block under the list: empty it stays in the flow; with something chosen it stays in view.
    <section aria-label="Dossier" className={blockOpen ? "kw-block kw-block--open" : "kw-block"} ref={blockRef} tabIndex={-1}>
      {blockOpen ? <>
        <div className="kw-block__top">
          <button aria-keyshortcuts="Escape" className="ds-button" onClick={closeBlock} title="Sluiten (Esc)" type="button">Sluiten</button>
        </div>
        {dossier ?? dossierError ?? <p role="status">Bestanden voor deze selectie zijn nog niet geladen.</p>}
      </> : <p className="kw-block__empty">{onShelf ? "Kies een titel op de plank voor het dossier." : mode === "collections" ? "Kies een titel voor het dossier." : "Kies een bestand voor het dossier."}</p>}
    </section>
  ) : null;

  return (
    <div className="kw" ref={rootRef}>
      <h2 className="ds-visually-hidden">Kwaliteitsstudio</h2>
      <div className="kw-decisions ds-reveal-host">
        <p ref={decisionHeading} tabIndex={-1}>
          {props.decisionCount === 0 ? "Geen open beslissingen" : props.decisionCount === 1 ? "1 open beslissing"
            : `${props.decisionCount == null ? "—" : formatCount(props.decisionCount)} open beslissingen`}
          <span className="ds-reveal-row"> · {props.analysisCount == null ? "—" : formatCount(props.analysisCount)} in analyse</span>
        </p>
        {split.length > 0 ? <span className="kw-split">{split.map((part, index) => <Fragment key={part.code}>{index > 0 ? " · " : null}<button onClick={() => filterOnDecision({ code: part.code, label: "" })} title="Alleen titels met deze beslissing" type="button">{formatCount(part.count)} {part.text}</button></Fragment>)}</span> : null}
        {props.focusDecisions && sourceView ? <span>De teller volgt de live beoordeling. De groepen hieronder tonen bronadviezen uit de laatste scan.</span> : null}
      </div>
      {/* One filter row (Afwerking slice 3). Wider than a phone the `kw-filters__views` and `kw-filters__more` wrappers
          give their controls to the row (`display: contents`). On a phone the section and view switches and the
          decision tabs keep their own scrolling line and the search stays in view; the media type, sorting, Meer
          filters, the active filters and the reset fold behind one Filters button. */}
      <section className={filtersOpen ? "kw-filters kw-filters--open" : "kw-filters"} aria-label="Kwaliteitsfilters">
        <div className="kw-filters__row">
          <div className="kw-filters__views" id={`${filtersId}-views`}>
            <nav className="kw-seg" aria-label="Kwaliteitsonderdelen">
              <button aria-label="Afspelen op mijn apparaten" aria-pressed={mode === "playback"} onClick={() => changeMode("playback")} type="button">Afspelen</button>
              <button aria-label="Bronkwaliteit" aria-pressed={sourceView} onClick={() => { props.onFiltersChange({ ...filters, search: "", mediaKind: "all", codec: "all", hdr: "all", deep: "all", minPriority: 0, workflow: "replace", decision: "all", playback: "all", av1Health: "all", evidence: "all", sourceReason: "all", collection: null, sort: "priority", direction: "desc" }); setMode("collections"); }} type="button">Bronkwaliteit</button>
              <button aria-label="AV1-verificatie" aria-pressed={mode === "health"} onClick={() => changeMode("health")} type="button">AV1-verificatie</button>
            </nav>
            {sourceView ? <nav className="kw-seg" aria-label="Kies een kwaliteitsweergave">
              {([{ id: "collections", label: "Per titel" }, { id: "all", label: "Alle bestanden" }] as const).map((item) => <button aria-current={mode === item.id ? "page" : undefined} key={item.id} onClick={() => changeMode(item.id)} type="button">{item.label}</button>)}
            </nav> : null}
          </div>
          <div className="kw-filters__more" id={`${filtersId}-media`}>
            <nav className="kw-seg" aria-label="Filter op soort media">
              {([{ id: "all", label: "Alles" }, { id: "series", label: "Series" }, { id: "movies", label: "Films" }] as const).map((item) => <button aria-pressed={filters.mediaKind === item.id} key={item.id} onClick={() => { props.onFiltersChange({ ...filters, mediaKind: item.id, collection: null }); if (mode === "reports") setMode("collections"); }} type="button">{item.label}</button>)}
            </nav>
          </div>
          {sourceView ? (
            <div className="kw-chips" id={`${filtersId}-quick`} role="group" aria-label="Snel filteren op bronactie">
              <button aria-pressed={quickAll} className="kw-chip" onClick={() => { props.onFiltersChange({ ...filters, workflow: "replace", decision: "all", sourceReason: "all", collection: null }); setMode("collections"); }} type="button">
                Alle bronadviezen ({formatCount(data?.summary.workflows.replace ?? 0)})
              </button>
              <button aria-pressed={filters.decision === "replace-source"} className="kw-chip" onClick={() => { props.onFiltersChange({ ...filters, workflow: "replace", decision: "replace-source", sourceReason: "all", collection: null }); setMode("collections"); }} type="button">
                Vervangen verplicht ({formatCount(data?.summary.decisions["replace-source"] ?? 0)})
              </button>
              <button aria-pressed={filters.sourceReason === "playback-dolby-vision-only"} className="kw-chip" onClick={() => { props.onFiltersChange({ ...filters, sourceReason: "playback-dolby-vision-only", workflow: "all", decision: "all", collection: null }); setMode("all"); }} type="button">
                Dolby Vision zonder HDR10{dolbyVisionOnlyCount === null ? "" : ` (${formatCount(dolbyVisionOnlyCount)})`}
              </button>
              <button aria-pressed={filters.decision === "source-upgrade-optional"} className="kw-chip" onClick={() => { props.onFiltersChange({ ...filters, workflow: "replace", decision: "source-upgrade-optional", sourceReason: "all", collection: null }); setMode("collections"); }} type="button">
                Upgrade optioneel ({formatCount(data?.summary.decisions["source-upgrade-optional"] ?? 0)})
              </button>
            </div>
          ) : null}
          <button
            aria-controls={filtersControls}
            aria-expanded={filtersOpen}
            aria-label={foldedCount > 0 ? `Filters, ${formatCount(foldedCount)} actief` : "Filters"}
            className="kw-chip kw-filters__toggle"
            onClick={() => setFiltersOpen((current) => !current)}
            type="button"
          >
            Filters
            {foldedCount > 0 ? <span aria-hidden="true" className="kw-filters__count">{formatCount(foldedCount)}</span> : null}
          </button>
          {mode !== "reports" ? <>
            <label className="kw-field kw-field--search"><span className="ds-visually-hidden">Zoeken</span><Icon icon={Search} /><input value={filters.search} onChange={(event) => props.onFiltersChange({ ...filters, search: event.target.value })} placeholder="Zoek titel, bestand of reden" /></label>
            <div className="kw-filters__more" id={`${filtersId}-tools`}>
              <label className="kw-field"><span className="ds-visually-hidden">Sorteren</span><select value={`${filters.sort}:${filters.direction}`} onChange={(event) => { const [sort, direction] = event.target.value.split(":"); props.onFiltersChange({ ...filters, sort: sort as QualityReportFilters["sort"], direction: direction as QualityReportFilters["direction"] }); }}><option value="priority:desc">Meeste aandacht eerst</option><option value="priority:asc">Minste aandacht eerst</option><option value="files:desc">Meeste bestanden eerst</option><option value="quality:asc">Laagste kwaliteit eerst</option><option value="quality:desc">Hoogste kwaliteit eerst</option><option value="name:asc">Naam A–Z</option><option value="name:desc">Naam Z–A</option><option value="size:desc">Grootste totaal eerst</option><option value="size:asc">Kleinste totaal eerst</option></select></label>
              <details className="kw-more"><summary>Meer filters</summary><div className="kw-more__body"><label><span>Status</span><select value={filters.decision} onChange={(event) => { const decision = event.target.value as QualityReportFilters["decision"]; const workflow = decision === "all" ? filters.workflow : DECISION_FILTER_META[decision].workflow; props.onFiltersChange({ ...filters, decision, workflow, collection: null }); }}><option value="all">Alle statussen</option>{DECISION_ORDER.map((code) => <option key={code} value={code}>{DECISION_FILTER_META[code].label}</option>)}</select></label><label><span>Bronactie</span><select value={filters.workflow} onChange={(event) => { props.onFiltersChange({ ...filters, workflow: event.target.value as QualityReportFilters["workflow"], decision: "all", sourceReason: "all", playback: "all", av1Health: "all", evidence: "all", minPriority: 0, collection: null }); setMode("collections"); }}><option value="all">Alle kwaliteitsbeslissingen ({formatCount(data?.summary.total ?? 0)})</option>{(Object.entries(WORKFLOW_META) as Array<[QualityWorkflowLane, (typeof WORKFLOW_META)[QualityWorkflowLane]]>).map(([id, item]) => <option value={id} key={id}>{item.label} ({formatCount(data?.summary.workflows[id] ?? 0)})</option>)}</select></label><p className="kw-more__why">{workflowMeta.description}</p><label><span>Codec</span><select value={filters.codec} onChange={(event) => props.onFiltersChange({ ...filters, codec: event.target.value })}><option value="all">Alle codecs</option><option value="av1">AV1</option><option value="hevc">HEVC</option><option value="h264">H.264</option></select></label><label><span>Beeldtype</span><select value={filters.hdr} onChange={(event) => props.onFiltersChange({ ...filters, hdr: event.target.value })}><option value="all">SDR en HDR</option><option value="SDR">SDR</option><option value="HDR10">HDR10</option><option value="Dolby Vision">Dolby Vision</option></select></label></div></details>
            </div>
          </> : null}
        </div>
        {mode !== "reports" && activeFilters.length > 0 ? <div className="kw-chips kw-chips--active" id={`${filtersId}-active`} role="group" aria-label="Actieve kwaliteitsfilters">{activeFilters.map((item) => <button aria-label={`${item.label} verwijderen`} className="kw-chip" key={item.label} onClick={() => props.onFiltersChange({ ...filters, ...item.clear, collection: null })} type="button">{item.label} <span aria-hidden="true">×</span></button>)}<button className="kw-chip kw-chip--reset" onClick={() => props.onFiltersChange({ ...filters, search: "", mediaKind: "all", codec: "all", hdr: "all", decision: "all", sourceReason: "all", playback: "all", evidence: "all", av1Health: "all", deep: "all", minPriority: 0, collection: null })} type="button">Filters wissen</button></div> : null}
      </section>
      {props.error ? <div className="kw-error" role="alert">
        <strong>Het kwaliteitsrapport kon niet worden vernieuwd</strong>
        <p>Verversen mislukt: {props.error}. De gegevens hieronder komen uit de laatst geladen scan van {formatDateTime(data?.generatedAt ?? null)} en kunnen verouderd zijn.</p>
        {retry}
      </div> : null}
      {activeWorkflow === "keep" && mode !== "health" && mode !== "reports" ? <section className="quality-evidence-facets" aria-label="Bewijsniveau optimaal behouden">
        <header><div><p className="panel__meta">Bewijshistoriek</p><h3>Hoe zeker is “optimaal behouden”?</h3></div><button disabled={filters.evidence === "all"} onClick={() => props.onFiltersChange({ ...filters, evidence: "all", collection: null })} type="button">Toon alles</button></header>
        <div>{EVIDENCE_ORDER.map((kind) => { const meta = EVIDENCE_META[kind]; return <button aria-pressed={filters.evidence === kind} className={`quality-evidence-facet quality-evidence-facet--${meta.tone}`} key={kind} onClick={() => { props.onFiltersChange({ ...filters, evidence: filters.evidence === kind ? "all" : kind, collection: null }); setMode("all"); }} type="button"><span><strong>{meta.label}</strong><small>{meta.short}</small></span><b>{formatCount(data?.summary.evidence[kind] ?? 0)}</b></button>; })}</div>
      </section> : null}
      {mode === "playback" ? <section className="playback-overview" aria-label="Afspelcompatibiliteit">
        <header><div><p className="panel__meta">Jouw apparaten</p><h2 aria-label="HDR10 en HDR10+ · zonder Dolby Vision">Afspeelcompatibiliteit</h2></div></header>
        <div className="playback-overview__categories">{PLAYBACK_OPTIONS.map(option => <button key={option.id} type="button" aria-label={`${option.label} · ${data?.summary.playback ? formatCount(data.summary.playback[option.id]) : "telling onbekend"}`} aria-pressed={filters.playback === option.id} onClick={() => selectPlayback(option.id)}><strong>{option.label}</strong><b>{data?.summary.playback ? formatCount(data.summary.playback[option.id]) : "—"}</b><small>{option.description}</small></button>)}</div>
        <label className="playback-overview__category-select"><span>Categorie</span><select aria-label="Filter op afspeelcompatibiliteit" value={filters.playback ?? "all"} onChange={(event) => selectPlayback(event.target.value as QualityReportFilters["playback"])}>
          <option value="all">Alle categorieën</option>{PLAYBACK_OPTIONS.map(option => <option key={option.id} value={option.id}>{option.label} · {data?.summary.playback ? formatCount(data.summary.playback[option.id]) : "telling onbekend"}</option>)}
        </select></label>
        {/* The alert above this view already announces the error; this line only repeats it in place. */}
        {props.error ? <p>Verversen mislukt: {props.error}. De eerder geladen scan blijft zichtbaar.</p> : null}
        {props.dataMatchesFilters === false ? <p role="status">Bestanden voor deze selectie zijn nog niet geladen. De vorige lijst wordt verborgen totdat deze filters succesvol zijn opgehaald.</p> : null}
        <div className="playback-overview__list">{(props.dataMatchesFilters === false ? [] : data?.items ?? []).map(item => <article className="playback-overview__entry" key={item.id}><button className="playback-overview__file" type="button" onClick={() => openFile(item.id)}><span><strong>{item.name}</strong></span><span><strong>{item.playbackCompatibility?.label ?? "Afspelen nog niet beoordeeld"}</strong><small>{item.playbackCompatibility?.summary ?? "Geen profielbewijs: compatibiliteit onbekend. Een nieuwe profielanalyse is nodig."}</small></span></button><details><summary>Profiel en bestand</summary><p>{item.path}</p><p>Profiel {item.playbackCompatibility?.profile ?? "onbekend"} · compatibiliteits-ID {item.playbackCompatibility?.compatibilityId ?? "onbekend"} · HDR10-basislaag {item.playbackCompatibility?.baseLayerPresent === 1 ? "bevestigd" : item.playbackCompatibility?.baseLayerPresent === 0 ? "afwezig" : "onbekend"} · {formatCodec(item.codec)} · {formatBytes(item.sizeBytes)}</p></details></article>)}</div>
        <details className="playback-overview__more"><summary>Profielbewijs, scan en uitleg</summary>
          <p>Vervang alleen bestanden met bewezen Dolby Vision zonder HDR10-fallback. Een Dolby Vision-label alleen is geen reden om een bestand te vervangen.</p>
          <p className="playback-overview__coverage">{data?.summary.playback ? `${formatCount(data.summary.playback["not-assessed"])} bestanden missen de profielanalyse. Deze zijn niet als compatibel beoordeeld.` : "Profieldekking nog niet beschikbaar. Een ontbrekende telling betekent niet dat alle bestanden compatibel zijn."} Alle aantallen komen uit de volledige laatste bibliotheekscan, niet alleen deze pagina. Laatste scan: {formatDateTime(data?.generatedAt ?? null)} ({evidenceAge(data?.generatedAt)}).</p>
          {filters.playback === "review" || filters.playback === "not-assessed" ? <p className="quality-evidence-note"><strong>Benodigd bewijs:</strong> een nieuwe profielanalyse met Dolby Vision-profiel, compatibiliteits-ID en bevestigde basislaag (HDR10). Bij een fallbackgeval moeten profiel en basislaag opnieuw uit de mediastream zijn gemeten; bij ontbrekende metadata is de compatibiliteit onbekend. Open een bestand voor de aanwezige en ontbrekende velden. Onzeker betekent nog niet dat vervanging nodig is.</p> : null}
          <p>Zoek bij vervanging een HDR10-, HDR10+- of SDR-release. Alleen Dolby Vision-metadata verwijderen herstelt een Dolby Vision-only bestand niet.</p>
        </details>
        {props.dataMatchesFilters !== false && data?.items.length === 0 ? <p>Geen bestanden in deze selectie van de laatste scan. Controleer ook “Nog niet beoordeeld” voordat je de bibliotheek als compatibel beschouwt.</p> : null}
        <footer className="quality-pagination"><button disabled={currentPage === 0 || props.loading || props.dataMatchesFilters === false} onClick={() => props.onPageChange?.(currentPage - 1)} type="button">Vorige</button><span>{props.dataMatchesFilters === false ? "Selectie laden…" : `${rangeStart}–${rangeEnd} van ${formatCount(data?.page.total ?? 0)} bestanden · pagina ${currentPage + 1} van ${formatCount(pageCount)}`}</span><button disabled={!data?.page.hasMore || props.loading || props.dataMatchesFilters === false} onClick={() => props.onPageChange?.(currentPage + 1)} type="button">Volgende</button></footer>
      </section> : null}

      {activeTitle ? <section className="kw-active" aria-label="Actieve collectie"><p><span>Actieve collectie</span> <strong>{activeTitle.title}</strong> <small>{[activeTitle.subtitle, filesMatch ? `${formatCount(data?.page.total ?? 0)} bestanden in deze werkstroom` : ""].filter((part) => part !== "").join(" · ")}</small></p><button className="ds-button" onClick={() => { changeCollection(null); setMode("collections"); }} type="button">Toon alle collecties</button></section> : null}

      {activeWorkflow === "convert" ? <details className={`quality-pilot-builder ${pilotItems.size > 0 ? "quality-pilot-builder--active" : ""}`} open={pilotItems.size > 0}><summary><span><strong>Handmatige pilot</strong><small>Optioneel — automatische verwerking is de standaard</small></span><b>{pilotItems.size}/10</b></summary><aside>
        <div className="quality-pilot-builder__intro"><span>Veilige pilot</span><strong>{pilotItems.size}/10 gekozen</strong><small>Kies verschillende codecs, HDR-types en bronsoorten. De echte Tdarr-poort controleert ieder bestand opnieuw.</small></div>
        <div className="quality-pilot-builder__items">{selectedPilotItems.length > 0 ? selectedPilotItems.map((item) => <button key={item.id} onClick={() => togglePilotItem(item)} title={`Verwijder ${item.name}`} type="button"><span>{formatCodec(item.codec)} · {item.hdrType}</span><strong>{item.name}</strong><b aria-hidden="true">×</b></button>) : <p>Gebruik <strong>Voeg staal toe</strong> bij enkele collecties, of voeg één bestand toe vanuit het dossier van dat bestand.</p>}</div>
        <div className="quality-pilot-builder__actions"><button disabled={pilotItems.size === 0} onClick={() => setPilotItems(new Map())} type="button">Wissen</button><button disabled={pilotItems.size === 0 || !props.onOpenProcessing} onClick={() => props.onOpenProcessing?.([...pilotItems.keys()])} type="button">Controleer in Verwerking <span aria-hidden="true">→</span></button></div>
      </aside></details> : null}

      {!filesMatch && mode === "health" ? <p role="status">Bestanden voor deze selectie zijn nog niet geladen. De vorige lijst blijft verborgen totdat deze filters succesvol zijn opgehaald.</p> : null}
      {sourceView ? <div className="kw-cols kw-cols--single">
        <section className="kw-list ds-section" aria-labelledby="kw-list-title">
          {/* One visible line (the count); how groups and order work sits behind "Uitleg" (Afwerking slice 3). */}
          <div className="kw-toolbar">
          <SectionHeader
            actions={mode === "collections" ? <div className="kw-seg" role="group" aria-label="Titelweergave"><button type="button" aria-pressed={collectionLayout === "shelf"} onClick={() => setCollectionLayout("shelf")}>Plank</button><button type="button" aria-label="Compacte lijst" aria-pressed={collectionLayout === "list"} onClick={() => setCollectionLayout("list")}>Lijst</button><button type="button" aria-pressed={collectionLayout === "posters"} onClick={() => setCollectionLayout("posters")}>Posters</button></div> : undefined}
            description={listMatches ? <span className="kw-list__count">{mode === "collections"
              ? data?.collectionPage.hasMore ? `${formatCount(data.collectionPage.returned)} van ${formatCount(data.collectionPage.total)} titels geladen` : `${formatCount(data?.collectionPage.total ?? reportCollections.length)} ${(data?.collectionPage.total ?? reportCollections.length) === 1 ? "titel" : "titels"}`
              : `${rangeStart}–${rangeEnd} van ${formatCount(data?.page.total ?? 0)} bestanden`}</span> : undefined}
            explanation={mode === "collections" ? <p>Volledige selectie, niet alleen deze pagina. Groepen volgen de bron- en afspeelbesluiten uit de scan. “Meeste aandacht” zet bewezen incompatibiliteit vooraan; risicoscore en titelgrootte bepalen daarna de volgorde. Bestanden en totale omvang zijn aparte impactmaten. Open een titel voor bewijs per bestand.</p> : undefined}
            id="kw-list-title"
            level={2}
            title={<span className="ds-visually-hidden">{mode === "collections" ? "Films en seizoenen" : "Bestanden"}</span>}
          />
          </div>
          {!listMatches ? <>
            <p role="status">Bestanden voor deze selectie zijn nog niet geladen. De vorige lijst blijft verborgen totdat deze filters succesvol zijn opgehaald.</p>
            <SkeletonBars lines={8} />
          </> : onShelf ? <>
            <QualityShelf empty="De plank is leeg" group={reportCollections.length === 0 ? null : shelfGroup} onFilterDecision={filterOnDecision} onSelect={chooseSpine} selectedId={blockOpen ? filters.collection : null} />
            {reportCollections.length === 0 ? noTitles : null}
            {loadMoreTitles}
          </> : mode === "collections" ? <>
            {reportCollections.length === 0
              ? noTitles
              : collectionLayout === "list"
                ? <QualityCollectionList key={JSON.stringify({ ...filters, collection: null })} groups={collectionGroups} onFilterDecision={filterOnDecision} onOpen={openCollection} onAddPilot={activeWorkflow === "convert" ? (collection) => addPilotItems(collection.pilotItems.slice(0, 3)) : undefined} pilotFull={(collection) => pilotItems.size >= 10 && !collection.pilotItems.some(item => pilotItems.has(item.id))} selectedId={selectedCollectionId} />
                : <div className="kw-posters">{collectionGroups.map((group) => <section aria-label={group.label} className="kw-posters__group" key={group.urgency}><QualityGroupHeading group={group} /><div className="quality-collection-grid">{group.collections.map((collection) => <article className="quality-collection-card" key={collection.id}>
          <div className="quality-collection-card__top">{collection.library?.posterUrl ? <div className="quality-collection-card__artwork"><Artwork src={toArtworkProxyUrl(collection.library.posterUrl, "thumb")} fallback={collection.title.slice(0, 1)} /></div> : null}<span>{COLLECTION_KIND_LABELS[collection.kind]}</span><b title="Hoogste indicatieve bronrisico binnen deze titel">{collection.maxPriority}<small>/100 risico</small></b></div>
          <h3 title={collection.title}>{collection.title}</h3><p>{collection.subtitle}</p>
          <dl><div><dt>Bestanden</dt><dd>{formatCount(collection.total)}</dd></div><div><dt>Grootte</dt><dd>{formatBytes(collection.sizeBytes)}</dd></div><div><dt>HDR</dt><dd>{formatCount(collection.hdr)}</dd></div><div><dt>Diep gemeten</dt><dd>{formatCount(collection.deepAnalyzed)}</dd></div></dl>
          <DecisionTags onFilter={filterOnDecision} tags={collectionDecisionTags(collection)} />
          <div className="quality-collection-card__codecs">{collection.codecs.slice(0, 3).map((codec) => <span key={codec.label}>{codec.label.toUpperCase()} <b>{formatCount(codec.count)}</b></span>)}</div>
          <footer><button aria-pressed={collection.id === selectedCollectionId} onClick={() => openCollection(collection)} type="button">Open bestanden</button>{activeWorkflow === "convert" && collection.pilotItems.length > 0 ? <button disabled={pilotItems.size >= 10 && !collection.pilotItems.some((item) => pilotItems.has(item.id))} onClick={() => addPilotItems(collection.pilotItems.slice(0, 3))} type="button">Voeg staal toe</button> : null}</footer>
        </article>)}</div></section>)}</div>}
            {loadMoreTitles}
          </> : <>
            {items.length === 0
              ? scanEmpty
                ? <EmptyState title="De laatste scan bevat geen beoordeelde bestanden">Er is dus nog niets beoordeeld; dat is niet hetzelfde als in orde. Bekijk de auditstatus onderaan deze pagina.</EmptyState>
                : <EmptyState title="Geen bestanden voor deze selectie">Pas de werkstroom of actieve filters aan; dit zegt niets over bestanden buiten deze selectie.</EmptyState>
              : <QualityFileList items={items} onSelect={(item) => openFile(item.id)} selectedId={selectedFileId} />}
            <footer className="kw-list__foot kw-pager"><button className="ds-button" disabled={currentPage === 0} onClick={() => props.onPageChange?.(currentPage - 1)} type="button">Vorige</button><span>Pagina <strong>{currentPage + 1}</strong> van {formatCount(pageCount)} · {formatCount(data?.page.limit ?? 25)} per pagina</span><button className="ds-button" disabled={!data?.page.hasMore} onClick={() => props.onPageChange?.(currentPage + 1)} type="button">Volgende</button></footer>
            {sourcePatterns.length > 0 ? <details className="kw-disc"><summary>Bronpatronen op deze pagina</summary><div className="kw-chips">{sourcePatterns.slice(0, 4).map(([name, patternItems]) => <button className="kw-chip" key={name} onClick={() => props.onFiltersChange({ ...filters, search: name })} type="button">{name} ({patternItems.length})</button>)}</div></details> : null}
          </>}
        </section>
        {/* On the shelf the reasons stand beside the block (under it on a phone); elsewhere the block follows the list. */}
        {onShelf ? <div className="kw-onder">
          {block}
          {listMatches ? <QualityReasons chosen={shelfGroup?.urgency ?? null} groups={collectionGroups} onChoose={chooseReason} /> : null}
        </div> : block}
      </div> : null}

      {mode === "health" && filesMatch ? <section className="av1-health-workspace">
        <header className="av1-health-workspace__hero"><div><p className="panel__meta">Bestaande AV1 · bibliotheekbreed</p><h2>AV1-gezondheid</h2><p>Vind verdachte encodes zonder bitrate als kwaliteitsbewijs te behandelen. Nieuwe Tdarr-output krijgt waar mogelijk de sterkere vergelijking met de echte bron.</p></div><div><span>AV1-bestanden</span><strong>{formatCount(av1HealthTotal)}</strong><small>{formatCount(data?.summary.av1Health["not-assessed"] ?? 0)} wachten op diepe steekproeven</small></div></header>
        <div className="av1-health-workspace__guardrail"><strong>Twee bewijsniveaus</strong><span><b>Met bron:</b> VMAF/XPSNR en streamintegriteit kunnen een encode echt verifiëren.</span><span><b>Zonder bron:</b> blur, blocking en bibliotheekafwijkingen signaleren alleen waar je moet kijken.</span></div>
        <div className="av1-health-workspace__statuses">{AV1_HEALTH_ORDER.map((status) => { const meta = AV1_HEALTH_META[status]; const count = data?.summary.av1Health[status] ?? 0; return <button aria-pressed={filters.av1Health === status} className={`av1-health-status av1-health-status--${meta.tone}`} key={status} onClick={() => props.onFiltersChange({ ...filters, codec: "av1", av1Health: filters.av1Health === status ? "all" : status, collection: null })} type="button"><span><strong>{meta.label}</strong><small>{meta.short}</small></span><b>{formatCount(count)}</b></button>; })}</div>
        <div className="av1-health-workspace__table"><div className="av1-health-row av1-health-row--header"><span>Status</span><span>Bestand</span><span>Waarom</span><span>Bewijs</span><span>Beeld</span></div>{(data?.items ?? []).map((item) => { const health = item.av1Health; const meta = AV1_HEALTH_META[health.status as Exclude<Av1HealthStatus, "not-av1">]; return <button className="av1-health-row" key={item.id} onClick={() => { props.onFiltersChange({ ...filters, workflow: item.workflowLane, decision: "all", av1Health: "all" }); openFile(item.id); }} type="button"><span className={`quality-decision-badge quality-decision-badge--${meta?.tone ?? "active"}`}>{health.label}</span><span><strong>{item.name}</strong><small>{formatBytes(item.sizeBytes)} · {formatBitrate(item.videoBitrateBps)}</small></span><span>{health.reasons[0] ?? health.summary}</span><span><strong>{health.mode === "reference" ? `${health.metric?.toUpperCase() ?? "QC"} ${health.metricScore == null ? "" : formatScore(health.metricScore)}` : item.deepAnalyzed ? "Beeldsteekproeven" : "Alleen metadata"}</strong><small>{health.confidence === "high" ? "sterk" : health.confidence === "medium" ? "indicatief" : "in opbouw"}</small></span><span>{item.width}×{item.height}<small>{item.hdrType} · {item.bitDepth}-bit</small></span></button>; })}</div>
        <footer className="quality-pagination"><button disabled={currentPage === 0} onClick={() => props.onPageChange?.(currentPage - 1)} type="button">Vorige</button><span>Pagina <strong>{currentPage + 1}</strong> van {formatCount(pageCount)} · {formatCount(data?.page.limit ?? 25)} per pagina</span><button disabled={!data?.page.hasMore} onClick={() => props.onPageChange?.(currentPage + 1)} type="button">Volgende</button></footer>
      </section> : null}
      {mode === "reports" ? <OllamaReportsModule intelligence={intelligence} onOpenReport={(itemKey) => openFile(itemKey)} /> : null}

      {sourceView ? <details className="quality-filter-drawer" aria-labelledby="quality-status-title">
        <summary><div><p className="panel__meta">Verdieping</p><h3 id="quality-status-title">Exacte status of reden kiezen</h3></div><b>{filters.decision !== "all" || (filters.sourceReason && filters.sourceReason !== "all") ? "Filter actief" : "Optioneel"}</b></summary>
        <section><h4>Eindstatus</h4><div>{DECISION_ORDER.filter((code) => (data?.summary.decisions[code] ?? 0) > 0).map((code) => { const meta = DECISION_FILTER_META[code]; return <button aria-pressed={filters.decision === code} className={`quality-status-chip quality-status-chip--${meta.tone}`} key={code} onClick={() => { props.onFiltersChange({ ...filters, workflow: meta.workflow, decision: code, collection: null, minPriority: 0 }); setMode("collections"); }} type="button"><span><strong>{meta.label}</strong><small>{meta.description}</small></span><b>{formatCount(data?.summary.decisions[code] ?? 0)}</b></button>; })}</div></section>
        <section><h4>Afspelen op jouw apparaten</h4><div><button aria-pressed={filters.sourceReason === "playback-dolby-vision-only"} className="quality-status-chip" onClick={() => { props.onFiltersChange({ ...filters, sourceReason: "playback-dolby-vision-only", workflow: "all", decision: "all", codec: "all", hdr: "all", av1Health: "all", evidence: "all", minPriority: 0, collection: null }); setMode("all"); }} type="button"><span><strong>Vervangen: Dolby Vision zonder HDR10</strong><small>Afspelcompatibiliteit</small></span><b>{dolbyVisionOnlyCount === null ? "—" : formatCount(dolbyVisionOnlyCount)}</b></button></div></section>
        <section><h4>Waarom deze indeling?</h4><div>{(data?.summary.sourceReasons ?? []).slice(0, 12).map((reason) => <button aria-pressed={filters.sourceReason === reason.code} className="quality-status-chip" key={reason.code} onClick={() => { props.onFiltersChange({ ...filters, sourceReason: reason.code, collection: null }); setMode("all"); }} type="button"><span><strong>{reason.label}</strong><small>Bronreden</small></span><b>{formatCount(reason.count)}</b></button>)}</div></section>
        <footer>{filters.decision !== "all" || (filters.sourceReason && filters.sourceReason !== "all") ? <button onClick={() => props.onFiltersChange({ ...filters, decision: "all", sourceReason: "all", collection: null })} type="button">Verdiepingsfilters wissen</button> : <span>Gebruik dit alleen wanneer de hoofdindeling niet precies genoeg is.</span>}</footer>
      </details> : null}
      <details className="quality-followups-drawer" onToggle={(event) => setRemuxOpen(event.currentTarget.open)}><summary>Vergelijkingen{actionableRemuxCount(props.remuxAdvice) > 0 ? <span className="remux-advice__count">{actionableRemuxCount(props.remuxAdvice)} met advies</span> : null}</summary>{remuxOpen ? <><ReleaseEstimatePanel /><RemuxAdvicePanel initial={props.remuxAdvice ?? undefined} /></> : null}</details>
      <details className="quality-followups-drawer" onToggle={(event) => setFollowupsOpen(event.currentTarget.open)}><summary>Vervangingen opvolgen</summary>{followupsOpen ? <QualitySourceUpgradeFollowups onSelect={(id) => { props.onFiltersChange({ ...filters, search: "", mediaKind: "all", workflow: "all", decision: "all", codec: "all", hdr: "all", deep: "all", playback: "all", sourceReason: "all", av1Health: "all", evidence: "all", minPriority: 0, collection: null }); openFile(id); }} /> : null}</details>
      <details className="quality-advice-drawer"><summary>Adviserende AI-rapporten</summary><p>Optionele duiding van meetresultaten. AI verandert geen kwaliteitsgrenzen en start geen verwerking.</p><button onClick={() => changeMode("reports")} type="button">AI-rapporten openen</button></details>
      <details className="kw-disc"><summary>Over deze kwaliteitscontrole</summary><p>Afspelen, bronkwaliteit en AV1-bewijs zijn afzonderlijke beoordelingen. Aantallen kunnen overlappen.</p></details>
      <details className="kw-disc"><summary>Scanaantallen en domeindekking</summary><div className="kw-disc__body"><p>Laatste scan: {formatDateTime(data?.generatedAt ?? null)} · {formatCount(data?.summary.errors ?? 0)} analysefouten · {formatCount(data?.summary.total ?? 0)} bestanden.</p><dl><div><dt>Afspelen</dt><dd>{formatCount(data?.summary.playback?.["dolby-vision-only"] ?? 0)} bewezen incompatibel · {formatCount(data?.summary.total ?? 0)} gescand</dd></div><div><dt>Bronkwaliteit</dt><dd>{formatCount(data?.summary.sourceDispositions["replace-required"] ?? 0)} verplicht · {formatCount(data?.summary.sourceDispositions["upgrade-optional"] ?? 0)} optioneel · {formatCount(data?.summary.deepAnalyzed ?? 0)} van {formatCount(data?.summary.total ?? 0)} diep gemeten</dd></div><div><dt>AV1-verificatie</dt><dd>{formatCount(data?.summary.av1Health["reference-verified"] ?? 0)} geverifieerd met bron · {formatCount(av1HealthTotal)} AV1-bestanden</dd></div></dl><p>Niet diep gemeten betekent onbekend, niet fout. Bronrisico is een signaal; alleen bronvergelijking en streamcontrole bewijzen behoud van kwaliteit. Een vervanging is pas beoordeeld nadat de nieuwe bestandsversie opnieuw is gescand.</p></div></details>
      <footer className="quality-report-freshness">Momentopname {formatDateTime(data?.generatedAt ?? null)} · audit v{data?.auditVersion ?? "onbekend"} · {formatCount(data?.summary.errors ?? 0)} analysefouten</footer>
      <details className="quality-audit-status"><summary><span>{activity?.status === "running" ? "Audit bezig" : activity?.status === "completed" ? "Audit voltooid" : "Auditstatus"}</span><small>{activityCount} · {data?.generatedAt ? formatDateTime(data.generatedAt) : "Nog geen meetmoment"}</small></summary>
      <section className={`quality-live-strip quality-live-strip--${activity?.status ?? "idle"}`} aria-live="polite">
        <span className="quality-live-strip__pulse" aria-hidden="true" />
        <div><small>{activity?.status === "running" ? "Live audit" : "Auditor"}</small><strong>{activity?.status === "completed" ? "Laatste audit voltooid" : activity?.phaseLabel ?? "Status wordt geladen"}</strong></div>
        <div className="quality-live-strip__file"><span>{activity?.currentFile ?? (activity?.status === "completed" ? "Alle bestanden zijn voor deze cyclus beoordeeld" : "Geen bestand actief")}</span><small>{activityCount}</small></div>
        <div className="quality-live-strip__progress"><progress aria-label="Voortgang kwaliteitsaudit" max={100} value={activity?.percent ?? undefined} /><strong>{activity?.percent == null ? "—" : `${activity.percent}%`}</strong></div>
        <div className="quality-live-strip__telemetry"><span>{activity?.throughputPerHour ? `${formatScore(activity.throughputPerHour, 1)} per uur` : "Tempo wordt berekend"}</span><small>{activity?.freshnessSeconds != null ? `${activity.freshnessSeconds}s geleden` : "Geen live signaal"}</small></div>
      </section>
      </details>
    </div>
  );
}
