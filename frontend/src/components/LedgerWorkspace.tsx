import { useEffect, useId, useRef, useState } from "react";
import { Archive, CircleCheck, CircleDashed, CircleX, Download, LoaderCircle, TriangleAlert, type LucideIcon } from "lucide-react";

import { toArtworkProxyUrl } from "../lib/artwork";
import { toLedgerRouteUrl } from "../lib/filterQuery";
import { formatBytes, formatCodec, titleWithEpisode } from "../lib/formatters";
import {
  getLedgerCompletedCell, getLedgerCompletedLabel, getLedgerProvenance, getLedgerSaving, getLedgerSavingLabel,
  groupLedgerByDay, LEDGER_NOT_COMPLETED, LEDGER_ORIGIN_LABELS, LEDGER_OUTCOME_LABELS, ledgerRowLines, ledgerRowReason, sharedLedgerReasons,
} from "../lib/ledgerRegiePresentation";
import { remainingShare } from "../lib/spine";
import type { LedgerFilters, LedgerItem, LedgerOrigin, LedgerOutcome, LedgerPayload } from "../lib/types";
import { useEscapeClose } from "../hooks/useEscapeClose";
import { LedgerAttempts } from "./LedgerAttempts";
import { LedgerEvidence } from "./LedgerEvidence";
import { LedgerPeriodFilter } from "./LedgerPeriodFilter";
import { DataRows, EmptyState, Icon, PosterThumb, Skeleton, Tag, type DataColumn, type TagTone } from "./ui";
import "./LedgerWorkspaceRegie.css";

// Never colour alone: each outcome has its own icon and word. Kept on purpose is
// a safe final decision, so it carries no warning or danger tone.
const OUTCOME_TAGS: Record<LedgerOutcome, { icon: LucideIcon; tone?: TagTone }> = {
  converted: { icon: CircleCheck, tone: "ok" },
  retained: { icon: Archive },
  failed: { icon: CircleX, tone: "danger" },
  processing: { icon: LoaderCircle, tone: "accent" },
  "not-submitted": { icon: CircleDashed, tone: "unknown" },
};

function OutcomeTag({ outcome }: { outcome: LedgerOutcome }) {
  const { icon, tone } = OUTCOME_TAGS[outcome];
  return <Tag icon={icon} tone={tone}>{LEDGER_OUTCOME_LABELS[outcome]}</Tag>;
}

type LedgerWorkspaceProps = {
  data: LedgerPayload | null;
  error: string | null;
  loading: boolean;
  pageIndex?: number;
  refreshing?: boolean;
  stale?: boolean;
  filters: LedgerFilters;
  onFiltersChange: (filters: LedgerFilters) => void;
  onNextPage: () => void;
  onPreviousPage?: () => void;
  onRetry?: () => void;
};

/** One row is one file: the title, and the episode when the payload or the file name carries it. */
function rowTitle(item: LedgerItem): string {
  return item.secondaryTitle ? item.title : titleWithEpisode(item.title, item.path);
}

function rowName(item: LedgerItem): string {
  return item.secondaryTitle ? `${item.title} · ${item.secondaryTitle}` : rowTitle(item);
}

/** The source of a row as it was measured. A kept source is still the current file, so its size counts as the source. */
function sourceBytes(item: LedgerItem): number | null {
  const bytes = item.sourceSizeBytes ?? (item.outcome === "retained" ? item.sizeBytes : null);
  return bytes != null && bytes > 0 ? bytes : null;
}

/**
 * Share of the source that is still there: the output of a conversion (a larger output is the full source, never a
 * negative gain), the whole source when it was kept. A failure shows its reason instead, and a file that was never
 * offered or is still running has nothing to measure: both are null, as is anything not measured.
 */
function measuredShare(item: LedgerItem): number | null {
  if (item.outcome === "retained") return sourceBytes(item) === null ? null : 1;
  if (item.outcome !== "converted") return null;
  return remainingShare(sourceBytes(item), item.outputSizeBytes);
}

/** The source as an outline on the scale of this page, the output as its fill. */
function Measure({ item, largest }: { item: LedgerItem; largest: number }) {
  const share = measuredShare(item);
  const source = sourceBytes(item);
  if (share === null || source === null || largest <= 0) return null;
  const label = item.outcome === "retained" ? `Bron ${formatBytes(source)}, behouden` : `Bron ${formatBytes(source)}, nu ${formatBytes(item.outputSizeBytes)}`;
  const percent = (value: number) => `${Math.round(value * 1000) / 10}%`;
  return <span aria-label={label} className="gs-measure" role="img" style={{ width: percent(source / largest) }}>
    <span className="gs-measure__fill" style={{ width: percent(share) }} />
  </span>;
}

export function LedgerWorkspace(props: LedgerWorkspaceProps): JSX.Element {
  const attempts = props.filters.view === "attempts";
  return (
    <div className="gs">
      <div className="gs-bar">
        <div aria-label="Geschiedenisweergave" className="gs-seg" role="group">
          <button type="button" aria-pressed={!attempts} onClick={() => props.onFiltersChange({ ...props.filters, view: undefined, attemptOutcome: undefined, failureCode: undefined })}>Huidige resultaten</button>
          <button type="button" aria-pressed={attempts} onClick={() => props.onFiltersChange({ ...props.filters, view: "attempts" })}>Alle pogingen</button>
        </div>
        {attempts ? null : <a className="ds-button" href={toLedgerRouteUrl("/api/platform/ledger/export.csv", props.filters)}><Icon icon={Download} /><span className="ds-button__label">Gefilterde resultaten exporteren</span></a>}
      </div>
      {attempts ? <LedgerAttempts filters={props.filters} onFiltersChange={props.onFiltersChange} /> : <CurrentLedgerWorkspace {...props} />}
    </div>
  );
}

function CurrentLedgerWorkspace({ data, error, loading, pageIndex = 0, refreshing = false, stale = false, filters, onFiltersChange, onNextPage, onPreviousPage, onRetry }: LedgerWorkspaceProps): JSX.Element {
  const [periodReset, setPeriodReset] = useState(0);
  const items = data?.items ?? [];
  const activeFilterCount = [filters.origin, filters.outcome, filters.sourceCodec, filters.currentCodec, filters.search?.trim(), filters.completedFrom, filters.completedBefore].filter(Boolean).length;
  const advancedFilterCount = [filters.origin, filters.sourceCodec, filters.currentCodec].filter(Boolean).length;
  const hasFilters = activeFilterCount > 0;
  const [advancedFiltersOpen, setAdvancedFiltersOpen] = useState(advancedFilterCount > 0);
  // The file whose evidence the operator opened, as the list last had it. The dossier opens under its row and follows
  // it through every refresh. When a refresh takes the file off this page, its row stays where it last was (`index`)
  // with the same mounted dossier under it, and says so. Only the operator closes it.
  const [selected, setSelected] = useState<{ item: LedgerItem; index: number } | null>(null);
  const listedIndex = selected === null ? -1 : items.findIndex((item) => item.mediaId === selected.item.mediaId);
  const listedItem = listedIndex < 0 ? null : items[listedIndex]!;
  // Derived state: adopt the newer row during render, so the dossier never shows an older verdict than the list.
  if (selected !== null && listedItem !== null && (listedItem !== selected.item || listedIndex !== selected.index)) setSelected({ item: listedItem, index: listedIndex });
  const selectedItem = selected?.item ?? null;
  const selectedGone = selected !== null && listedItem === null;
  const rows = selected !== null && selectedGone ? [...items.slice(0, selected.index), selected.item, ...items.slice(selected.index)] : items;
  const sectionRef = useRef<HTMLElement>(null);
  const dossierRef = useRef<HTMLElement>(null);
  const dossierId = useId();
  const dossierHeadingId = useId();

  useEffect(() => {
    if (advancedFilterCount > 0) setAdvancedFiltersOpen(true);
  }, [advancedFilterCount]);

  /** The row button of a file, found by its id: a click or tap does not focus a button in every browser. */
  function rowButton(mediaId: number): HTMLElement | null {
    return sectionRef.current?.querySelector<HTMLElement>(`.ds-rows__select[data-media-id="${mediaId}"]`) ?? null;
  }

  /** A second choice of the open row closes it again. */
  function toggleDetails(item: LedgerItem) {
    if (selectedItem?.mediaId === item.mediaId) closeDetails();
    else setSelected({ item, index: rows.indexOf(item) });
  }

  function closeDetails() {
    if (selected === null) return;
    // Focus goes back to the row of this file; when that row only stayed for the dossier, to the first listed row,
    // and without rows to the chosen outcome segment. Never to <body>.
    const kept = selectedGone ? String(selected.item.mediaId) : null;
    const target = (kept === null ? rowButton(selected.item.mediaId) : null)
      ?? [...sectionRef.current?.querySelectorAll<HTMLElement>(".ds-rows__select") ?? []].find((button) => button.dataset.mediaId !== kept)
      ?? sectionRef.current?.querySelector<HTMLElement>('.gs-filters .gs-seg button[aria-pressed="true"]')
      ?? null;
    setSelected(null);
    target?.focus();
  }
  useEscapeClose(selected !== null, closeDetails, dossierRef);

  function clearFilters() {
    setPeriodReset((value) => value + 1);
    onFiltersChange({});
  }

  // Day headings only make sense when the server sorted by completion; the rows are never reordered here.
  const byDay = (filters.sort ?? "completed") === "completed";
  const groups = groupLedgerByDay(rows, byDay);
  // One scale per page: the largest measured source on it is the full width.
  const largestSource = Math.max(0, ...rows.filter((item) => measuredShare(item) !== null).map((item) => sourceBytes(item) ?? 0));
  // A reason many rows share is said once above the list, not in every row (Afwerking slice 3).
  const sharedReasons = sharedLedgerReasons(items);
  function sharedReasonFor(item: LedgerItem): string | null {
    const shared = sharedReasons.find((entry) => entry.outcome === item.outcome);
    return shared && ledgerRowReason(item) === shared.reason ? shared.reason : null;
  }
  /** The recorded failure text when the row shows a shorter summary of it. */
  function fullReason(item: LedgerItem): string | null {
    if (item.outcome !== "failed") return null;
    return ledgerRowLines(item, null)[0] === item.reason ? null : item.reason;
  }
  /**
   * The row button keeps its name; its description is the outcome and the reason, also when that is said above the
   * list, and the full recorded text of a failure.
   */
  function rowDescription(item: LedgerItem): string {
    const ids = [`gs-outcome-${item.mediaId}`];
    // A cell with only the "Zie reden boven" pointer adds nothing to the description.
    if (fullReason(item)) ids.push(`gs-full-${item.mediaId}`);
    else if (ledgerRowLines(item, sharedReasonFor(item)).length > 0) ids.push(`gs-why-${item.mediaId}`);
    if (sharedReasonFor(item) !== null) ids.push(`gs-shared-${item.outcome}`);
    return ids.join(" ");
  }
  const columns: DataColumn<LedgerItem>[] = [
    {
      header: "Titel", key: "title",
      render: (item) => <>
        <PosterThumb src={toArtworkProxyUrl(item.posterUrl ?? null, "thumb")} title={item.title} />
        <span className="gs-cell"><span className="gs-cell__name">{rowTitle(item)}</span>{item.secondaryTitle ? <span className="gs-cell__text">{item.secondaryTitle}</span> : null}</span>
      </>,
    },
    { header: "Uitkomst", key: "outcome", render: (item) => <span id={`gs-outcome-${item.mediaId}`}><OutcomeTag outcome={item.outcome} /></span>, width: "170px" },
    {
      header: "Toelichting", key: "explanation",
      render: (item) => {
        const [lead, detail] = ledgerRowLines(item, sharedReasonFor(item));
        const full = fullReason(item);
        return <span className="gs-cell" id={`gs-why-${item.mediaId}`}>
          {lead ? <span title={full ?? undefined}>{lead}</span> : null}
          {/* The space keeps the two lines apart in the description; the grid ignores it. */}
          {detail ? <>{" "}<span className="gs-cell__text">{detail}</span></> : null}
          {/* The only line of this row is said above the list: a muted pointer instead of an empty cell. */}
          {!lead && sharedReasonFor(item) !== null ? <span aria-hidden="true" className="gs-cell__text">Zie reden boven</span> : null}
          {/* The full recorded failure, for the description of the row; the dossier shows it too. */}
          {full ? <span hidden id={`gs-full-${item.mediaId}`}>{full}</span> : null}
        </span>;
      },
    },
    {
      header: "Besparing", key: "saving", width: "200px",
      render: (item) => {
        const saving = getLedgerSaving(item);
        return <span className="gs-size">
          <Measure item={item} largest={largestSource} />
          {saving.known ? <span className="gs-saving">{saving.text}</span> : <span><span aria-hidden="true">—</span><span className="ds-visually-hidden">{saving.text}</span></span>}
        </span>;
      },
    },
    {
      align: "end", header: "Afgerond", key: "completed", width: byDay ? "90px" : "150px",
      render: (item) => getLedgerCompletedCell(item, byDay) ?? <><span aria-hidden="true">—</span><span className="ds-visually-hidden">{LEDGER_NOT_COMPLETED}</span></>,
    },
  ];
  const emptyBecauseOfFilters = !loading && !error && items.length === 0 && pageIndex === 0 && hasFilters;

  return (
    <section className="gs-current ds-section" aria-labelledby="ledger-heading" ref={sectionRef}>
      <h2 className="ds-visually-hidden" id="ledger-heading">Uitkomsten per bestand</h2>

      <div className="gs-filters">
        <div aria-label="Uitkomst" className="gs-seg" role="group">
          <button aria-pressed={filters.outcome === undefined} onClick={() => onFiltersChange({ ...filters, outcome: undefined })} type="button">Alle uitkomsten</button>
          {(Object.keys(LEDGER_OUTCOME_LABELS) as LedgerOutcome[]).map((value) => (
            <button aria-pressed={filters.outcome === value} key={value} onClick={() => onFiltersChange({ ...filters, outcome: value })} type="button">{LEDGER_OUTCOME_LABELS[value]}</button>
          ))}
        </div>
        <div className="gs-filters__row">
          <LedgerPeriodFilter key={periodReset} filters={filters} onFiltersChange={onFiltersChange} />
          <label className="gs-field gs-field--search">
            <span>Zoeken</span>
            <input
              type="search"
              maxLength={200}
              placeholder="Titel of pad…"
              value={filters.search ?? ""}
              onChange={(event) => onFiltersChange({ ...filters, search: event.target.value || undefined })}
            />
          </label>
          <label className="gs-field">
            <span>Sorteren</span>
            <select value={`${filters.sort ?? "completed"}:${filters.direction ?? "desc"}`} onChange={(event) => {
              const [sort, direction] = event.target.value.split(":");
              onFiltersChange({ ...filters, sort: sort as LedgerFilters["sort"], direction: direction as LedgerFilters["direction"] });
            }}>
              <option value="completed:desc">Nieuwste afgerond eerst</option>
              <option value="completed:asc">Oudste afgerond eerst</option>
              <option value="title:asc">Titel A–Z</option>
              <option value="title:desc">Titel Z–A</option>
              <option value="size:desc">Grootste bestand eerst</option>
              <option value="size:asc">Kleinste bestand eerst</option>
              <option value="saving:desc">Meeste besparing (GB)</option>
              <option value="saving:asc">Minste besparing (GB)</option>
              <option value="saving-percent:desc">Hoogste besparing (%)</option>
              <option value="saving-percent:asc">Laagste besparing (%)</option>
            </select>
          </label>
          <details
            className="gs-more"
            onToggle={(event) => setAdvancedFiltersOpen(event.currentTarget.open)}
            open={advancedFiltersOpen}
          >
            <summary>
              <span>Meer filters</span>
              <b>{advancedFilterCount > 0 ? `${advancedFilterCount} actief` : "Herkomst & codecs"}</b>
            </summary>
            <div className="gs-more__grid">
              <label className="gs-field">
                <span>Herkomst</span>
                <select
                  value={filters.origin ?? "all"}
                  onChange={(event) => onFiltersChange({ ...filters, origin: event.target.value === "all" ? undefined : event.target.value as LedgerOrigin })}
                >
                  <option value="all">Alle herkomsten</option>
                  {(Object.keys(LEDGER_ORIGIN_LABELS) as LedgerOrigin[]).map((value) => <option key={value} value={value}>{LEDGER_ORIGIN_LABELS[value]}</option>)}
                </select>
              </label>
              <label className="gs-field">
                <span>Huidige codec</span>
                <select
                  value={filters.currentCodec ?? "all"}
                  onChange={(event) => onFiltersChange({ ...filters, currentCodec: event.target.value === "all" ? undefined : event.target.value })}
                >
                  <option value="all">Alle huidige codecs</option>
                  <option value="h264">H.264 / AVC</option>
                  <option value="h265">H.265 / HEVC</option>
                  <option value="av1">AV1</option>
                  <option value="unknown">Onbekend</option>
                </select>
              </label>
              <label className="gs-field">
                <span>Broncodec bij verwerking</span>
                <select
                  value={filters.sourceCodec ?? "all"}
                  onChange={(event) => onFiltersChange({ ...filters, sourceCodec: event.target.value === "all" ? undefined : event.target.value })}
                >
                  <option value="all">Alle broncodecs</option>
                  <option value="h264">H.264 / AVC</option>
                  <option value="h265">H.265 / HEVC</option>
                  <option value="av1">AV1</option>
                  <option value="unknown">Onbekend</option>
                </select>
              </label>
            </div>
          </details>
        </div>
        {hasFilters ? (
          <p className="gs-filters__foot">
            <span>{activeFilterCount} filter{activeFilterCount === 1 ? "" : "s"} actief</span>
            {/* The empty state offers the same reset itself; one control with that name at a time. */}
            {emptyBecauseOfFilters ? null : <button className="ds-button" onClick={clearFilters} type="button">Filters wissen</button>}
          </p>
        ) : null}
      </div>

      {data || refreshing ? (
        <div className="gs-list-head">
          {data?.summary ? <p className="gs-summary" role="status">Deze volledige selectie: {data.summary.verifiedConversions.toLocaleString("nl-BE")} geverifieerde conversies met bekende bron- en uitvoergrootte · <strong className="gs-saving">{formatBytes(data.summary.savedBytes)} bewezen ruimtewinst</strong>{data.summary.savingPercent != null ? ` · ${data.summary.savingPercent.toLocaleString("nl-BE")}% gewogen besparing` : ""}.</p> : null}
          {data ? <p className="gs-count" role="status">{items.length > 0 ? `${(data.page.offset + 1).toLocaleString("nl-BE")}–${(data.page.offset + items.length).toLocaleString("nl-BE")}` : "0"} van {data.page.total.toLocaleString("nl-BE")} bestanden</p> : null}
          {stale ? <Tag icon={TriangleAlert} tone="warning">Verouderd</Tag> : null}
          {refreshing ? <p className="gs-refreshing" role="status">Geschiedenis wordt op de achtergrond bijgewerkt…</p> : null}
        </div>
      ) : null}
      {error ? (
        <div className={`gs-error${stale ? " gs-error--stale" : ""}`} role="alert">
          <p>{error}{stale ? " De laatst geladen resultaten blijven zichtbaar." : ""}</p>
          {onRetry ? <button className="ds-button" onClick={onRetry} type="button">Opnieuw proberen</button> : null}
        </div>
      ) : null}
      {loading && items.length === 0 ? <div className="gs-loading"><Skeleton label="Geschiedenis laden…" lines={8} /></div> : null}

      {!loading && items.length === 0 && !error ? (
        pageIndex > 0
          ? <EmptyState title="Geen bestanden op deze pagina">Deze pagina is leeg doordat de resultaten veranderd zijn. Ga naar de vorige pagina.</EmptyState>
          : hasFilters
            ? <EmptyState action={<button className="ds-button" onClick={clearFilters} type="button">Filters wissen</button>} title="Geen bestanden passen bij deze filters">Wis de filters of pas je zoekopdracht aan.</EmptyState>
            : <EmptyState title="Nog geen uitkomsten">Er staan nog geen bestanden in de geschiedenis. Zodra een bestand is beoordeeld of verwerkt, verschijnt het hier.</EmptyState>
      ) : null}

      {sharedReasons.map((shared) => (
        <p className="gs-legend" key={shared.outcome}>
          {LEDGER_OUTCOME_LABELS[shared.outcome]} bij {shared.count.toLocaleString("nl-BE")} van de {shared.total.toLocaleString("nl-BE")} getoonde bestanden: <span className="gs-legend__reason" id={`gs-shared-${shared.outcome}`}>{shared.reason}</span>
        </p>
      ))}
      <DataRows
        caption="Geschiedenis per bestand"
        columns={columns}
        groups={groups}
        detail={selectedItem ? { rowKey: String(selectedItem.mediaId), content: (
          <section aria-labelledby={dossierHeadingId} className="gs-drawer" id={dossierId} ref={dossierRef}>
            <div className="gs-drawer__top">
              <div>
                <p className="gs-drawer__eyebrow">Bewijsdossier</p>
                <h3 id={dossierHeadingId}>{selectedItem.title}</h3>
                {selectedItem.secondaryTitle ? <p className="gs-drawer__secondary">{selectedItem.secondaryTitle}</p> : null}
              </div>
              <button aria-keyshortcuts="Escape" className="ds-button" onClick={closeDetails} title="Sluiten (Esc)" type="button">Sluiten</button>
            </div>
            {selectedGone ? <p className="gs-drawer__gone" role="status">Een vernieuwing haalde dit bestand uit de lijst; de rij en het dossier blijven staan tot je sluit.</p> : null}
            <p className={`gs-drawer__reason${selectedItem.outcome === "failed" ? " gs-drawer__reason--danger" : ""}`}>{selectedItem.reason}</p>
            <dl className="ledger-detail__grid">
              <div><dt>Uitkomst</dt><dd>{LEDGER_OUTCOME_LABELS[selectedItem.outcome]}</dd></div>
              <div><dt>Herkomst</dt><dd>{LEDGER_ORIGIN_LABELS[selectedItem.origin]}</dd></div>
              <div><dt>Huidige codec</dt><dd>{formatCodec(selectedItem.currentCodec)}</dd></div>
              <div><dt>Codecroute</dt><dd>{getLedgerProvenance(selectedItem)}</dd></div>
              <div><dt>Ruimtewinst</dt><dd>{getLedgerSavingLabel(selectedItem)}</dd></div>
              <div><dt>Afgerond</dt><dd>{getLedgerCompletedLabel(selectedItem)}</dd></div>
              <div><dt>Bronbestand</dt><dd>{selectedItem.sourceSizeBytes == null ? "Niet vastgelegd" : formatBytes(selectedItem.sourceSizeBytes)}</dd></div>
              <div><dt>Huidig bestand</dt><dd>{selectedItem.sizeBytes == null ? "Niet vastgelegd" : formatBytes(selectedItem.sizeBytes)}</dd></div>
              {selectedItem.outputSizeBytes != null ? <div><dt>{selectedItem.outcome === "converted" ? "Geverifieerde uitvoer" : "Geregistreerde kandidaatuitvoer"}</dt><dd>{formatBytes(selectedItem.outputSizeBytes)}{selectedItem.outcome !== "converted" ? " · geen bewezen vervanging" : ""}</dd></div> : null}
              <div><dt>Bestandspad</dt><dd><code>{selectedItem.path}</code></dd></div>
            </dl>
            <LedgerEvidence key={selectedItem.mediaId} mediaId={selectedItem.mediaId} />
          </section>
        ) } : null}
        onSelect={toggleDetails}
        rowKey={(item) => String(item.mediaId)}
        rowOpens
        selectProps={(item) => {
          const open = selectedItem?.mediaId === item.mediaId;
          return { "aria-controls": open ? dossierId : undefined, "aria-describedby": rowDescription(item), "aria-expanded": open, "aria-label": `Bewijs bekijken: ${rowName(item)}`, "data-media-id": String(item.mediaId) };
        }}
        selectedKey={selectedItem ? String(selectedItem.mediaId) : null}
      />
      {items.length > 0 ? <p className="gs-hint">De laatste uitkomst van de huidige versie. De omtrek is het bronbestand, de vulling wat ervan over is. Kies een rij voor het bewijsdossier met eerdere pogingen en kwaliteitsmetingen. Bewust behouden is een veilig eindbesluit, geen fout.</p> : null}

      <nav className="gs-pager" aria-label="Geschiedenispagina's">
        <button className="ds-button" disabled={pageIndex === 0 || loading || refreshing} onClick={onPreviousPage} type="button">Vorige pagina</button>
        <span>Pagina {pageIndex + 1}{data && data.page.total > 0 ? ` van ${Math.ceil(data.page.total / data.page.limit).toLocaleString("nl-BE")}` : ""} · maximaal 50 bestanden</span>
        <button className="ds-button" disabled={!data?.page.hasMore || loading || refreshing} onClick={onNextPage} type="button">Volgende pagina</button>
      </nav>

    </section>
  );
}
