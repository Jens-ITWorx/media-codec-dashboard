import type { DashboardFilters } from "../lib/types";
import { LIBRARY_FACETS } from "../lib/libraryRefinements";

const DEFAULT_SUMMARY = "Beeldformaat, afspelen, bronkwaliteit en importperiode";

/** The picture, playback, source-quality and import-period filters, behind one disclosure. */
export function LibraryRefinementControls({ filters, onChange, summary = DEFAULT_SUMMARY }: { filters:DashboardFilters; onChange:(filters:DashboardFilters)=>void; summary?: string }) {
  return <details className="bib-refine"><summary title={summary === DEFAULT_SUMMARY ? undefined : DEFAULT_SUMMARY}>{summary}</summary>
    <div className="bib-refine__grid">
      {(Object.entries(LIBRARY_FACETS) as Array<[keyof typeof LIBRARY_FACETS, (typeof LIBRARY_FACETS)[keyof typeof LIBRARY_FACETS]]>).map(([key,facet]) => <label className="bib-field" key={key}><span>{facet.label}</span><select value={filters[key] ?? "all"} onChange={event => onChange({...filters,[key]:event.target.value === "all" ? undefined : event.target.value, ...(key === "imported" && event.target.value === "unknown" ? {importedFrom:undefined,importedTo:undefined} : {})})}>{Object.entries(facet.options).map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label>)}
      <label className="bib-field"><span>Geïmporteerd vanaf (UTC)</span><input type="date" value={filters.importedFrom ?? ""} max={filters.importedTo} onChange={event=>onChange({...filters,importedFrom:event.target.value || undefined, imported:event.target.value && filters.imported === "unknown" ? "known" : filters.imported})} /></label>
      <label className="bib-field"><span>Tot en met (UTC)</span><input type="date" value={filters.importedTo ?? ""} min={filters.importedFrom} onChange={event=>onChange({...filters,importedTo:event.target.value || undefined, imported:event.target.value && filters.imported === "unknown" ? "known" : filters.imported})} /></label>
    </div><p>De periode telt hele UTC-dagen. Afspeelstatus komt uit het profielbewijs van de huidige bestandsversie. “Geen Dolby Vision” is geen algemene apparaatcompatibiliteitsgarantie. Onbekende gegevens vallen alleen onder hun eigen categorie. <a href="/quality?view=playback">Bekijk de profielcontrole</a>.</p>
  </details>;
}
