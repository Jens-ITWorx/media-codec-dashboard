import { useEffect, useState } from "react";
import { fetchMediaWorkspace, fetchSeriesWorkspace } from "../lib/api";
import { DEFAULT_FILTERS } from "../lib/dashboardDefaults";
import { toArtworkProxyUrl } from "../lib/artwork";
import { formatCount } from "../lib/formatters";
import { PosterThumb } from "./ui";
import "./LibraryWorkspaceRegie.css";

type Results = { items: Array<{ id: string; title: string; subtitle: string; poster: string | null }>; total: number };

function SearchGroup({ query, scope, onSelect }: { query: string; scope: "films" | "series"; onSelect: (scope: "films" | "series", search: string, selectedId?: string) => void }) {
  const [result, setResult] = useState<Results | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [pending, setPending] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setError(null); setPending(true);
    const request = scope === "films"
      ? fetchMediaWorkspace({ workspace: "films", filters: { ...DEFAULT_FILTERS, search: query }, selectedId: null, limit: 12, signal: controller.signal }).then((data) => ({ total: data.visibleCount, items: data.items.map((item) => ({ id: String(item.id), title: item.title, subtitle: `${item.codecNormalized?.toUpperCase() ?? "Codec onbekend"} · ${item.resolution ?? "Resolutie onbekend"}`, poster: item.posterUrl ?? null })) }))
      : fetchSeriesWorkspace({ ...DEFAULT_FILTERS, search: query, selectedId: null, includeItems: false, limit: 12, signal: controller.signal }).then((data) => ({ total: data.visibleCount, items: data.series.map((item) => ({ id: item.id, title: item.title, subtitle: `${formatCount(item.episodeCount)} afleveringen`, poster: item.posterUrl ?? null })) }));
    void request.then((data) => { if (!controller.signal.aborted) { setResult(data); setPending(false); } }).catch((failure: unknown) => { if (!controller.signal.aborted) setPending(false); if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Zoeken is niet beschikbaar"); });
    return () => controller.abort();
  }, [query, scope, retry]);
  const collection = scope === "films" ? "Films" : "Series";
  return <section className="bib-results"><h3 className="bib-results__head">{collection} <span className="bib-results__count">{result ? formatCount(result.total) : ""}</span></h3>
    {error ? <p className="bib-results__state" role="alert">{error} <button className="ds-button" type="button" onClick={() => setRetry((value) => value + 1)}>Opnieuw proberen</button></p> : pending ? <p className="bib-results__state" role="status">Zoeken…</p> : null}
    {!pending && result?.total === 0 ? <p className="bib-results__state">Geen titel gevonden in {collection}. Probeer een ander deel van de naam.</p> : null}
    {result?.items.map((item) => <button key={item.id} type="button" onClick={() => onSelect(scope, item.title, item.id)} className="bib-result"><PosterThumb src={toArtworkProxyUrl(item.poster, "thumb")} title={item.title} /><span className="bib-cell"><span className="bib-cell__name">{item.title}</span><span className="bib-cell__text">{item.subtitle}</span></span><span className="bib-result__go">Opent in {collection}</span></button>)}
    {result && result.total > result.items.length ? <button className="ds-button" type="button" onClick={() => onSelect(scope, query)}>Alle {formatCount(result.total)} resultaten bekijken in {collection}</button> : null}
  </section>;
}

/** The results of a search in all media, under the form of the search dialog: films and series, a page of each. */
export function LibrarySearchResults({ query, scope = "all", onSelect }: { query: string; scope?: "all" | "films" | "series"; onSelect: (scope: "films" | "series", search: string, selectedId?: string) => void }) {
  return <div className="rk-search-results" aria-live="polite">
    <p className="rk-search-results__query">Resultaten voor “{query || "alle media"}”</p>
    {scope !== "series" ? <SearchGroup query={query} scope="films" onSelect={onSelect} /> : null}
    {scope !== "films" ? <SearchGroup query={query} scope="series" onSelect={onSelect} /> : null}
  </div>;
}
