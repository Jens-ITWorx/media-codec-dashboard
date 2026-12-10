import type { LedgerFilters } from "../lib/types";
import { formatDateTime, formatCodec } from "../lib/formatters";
import { Skeleton } from "./ui";
import { useLedgerAttempts } from "../hooks/useLedgerAttempts";
import "./LedgerWorkspaceRegie.css";

const labels: Record<string, string> = { completed: "Afgerond", retained: "Bewust behouden", failed: "Mislukt", processing: "Bezig", queued: "In wachtrij" };
const dateValue = (value?: string, before = false) => value ? new Date(Date.parse(value) - (before ? 86400000 : 0)).toISOString().slice(0, 10) : "";
const dateBoundary = (value: string, before = false) => value ? new Date(Date.parse(`${value}T00:00:00Z`) + (before ? 86400000 : 0)).toISOString() : undefined;

export function LedgerAttempts({ filters, onFiltersChange }: { filters: LedgerFilters; onFiltersChange: (filters: LedgerFilters) => void }) {
  const state = useLedgerAttempts(filters);
  const items = state.data?.items ?? [];
  return <section className="gs-current" aria-labelledby="attempts-heading">
    <header className="gs-head"><div><h2 id="attempts-heading">Alle verwerkingspogingen</h2><p>Elke geregistreerde poging, ook van vervangen of verwijderde bronnen. Afgerond is de taakstatus; het bewijst niet dat de huidige versie geverifieerd is. Besparing staat bij Huidige resultaten.</p></div><button className="ds-button" type="button" disabled={state.busy} onClick={() => void state.refresh()}>Pogingen vernieuwen</button></header>
    <div className="gs-filters gs-filters--attempts"><div className="gs-filters__row">
      <label className="gs-field"><span>Status poging</span><select value={filters.attemptOutcome ?? ""} onChange={event => onFiltersChange({ ...filters, attemptOutcome: event.target.value as LedgerFilters["attemptOutcome"] || undefined })}><option value="">Alle statussen</option>{Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label className="gs-field"><span>Foutcategorie</span><select value={filters.failureCode ?? ""} onChange={event => onFiltersChange({ ...filters, failureCode: event.target.value || undefined })}><option value="">Alle foutcategorieën</option>{Array.from(new Set([...(state.data?.failureCodes ?? []), ...(filters.failureCode ? [filters.failureCode] : [])])).map(code => <option key={code} value={code}>{code === "unspecified" ? "Niet vastgelegd" : code}</option>)}</select></label>
      <label className="gs-field gs-field--search"><span>Zoek poging</span><input type="search" maxLength={200} value={filters.search ?? ""} placeholder="Titel, pad of poging-ID" onChange={event => onFiltersChange({ ...filters, search: event.target.value || undefined })} /></label>
      <label className="gs-field"><span>Vanaf (UTC)</span><input type="date" value={dateValue(filters.completedFrom)} onChange={event => onFiltersChange({ ...filters, completedFrom: dateBoundary(event.target.value) })} /></label>
      <label className="gs-field"><span>Tot en met (UTC)</span><input type="date" value={dateValue(filters.completedBefore, true)} onChange={event => onFiltersChange({ ...filters, completedBefore: dateBoundary(event.target.value, true) })} /></label>
      <label className="gs-field"><span>Volgorde</span><select value={filters.direction ?? "desc"} onChange={event => onFiltersChange({ ...filters, direction: event.target.value as "asc" | "desc" })}><option value="desc">Nieuwste activiteit eerst</option><option value="asc">Oudste activiteit eerst</option></select></label>
      <button className="ds-button" type="button" onClick={() => onFiltersChange({ view: "attempts" })}>Filters wissen</button>
    </div></div>
    <p className="gs-hint">De datum is het afrondmoment, of anders de laatste taakupdate. Dit zijn dezelfde UTC-daggrenzen en pogingen als in Inzichten.</p>
    {state.error && <div className={state.data ? "gs-error gs-error--stale" : "gs-error"} role="alert"><p>{state.error}{state.data ? " De laatst geladen pagina blijft zichtbaar." : ""}</p></div>}
    {!state.data && !state.error && <div className="gs-loading"><Skeleton label="Pogingen laden…" lines={8} /></div>}
    {state.data && <p className="gs-count" role="status">{items.length ? state.offset + 1 : 0}–{state.offset + items.length} van {state.data.page.total} pogingen</p>}
    {state.data && !items.length && <p className="gs-hint">{state.offset > 0 ? "Deze pagina is leeg. Ga naar de vorige pagina." : "Geen pogingen voor deze selectie."}</p>}
    <div className="gs-attempts" role="list" aria-label="Verwerkingspogingen">{items.map(item => <article key={item.id} className="gs-attempt" role="listitem">
      <div className="gs-cell"><span className="gs-cell__name">{item.title}</span><span className="gs-cell__path">{item.sourcePath}</span></div>
      <div className="gs-cell"><span className="gs-cell__name">{labels[item.outcome] ?? item.outcome}</span><span className="gs-cell__text">{formatCodec(item.sourceCodec) ?? "Onbekend"} → {formatCodec(item.outputCodec) ?? "Niet vastgelegd"}</span></div>
      <div className="gs-cell"><span>{formatDateTime(item.activityAt)}</span><span className="gs-cell__text">{item.completedAt ? "Afrondmoment" : "Laatste taakupdate"}</span></div>
      {/* A failure is never hidden behind a click: its recorded reason stands in the row. */}
      {item.outcome === "failed" ? <p className="gs-attempt__reason">{item.detail ?? "Geen aanvullende reden vastgelegd."}</p> : null}
      <details><summary>Reden en poging-ID</summary><p>{item.detail ?? "Geen aanvullende reden vastgelegd."}</p><p>{item.failureCode ?? "Geen foutcategorie"}{item.failureStage ? ` · ${item.failureStage}` : ""}</p><code>{item.id}</code></details>
    </article>)}</div>
    <footer className="gs-pager"><button className="ds-button" type="button" disabled={state.offset === 0 || state.busy} onClick={state.previous}>Vorige pagina</button><span>Pagina {state.offset / 50 + 1} · maximaal 50 pogingen</span><button className="ds-button" type="button" disabled={!state.data?.page.hasMore || state.busy} onClick={state.next}>Volgende pagina</button></footer>
  </section>;
}
