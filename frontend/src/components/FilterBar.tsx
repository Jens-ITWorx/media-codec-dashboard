import { LibraryRefinementControls } from "./LibraryRefinementControls";
import { activeLibraryRefinements } from "../lib/libraryRefinements";
import { useEffect, useId, useState, type ChangeEvent, type ReactNode } from "react";

import { formatBytes, formatCount } from "../lib/formatters";
import type { DashboardFilters } from "../lib/types";
import { Search } from "lucide-react";
import { Icon } from "./ui";
import "./LibraryWorkspaceRegie.css";

type FilterBarProps = {
  entityLabel?: string;
  filters: DashboardFilters;
  hasActiveFilters: boolean;
  /** Placed first in the row: the Films / Series switch of the screen. */
  lead?: ReactNode;
  ranking?: ReactNode;
  viewSlot?: ReactNode;
  loading?: boolean;
  showMediaTypeFilter?: boolean;
  showSourceFilter?: boolean;
  onChange: (next: DashboardFilters) => void;
  onReset: () => void;
  presetScope?: string;
  totalCount: number;
  visibleCount: number;
};

const DEFAULT_FILTER_VALUES: DashboardFilters = {
  codec: "all",
  mediaType: "all",
  minSizeBytes: null,
  search: "",
  source: "all",
  status: "all",
  sort: "default",
  direction: "asc",
};

const CODEC_LABELS: Record<DashboardFilters["codec"], string> = {
  all: "Alle codecs",
  av1: "AV1",
  h264: "H264 / AVC",
  h265: "H265 / HEVC",
  other: "Andere videocodecs",
  unknown: "Onbekend",
};

const MEDIA_TYPE_LABELS: Record<DashboardFilters["mediaType"], string> = {
  all: "Alle types",
  episode: "Aflevering",
  movie: "Film",
};

const SOURCE_LABELS: Record<DashboardFilters["source"], string> = {
  all: "Alle bronnen",
  radarr: "Radarr",
  sonarr: "Sonarr",
};

const STATUS_LABELS: Record<DashboardFilters["status"], string> = {
  all: "Alle statussen",
  av1: "AV1 aanwezig",
  "non-av1": "Niet-AV1",
  unknown: "Codec onbekend",
};

type ActiveFilterChip = {
  key: keyof DashboardFilters;
  label: string;
  removeLabel: string;
  value: string;
};

type PersonalFilterView = {
  filters: DashboardFilters;
  id: string;
  label: string;
};

export function applyCodecFilter(filters: DashboardFilters, codec: DashboardFilters["codec"]): DashboardFilters {
  const status: DashboardFilters["status"] = codec === "av1"
    ? "av1"
    : codec === "unknown"
      ? "unknown"
      : codec === "h264" || codec === "h265" || codec === "other"
        ? "non-av1"
        : "all";
  return { ...filters, codec, status };
}

export function applyStatusFilter(filters: DashboardFilters, status: DashboardFilters["status"]): DashboardFilters {
  if (status === "av1") return { ...filters, codec: "av1", status };
  if (status === "unknown") return { ...filters, codec: "unknown", status };
  if (status === "non-av1" && (filters.codec === "av1" || filters.codec === "unknown")) return { ...filters, codec: "all", status };
  if (status === "all" && (filters.codec === "av1" || filters.codec === "unknown")) return { ...filters, codec: "all", status };
  return { ...filters, status };
}

const PERSONAL_VIEWS_KEY = "media-codec-dashboard:personal-filter-views";

function readPersonalViews(scope: string): PersonalFilterView[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(PERSONAL_VIEWS_KEY) ?? "{}") as Record<string, PersonalFilterView[]>;
    return Array.isArray(parsed[scope]) ? parsed[scope].slice(0, 8) : [];
  } catch {
    return [];
  }
}

function writePersonalViews(scope: string, views: PersonalFilterView[]): void {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(PERSONAL_VIEWS_KEY) ?? "{}") as Record<string, PersonalFilterView[]>;
    window.localStorage.setItem(PERSONAL_VIEWS_KEY, JSON.stringify({ ...parsed, [scope]: views.slice(0, 8) }));
  } catch {
    // Presets are optional and may fail in privacy-restricted browsers.
  }
}

function createPersonalViewLabel(filters: DashboardFilters): string {
  const labels = [
    ...activeLibraryRefinements(filters).map(filter => filter.value),
    filters.codec !== "all" ? CODEC_LABELS[filters.codec] : null,
    filters.status !== "all" && filters.codec === "all" ? STATUS_LABELS[filters.status] : null,
    filters.source !== "all" ? SOURCE_LABELS[filters.source] : null,
    filters.mediaType !== "all" ? MEDIA_TYPE_LABELS[filters.mediaType] : null,
    filters.minSizeBytes !== null ? `Min ${formatBytes(filters.minSizeBytes)}` : null,
    filters.search.trim() ? `“${filters.search.trim()}”` : null,
  ].filter((label): label is string => label !== null);

  return labels.slice(0, 3).join(" · ") || "Opgeslagen filters";
}

function getActiveFilterChips(
  filters: DashboardFilters,
  showMediaTypeFilter: boolean,
  showSourceFilter: boolean,
): ActiveFilterChip[] {
  const chips: ActiveFilterChip[] = activeLibraryRefinements(filters).map(filter => ({...filter, removeLabel:`Verwijder ${filter.label.toLowerCase()}filter ${filter.value}`}));
  const trimmedSearch = filters.search.trim();

  if (trimmedSearch) {
    chips.push({
      key: "search",
      label: "Zoeken",
      removeLabel: `Verwijder zoekfilter ${trimmedSearch}`,
      value: trimmedSearch,
    });
  }

  if (filters.status !== "all" && (filters.codec === "all" || applyCodecFilter(filters, filters.codec).status !== filters.status)) {
    chips.push({
      key: "status",
      label: "Status",
      removeLabel: `Verwijder statusfilter ${STATUS_LABELS[filters.status]}`,
      value: STATUS_LABELS[filters.status],
    });
  }

  if (filters.codec !== "all") {
    chips.push({
      key: "codec",
      label: "Codec",
      removeLabel: `Verwijder codecfilter ${CODEC_LABELS[filters.codec]}`,
      value: CODEC_LABELS[filters.codec],
    });
  }

  if (showSourceFilter && filters.source !== "all") {
    chips.push({
      key: "source",
      label: "Bron",
      removeLabel: `Verwijder bronfilter ${SOURCE_LABELS[filters.source]}`,
      value: SOURCE_LABELS[filters.source],
    });
  }

  if (showMediaTypeFilter && filters.mediaType !== "all") {
    chips.push({
      key: "mediaType",
      label: "Type",
      removeLabel: `Verwijder typefilter ${MEDIA_TYPE_LABELS[filters.mediaType]}`,
      value: MEDIA_TYPE_LABELS[filters.mediaType],
    });
  }

  if (filters.minSizeBytes !== null) {
    const readableSize = formatBytes(filters.minSizeBytes);
    chips.push({
      key: "minSizeBytes",
      label: "Minimumgrootte",
      removeLabel: `Verwijder minimumgrootte ${readableSize}`,
      value: readableSize,
    });
  }

  return chips;
}

export function FilterBar({
  entityLabel = "gevolgde bestanden",
  filters,
  hasActiveFilters,
  lead,
  ranking,
  viewSlot,
  loading = false,
  showMediaTypeFilter = true,
  showSourceFilter = true,
  onChange,
  onReset,
  presetScope = "global",
  totalCount,
  visibleCount,
}: FilterBarProps) {
  const [showSecondaryFilters, setShowSecondaryFilters] = useState(false);
  // Phones only (CSS): every filter but the view switch and the title search sits behind one button.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  const [personalViews, setPersonalViews] = useState<PersonalFilterView[]>(() => readPersonalViews(presetScope));

  useEffect(() => {
    setPersonalViews(readPersonalViews(presetScope));
  }, [presetScope]);

  function update<K extends keyof DashboardFilters>(key: K, value: DashboardFilters[K]) {
    onChange({
      ...filters,
      [key]: value,
    });
  }

  function clearFilter(key: keyof DashboardFilters) {
    if (key === "codec" || key === "status") {
      onChange(applyCodecFilter(filters, "all"));
      return;
    }
    onChange({
      ...filters,
      [key]: DEFAULT_FILTER_VALUES[key],
    });
  }

  const activeFilterChips = getActiveFilterChips(filters, showMediaTypeFilter, showSourceFilter);
  // The title search stays visible on a phone, so it does not count on the button.
  const foldedCount = activeFilterChips.filter((chip) => chip.key !== "search").length;

  function savePersonalView() {
    const signature = JSON.stringify(filters);

    if (personalViews.some((view) => JSON.stringify(view.filters) === signature)) {
      return;
    }

    const nextViews = [
      { filters, id: `${Date.now().toString(36)}-${personalViews.length}`, label: createPersonalViewLabel(filters) },
      ...personalViews,
    ].slice(0, 8);
    setPersonalViews(nextViews);
    writePersonalViews(presetScope, nextViews);
  }

  function removePersonalView(id: string) {
    const nextViews = personalViews.filter((view) => view.id !== id);
    setPersonalViews(nextViews);
    writePersonalViews(presetScope, nextViews);
  }

  const sourceSelect = (
    <label className="bib-field">
      <span>Bron</span>
      <select value={filters.source} onChange={(event) => update("source", event.target.value as DashboardFilters["source"])}>
        <option value="all">Alle bronnen</option>
        <option value="radarr">Radarr</option>
        <option value="sonarr">Sonarr</option>
      </select>
    </label>
  );
  const mediaTypeSelect = (
    <label className="bib-field">
      <span>Type</span>
      <select value={filters.mediaType} onChange={(event) => update("mediaType", event.target.value as DashboardFilters["mediaType"])}>
        <option value="all">Alle types</option>
        <option value="movie">Film</option>
        <option value="episode">Aflevering</option>
      </select>
    </label>
  );
  const hasSecondaryToggle = showSourceFilter || showMediaTypeFilter;

  // One calm row: the switch of the screen, the status choice, the filters, then search and sort. Wider than a phone
  // the two `bib-filters__more` wrappers give their controls to the row (`display: contents`); on a phone they fold
  // behind the Filters button (Afwerking slice 2 review).
  return (
    <section className={filtersOpen ? "bib-filters bib-filters--open" : "bib-filters"} aria-label="Mediafilters">
      <div className="bib-filters__row">
        {lead}
        <button
          aria-controls={`${filtersId}-filters ${filtersId}-sort`}
          aria-expanded={filtersOpen}
          aria-label={foldedCount > 0 ? `Filters, ${formatCount(foldedCount)} actief` : "Filters"}
          className="bib-chip bib-filters__toggle"
          onClick={() => setFiltersOpen((current) => !current)}
          type="button"
        >
          Filters
          {foldedCount > 0 ? <span aria-hidden="true" className="bib-filters__count">{formatCount(foldedCount)}</span> : null}
        </button>
        <div className="bib-filters__more" id={`${filtersId}-filters`}>
        <div className="bib-seg" role="group" aria-label="Codecstatus">
          <button
            aria-pressed={filters.status === "all" && filters.codec === "all"}
            onClick={() => onChange({ ...filters, status: "all", codec: "all" })}
            type="button"
          >
            Alle media
          </button>
          <button
            aria-pressed={filters.status === "non-av1"}
            onClick={() => onChange(applyStatusFilter(filters, "non-av1"))}
            type="button"
          >
            Nog om te zetten
          </button>
          <button
            aria-pressed={filters.status === "av1" || filters.codec === "av1"}
            onClick={() => onChange(applyStatusFilter(filters, "av1"))}
            type="button"
          >
            Reeds AV1
          </button>
        </div>
        {/* Hybride v3: the codec choice stands in the row, as in the mockup; the refinements stay behind Filters. */}
        <label className="bib-field bib-field--codec">
          <span className="ds-visually-hidden">Videocodec</span>
          <select value={filters.codec === "all" ? filters.status : filters.codec} onChange={(event) => onChange(event.target.value === "non-av1"
            ? { ...filters, codec: "all", status: "non-av1" }
            : applyCodecFilter(filters, event.target.value as DashboardFilters["codec"]))}>
            <option value="all">Alle codecs</option>
            <option value="non-av1">Alle niet-AV1</option>
            <option value="h265">H265 / HEVC</option>
            <option value="h264">H264 / AVC</option>
            <option value="other">Andere videocodecs</option>
            <option value="av1">AV1 aanwezig</option>
            <option value="unknown">Codec onbekend</option>
          </select>
        </label>
        <div className="bib-extra">
        {hasSecondaryToggle ? (
          <button
            aria-expanded={showSecondaryFilters}
            className="bib-chip"
            onClick={() => setShowSecondaryFilters((current) => !current)}
            type="button"
          >
            {showSecondaryFilters ? "Minder filters" : "Meer filters"}
          </button>
        ) : null}
        {/* Where the Bron/Type button already is called "Meer filters", the refinements keep their own name. */}
        <LibraryRefinementControls filters={filters} onChange={onChange} summary={!hasSecondaryToggle ? "Meer filters" : undefined} />
        </div>
        </div>
        <label className="bib-field bib-field--search">
          <span className="ds-visually-hidden">Titel zoeken</span>
          <Icon icon={Search} />
          <input
            value={filters.search}
            onChange={(event: ChangeEvent<HTMLInputElement>) => update("search", event.target.value)}
            placeholder="Titel zoeken…"
            type="search"
          />
        </label>
        <div className="bib-filters__more bib-sort" id={`${filtersId}-sort`}>
        {ranking}

        <label className="bib-field">
          <span className="ds-visually-hidden">Sorteren</span>
          <select value={filters.sort} onChange={(event) => update("sort", event.target.value as DashboardFilters["sort"])}>
            <option value="default">Aanbevolen volgorde</option>
            <option value="title">Titel</option>
            <option value="priority">Prioriteit</option>
            <option value="size">Bestandsgrootte</option>
            <option value="updated">Recent bijgewerkt</option>
            <option value="codec">Codec</option>
          </select>
        </label>
        <button
          className="bib-chip"
          onClick={() => update("direction", filters.direction === "asc" ? "desc" : "asc")}
          type="button"
          aria-label={`${filters.direction === "asc" ? "Aflopend" : "Oplopend"} sorteren`}
        >
          {filters.direction === "asc" ? "Oplopend" : "Aflopend"}
        </button>
        </div>
      </div>
      {hasSecondaryToggle && showSecondaryFilters ? (
        <div className="bib-filters__secondary">
          {showSourceFilter ? sourceSelect : null}
          {showMediaTypeFilter ? mediaTypeSelect : null}
        </div>
      ) : null}
      {/* One row holds what narrows the list: the active filters (the search stays in its own field), the saved views
          and the reset. Nothing active and nothing saved: no row. */}
      {hasActiveFilters || personalViews.length > 0 ? (
        <div className="bib-chips bib-chips--line">
          {activeFilterChips.some((chip) => chip.key !== "search") ? (
            <div className="bib-chips" role="group" aria-label="Actieve filters">
              {activeFilterChips.filter((chip) => chip.key !== "search").map((chip) => (
                <button
                  aria-label={chip.removeLabel}
                  className="bib-chip"
                  key={chip.key}
                  onClick={() => clearFilter(chip.key)}
                  type="button"
                >
                  <span>{chip.label}</span>
                  <span className="bib-chip__value">{chip.value}</span>
                  <span aria-hidden="true">×</span>
                </button>
              ))}
            </div>
          ) : null}
          <div className="bib-chips" role="group" aria-label="Mijn filterweergaven">
            <span>Mijn weergaven</span>
            {hasActiveFilters ? (
              <button className="bib-chip bib-chip--plain" onClick={savePersonalView} type="button">
                Huidige weergave opslaan
              </button>
            ) : null}
            {personalViews.map((view) => (
              <span className="bib-preset" key={view.id}>
                <button className="bib-chip" onClick={() => onChange(view.filters)} type="button">
                  {view.label}
                </button>
                <button aria-label={`Verwijder opgeslagen weergave ${view.label}`} className="bib-chip bib-chip--short" onClick={() => removePersonalView(view.id)} type="button">
                  ×
                </button>
              </span>
            ))}
          </div>
          {/* Nothing to reset without an active filter: no button then. */}
          {hasActiveFilters ? (
            <button className="ds-button bib-filters__reset" onClick={onReset} type="button">
              Filters wissen
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="bib-filters__foot">
        <p aria-live="polite">{loading ? "Filter wordt toegepast…" : visibleCount === totalCount
          ? `${formatCount(visibleCount)} ${entityLabel}`
          : `${formatCount(visibleCount)} resultaten van ${formatCount(totalCount)} ${entityLabel}`}</p>
        {/* Hybride v3: the view switch stands with the count, so the filter row keeps the mockup's one line. */}
        {viewSlot}
      </div>
    </section>
  );
}
