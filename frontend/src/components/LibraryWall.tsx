import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from "react";

import { useSpineColors } from "../hooks/useSpineColors";
import { toArtworkProxyUrl } from "../lib/artwork";
import { countWords, formatCount } from "../lib/formatters";
import type { LibraryWallPayload, WallFilm } from "../lib/types";
import { capColor, matchesWall, packWall, todoTotal as todoOf, toWallEntries, wallColumns, wallMaxColumns, type WallEntry, type WallFilters as Filters, type WallKind, type WallShelf } from "../lib/wall";
import { EMPTY_TITLES, UNSYNCED_LIBRARY_TEXT } from "./LibraryListPanel";
import { EmptyState } from "./ui";
import { WallFilters, activeWallFilters } from "./WallFilters";
import "./LibraryWall.css";

const TB = 1e12;
const GB = 1e9;
/** Shelves drawn while the wall is measured for the first time. */
const GHOST_SHELVES = 12;
/** Room under the top of the cabinet that is not niches: its padding, the bay headings and the legend. */
const BELOW_CABINET = 96;
const PHONE = 780;

const one = new Intl.NumberFormat("nl-BE", { maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat("nl-BE", { maximumFractionDigits: 0 });
const shelfTb = new Intl.NumberFormat("nl-BE", { minimumFractionDigits: 1, maximumFractionDigits: 2 });

/** A size as people say it: terabytes from 1 TB, otherwise whole gigabytes. */
function size(bytes: number): string {
  return bytes >= TB ? `${one.format(bytes / TB)} TB` : `${whole.format(bytes / GB)} GB`;
}

const av1Of = (entry: WallEntry) => (entry.kind === "film" ? ((entry.source as WallFilm).codec === "av1" ? entry.bytes : 0) : "av1Bytes" in entry.source ? entry.source.av1Bytes : 0);
const percent = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 100) : 0);

/** The height of a spine is decoration: the title picks it, between 62 and 94 % of the niche. */
function heightShare(title: string): number {
  let hash = 0;
  for (const char of title) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return 0.62 + (hash % 33) / 100;
}

const CODEC: Record<WallFilm["codec"], string> = { av1: "AV1", h265: "HEVC", h264: "H.264", other: "andere codec", unknown: "codec onbekend" };

function tipOf(entry: WallEntry, continued: boolean): string {
  const name = continued ? `${entry.title} (vervolg)` : entry.title;
  if (entry.kind === "film") {
    const film = entry.source as WallFilm;
    return [name, size(entry.bytes), CODEC[film.codec], film.resolution].filter(Boolean).join(" · ");
  }
  const episodes = "episodes" in entry.source ? entry.source.episodes : 0;
  return `${name} · ${size(entry.bytes)} · ${formatCount(episodes)} afl. · ${percent(av1Of(entry), entry.bytes)} % AV1`;
}

function shelfName(shelf: WallShelf, hits: number | null): string {
  const todo = shelf.todoCount > 0 ? `${formatCount(shelf.todoCount)} nog om te zetten` : "niets nog om te zetten";
  const base = `Plank ${shelf.number}, ${shelf.kind === "film" ? "films" : "series"}, ${countWords(shelf.titles, "titel", "titels")}, ${shelfTb.format(shelf.bytes / TB)} TB, ${todo}`;
  return hits === null ? base : `${base}, ${formatCount(hits)} ${hits === 1 ? "past" : "passen"}`;
}

function Sentence({ entries, kind, shelves }: { entries: WallEntry[]; kind: WallKind; shelves: number }) {
  const noun = kind === "film" ? "films" : "series";
  const sum = (list: WallEntry[], of: (entry: WallEntry) => number) => list.reduce((total, entry) => total + of(entry), 0);
  const total = sum(entries, (entry) => entry.bytes);
  const todo = sum(entries, todoOf);
  const h264 = sum(entries, (entry) => entry.todo.h264);
  const older = h264 + sum(entries, (entry) => entry.todo.other);
  return (
    <>
      <b>{countWords(entries.length, kind === "film" ? "film" : "serie", noun)}</b> op {countWords(shelves, "plank", "planken")}.{" "}
      {percent(sum(entries, av1Of), total)} % staat al in AV1;{" "}
      <span>{todo > 0 ? `nog ${size(todo)} wacht${older > 0 ? `, waarvan ${size(older)} in H.264${older > h264 ? " of ouder" : ""}` : ""}.` : "er wacht niets meer."}</span>
    </>
  );
}

function FilteredSentence({ entries, filters, kind }: { entries: WallEntry[]; filters: Filters; kind: WallKind }) {
  const matches = entries.filter((entry) => matchesWall(entry, filters));
  const bytes = matches.reduce((total, entry) => total + entry.bytes, 0);
  const todo = matches.reduce((total, entry) => total + todoOf(entry), 0);
  const rest = todo > 0 && todo < bytes ? `, waarvan ${size(todo)} nog om te zetten` : todo > 0 ? ", alles nog om te zetten" : "";
  return (
    <>
      <b>{formatCount(matches.length)} van {formatCount(entries.length)} {kind === "film" ? "films" : "series"} {matches.length === 1 ? "past" : "passen"}</b>, samen {size(bytes)}{rest}.{" "}
      <span>De rest staat gedimd op zijn plek.</span>
    </>
  );
}

function unsizedLine(unsized: LibraryWallPayload["unsized"]): string | null {
  const parts = [
    unsized.films > 0 ? countWords(unsized.films, "film", "films") : null,
    unsized.episodes > 0 ? countWords(unsized.episodes, "aflevering", "afleveringen") : null,
  ].filter((part): part is string => part !== null);
  if (parts.length === 0) return null;
  const single = parts.length === 1 && (unsized.films + unsized.episodes === 1);
  return `${parts.join(" en ")} zonder bekende grootte ${single ? "staat" : "staan"} niet op de wand.`;
}

type TipHandle = { show: (text: string, x: number, y: number) => void; hide: () => void };

/** The tooltip owns its state: following the mouse never draws the wall (some 2,000 spines) again. */
const WallTip = forwardRef<TipHandle>(function WallTip(_, ref) {
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  useImperativeHandle(ref, () => ({ show: (text, x, y) => setTip({ text, x, y }), hide: () => setTip(null) }), []);
  return tip ? <div aria-hidden="true" className="wall-tip" style={{ left: tip.x, top: tip.y }}>{tip.text}</div> : null;
});

/**
 * De wand: one cabinet per kind, 1 TB per shelf, every spine as thick as its size and coloured by its poster. Each
 * shelf is one button (roving tabindex); the spines are decoration. Filters dim what does not match and keep the
 * cabinet in shape. Kind and filters belong to the route; the wall measures its own width and the height below it.
 */
export function LibraryWall({ data, error, filters, isLoading, kind, onFilters, onKind, onOpenList, onRetry, onZoom }: {
  data: LibraryWallPayload | null;
  error: string | null;
  isLoading: boolean;
  kind: WallKind;
  filters: Filters;
  onKind: (kind: WallKind) => void;
  onFilters: (filters: Filters) => void;
  onRetry: () => void;
  onZoom: (shelf: number, titleKey: string | null) => void;
  onOpenList: (kind: "films" | "series") => void;
}) {
  const id = useId();
  const rootRef = useRef<HTMLElement>(null);
  const cabinetRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const shelfRefs = useRef(new Map<number, HTMLButtonElement>());
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const [focus, setFocus] = useState({ kind, index: 0 });
  const tipRef = useRef<TipHandle>(null);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const measure = () => {
      const top = cabinetRef.current?.getBoundingClientRect().top ?? 0;
      const width = root?.clientWidth || window.innerWidth;
      const height = Math.max(300, Math.round(window.innerHeight - top - BELOW_CABINET));
      setRoom((current) => (current.width === width && current.height === height ? current : { width, height }));
    };
    measure();
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (root) observer?.observe(root);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, []);

  // A tip about a spine of another kind or of the old filters would be stale.
  useEffect(() => tipRef.current?.hide(), [kind, filters]);

  const all = useMemo(() => (data ? toWallEntries(data) : null), [data]);
  const entries = useMemo(() => (all ? (kind === "film" ? all.films : all.series) : []), [all, kind]);
  const shelves = useMemo(() => packWall(entries, kind), [entries, kind]);
  const colorOf = useSpineColors(entries.map((entry) => toArtworkProxyUrl(entry.posterUrl, "thumb")));
  const filtered = activeWallFilters(filters) > 0;
  const phone = room.width > 0 && room.width <= PHONE;
  const count = data ? shelves.length : GHOST_SHELVES;
  const layout = wallColumns(count, room.height || 600, phone ? 1 : wallMaxColumns(room.width || window.innerWidth));
  const focusIndex = focus.kind === kind ? Math.min(focus.index, Math.max(0, shelves.length - 1)) : 0;
  const plural = kind === "film" ? "films" : "series";
  const unsized = data ? unsizedLine(data.unsized) : null;
  // A kind without titles and without unsized ones did not come through; when neither did, the library is empty.
  const missing = (of: WallKind) => Boolean(data && all && (of === "film" ? all.films.length === 0 && data.unsized.films === 0 : all.series.length === 0 && data.unsized.episodes === 0));
  const empty = missing("film") && missing("serie");

  const moveTo = (index: number) => {
    const next = Math.min(shelves.length - 1, Math.max(0, index));
    setFocus({ kind, index: next });
    shelfRefs.current.get(next)?.focus();
  };
  const onShelfKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const target = { ArrowDown: index + 1, ArrowUp: index - 1, ArrowRight: index + layout.rows, ArrowLeft: index - layout.rows, Home: 0, End: shelves.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    if (target >= 0 && target < shelves.length) moveTo(target);
  };
  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = ({ ArrowRight: "other", ArrowDown: "other", ArrowLeft: "other", ArrowUp: "other", Home: "film", End: "serie" } as const)[event.key];
    if (!next) return;
    event.preventDefault();
    const chosen: WallKind = next === "other" ? (kind === "film" ? "serie" : "film") : next;
    onKind(chosen);
    tabRefs.current[chosen === "film" ? 0 : 1]?.focus();
  };
  const showTip = (event: MouseEvent, text: string) => tipRef.current?.show(text, event.clientX, event.clientY);

  const spine = (shelf: WallShelf, part: WallShelf["spines"][number], index: number) => {
    const { entry } = part;
    const height = Math.round(layout.nicheHeight * heightShare(entry.title));
    const todo = todoOf(entry);
    const classes = ["wall-spine"];
    const style: Record<string, string> = { "--wall-w": `${((part.bytes / TB) * 100).toFixed(4)}%`, "--wall-h": `${height}px`, "--wall-spine": colorOf(toArtworkProxyUrl(entry.posterUrl, "thumb"), entry.title).background };
    if (entry.unknown) classes.push("wall-spine--unknown");
    if (todo > 0) {
      classes.push("wall-spine--todo");
      if (capColor(entry) === "h264") classes.push("wall-spine--h264");
      style["--wall-cap"] = `${entry.kind === "film" ? 5 : Math.max(4, Math.round((todo / entry.bytes) * height))}px`;
    }
    if (filtered && !matchesWall(entry, filters)) classes.push("wall-spine--dim");
    return (
      <span
        aria-hidden="true"
        className={classes.join(" ")}
        data-key={entry.key}
        key={`${entry.key}:${index}`}
        onClick={(event) => {
          event.stopPropagation();
          onZoom(shelf.number, entry.key);
        }}
        onMouseLeave={() => tipRef.current?.hide()}
        onMouseMove={(event) => showTip(event, tipOf(entry, part.continued))}
        style={style as CSSProperties}
      />
    );
  };

  const slot = (index: number) => {
    const shelf = data ? shelves[index] : undefined;
    if (!shelf) {
      // Free room at the end of the last bay, or a ghost shelf while the wall is measured.
      return (
        <div aria-hidden="true" className="wall-shelf wall-shelf--free" key={`free-${index}`} title={data ? "Vrije ruimte" : undefined}>
          <span className="wall-niche" />
          <span className="wall-board" />
        </div>
      );
    }
    const hits = filtered ? new Set(shelf.spines.filter((part) => matchesWall(part.entry, filters)).map((part) => part.entry.key)).size : null;
    return (
      <button
        aria-label={shelfName(shelf, hits)}
        className={hits ? "wall-shelf wall-shelf--hit" : "wall-shelf"}
        key={shelf.number}
        onClick={() => onZoom(shelf.number, null)}
        onFocus={() => setFocus({ kind, index })}
        onKeyDown={(event) => onShelfKey(event, index)}
        ref={(element) => {
          if (element) shelfRefs.current.set(index, element);
          else shelfRefs.current.delete(index);
        }}
        tabIndex={index === focusIndex ? 0 : -1}
        type="button"
      >
        <span aria-hidden="true" className="wall-shelf__nr">{hits ? `${shelf.number} · ${hits}` : shelf.number}</span>
        <span className="wall-niche">{shelf.spines.map((part, at) => spine(shelf, part, at))}</span>
        <span className="wall-board" />
      </button>
    );
  };

  const bays = Array.from({ length: layout.columns }, (_, column) => {
    const first = column * layout.rows;
    const own = data ? shelves.slice(first, first + layout.rows) : [];
    return (
      <div className="wall-bay" key={column}>
        <p aria-hidden="true" className="wall-bay__head">
          {own.length > 0 ? <><b>{own.length > 1 ? `${first + 1}–${first + own.length}` : first + 1}</b> {size(own.reduce((total, shelf) => total + shelf.bytes, 0))}</> : " "}
        </p>
        {Array.from({ length: layout.rows }, (_, row) => slot(first + row))}
      </div>
    );
  });

  const tabs: [WallKind, string, number | undefined][] = [["film", "Films", data?.totals.films.bytes], ["serie", "Series", data?.totals.series.bytes]];

  const errorBlock = error ? (
    <div className="library-wall__error" role="alert">
      <p><b>De wand kon niet worden opgemeten</b> <span>{error}</span></p>
      <button className="wall-link" onClick={onRetry} type="button">Opnieuw</button>
    </div>
  ) : null;

  if (empty) {
    return (
      <section aria-label="De wand" className="library-wall" ref={rootRef}>
        {errorBlock}
        <EmptyState title={EMPTY_TITLES.unsynced}>{UNSYNCED_LIBRARY_TEXT}</EmptyState>
      </section>
    );
  }

  return (
    <section aria-label="De wand" className="library-wall" ref={rootRef}>
      <header className="library-wall__head">
        <div aria-label="Soort" className="wall-kinds" role="tablist">
          {tabs.map(([value, label, bytes], index) => (
            <button
              aria-controls={`${id}-panel`}
              aria-selected={kind === value}
              className="wall-kind"
              id={`${id}-tab-${value}`}
              key={value}
              onClick={() => onKind(value)}
              onKeyDown={onTabKey}
              ref={(element) => { tabRefs.current[index] = element; }}
              role="tab"
              tabIndex={kind === value ? 0 : -1}
              type="button"
            >
              <b>{label}</b> <span>{missing(value) ? "niet beschikbaar" : data && bytes !== undefined ? size(bytes) : "—"}</span>
            </button>
          ))}
        </div>
        <p className="library-wall__sentence">
          {!all ? "—" : filtered ? <FilteredSentence entries={entries} filters={filters} kind={kind} /> : <Sentence entries={entries} kind={kind} shelves={shelves.length} />}
        </p>
        <div className="library-wall__aside">
          {data ? <p>van {size(data.totals.bytes)} in de hele bibliotheek</p> : null}
          <button className="wall-link" onClick={() => onOpenList(plural)} type="button">{`Alle ${plural} als lijst`}</button>
        </div>
      </header>
      {unsized && data ? (
        <p className="library-wall__note">
          <span>{unsized}</span>{" "}
          <button className="wall-link" onClick={() => onOpenList(data.unsized.films > 0 ? "films" : "series")} type="button">Naar de lijst</button>
        </p>
      ) : null}
      {errorBlock}
      <div aria-labelledby={`${id}-tab-${kind}`} className="library-wall__panel" id={`${id}-panel`} role="tabpanel">
        {missing(kind) ? <p className="library-wall__missing">{kind === "film" ? "Films" : "Series"} niet beschikbaar</p> : <>
        <WallFilters filters={filters} folded={phone} hasUnknown={entries.some((entry) => entry.hasUnknown)} kind={kind} onFilters={onFilters} />
        <div
          aria-hidden={data ? undefined : true}
          className={filtered ? "wall-cabinet wall-cabinet--filtered" : "wall-cabinet"}
          ref={cabinetRef}
          style={{ "--wall-columns": layout.columns, "--wall-niche": `${layout.nicheHeight}px` } as CSSProperties}
        >
          {bays}
        </div>
        <p className="wall-legend">
          <span><i aria-hidden="true" className="wall-key" />Nog in HEVC</span>
          <span><i aria-hidden="true" className="wall-key wall-key--h264" />Nog in H.264 of ouder</span>
          <span>Zonder kapje: al in AV1</span>
          {entries.some((entry) => entry.unknown) ? <span><i aria-hidden="true" className="wall-key wall-key--unknown" />Open omtrek: codec onbekend</span> : null}
          <span className="wall-legend__scale">Elke plank houdt 1 TB · dikte is grootte op schijf · kleur komt van de poster</span>
        </p>
        </>}
      </div>
      <WallTip ref={tipRef} />
    </section>
  );
}
