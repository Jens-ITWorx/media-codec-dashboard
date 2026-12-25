import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";

import { useMotionAllowed } from "../hooks/useMotionAllowed";
import { useSpineColors } from "../hooks/useSpineColors";
import { toArtworkProxyUrl } from "../lib/artwork";
import { countWords, formatCount } from "../lib/formatters";
import type { WallFilm, WallSeries } from "../lib/types";
import { capColor, matchesWall, spineWidth, todoTotal as todoOf, zoomScale, type WallEntry, type WallFilters as Filters, type WallShelf } from "../lib/wall";
import { WallFilters, activeWallFilters } from "./WallFilters";
import "./ShelfZoom.css";

const TB = 1e12;
const GB = 1e9;
const PHONE = 780;
/** Below this width a spine carries no text; above WIDE its title lies down, as on a box set. */
const THIN = 21;
const WIDE = 110;

const one = new Intl.NumberFormat("nl-BE", { maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat("nl-BE", { maximumFractionDigits: 0 });
const twoTb = new Intl.NumberFormat("nl-BE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** A size with its unit: terabytes from 1 TB, otherwise gigabytes to one decimal. */
function amount(bytes: number): [string, string] {
  return bytes >= TB ? [one.format(bytes / TB), "TB"] : [one.format(bytes / GB), "GB"];
}
const size = (bytes: number) => amount(bytes).join(" ");

const filmOf = (entry: WallEntry) => (entry.kind === "film" ? (entry.source as WallFilm) : null);
const seriesOf = (entry: WallEntry) => (entry.kind === "serie" ? (entry.source as WallSeries) : null);
const av1Share = (series: WallSeries) => (series.bytes > 0 ? Math.round((series.av1Bytes / series.bytes) * 100) : 0);
const clamp = (low: number, value: number, high: number) => Math.min(high, Math.max(low, value));

function hash(title: string): number {
  let value = 0;
  for (const char of title) value = (value * 31 + char.charCodeAt(0)) >>> 0;
  return value;
}

function filmStatus(film: WallFilm): string {
  if (film.codec === "av1") return "al in AV1";
  if (film.codec === "h265") return "nog in HEVC";
  if (film.codec === "h264") return "nog in H.264";
  if (film.codec === "other") return "nog in andere codec";
  return "codec onbekend";
}

/** The status in words under the shelf. "Al in AV1" is muted, never green: green means "running now". */
function statusLine(entry: WallEntry): { text: string; done: boolean } {
  const film = filmOf(entry);
  if (film) {
    const words = filmStatus(film);
    return { text: words.charAt(0).toUpperCase() + words.slice(1), done: film.codec === "av1" };
  }
  const series = seriesOf(entry)!;
  const todo = todoOf(entry);
  if (todo > 0) return { text: `${av1Share(series)} % al in AV1 · nog ${whole.format(todo / GB)} GB`, done: false };
  if (entry.hasUnknown) return { text: `${av1Share(series)} % al in AV1 · de rest heeft een onbekende codec`, done: false };
  return { text: "Al in AV1", done: true };
}

function spineLabel(entry: WallEntry, continued: boolean): string {
  const name = continued ? `${entry.title} (vervolg)` : entry.title;
  const film = filmOf(entry);
  return `${name}, ${size(entry.bytes)}, ${film ? filmStatus(film) : `${av1Share(seriesOf(entry)!)} % AV1`}`;
}

function Facts({ shelf }: { shelf: WallShelf }) {
  const film = shelf.kind === "film";
  const titles = new Set(shelf.spines.map((part) => part.entry.key)).size;
  const unknown = shelf.spines.filter((part) => part.entry.hasUnknown && todoOf(part.entry) === 0).length;
  return (
    <p className="zoom-facts">
      <span><b>{formatCount(titles)}</b> {film ? (titles === 1 ? "film" : "films") : titles === 1 ? "serie" : "series"} · <b>{twoTb.format(shelf.bytes / TB)} TB</b></span>
      <span>
        {shelf.todoCount > 0 ? <><b>{formatCount(shelf.todoCount)}</b> nog om te zetten ({whole.format(shelf.todoBytes / GB)} GB)</>
          : unknown > 0 ? `Niets nog om te zetten; ${countWords(unknown, "titel", "titels")} met onbekende codec` : "Alles al in AV1"}
      </span>
    </p>
  );
}

/**
 * One shelf of De wand up close: the titles readable on their spines, the chosen title under the shelf. Shelf, title
 * and filters belong to the route; this component only reports. Without a title the first spine still to convert is
 * chosen (and kept while the shelf refreshes). Escape lets the choice go first, then goes back to the wall.
 */
export function ShelfZoom({ shelves, shelf, titleKey, columns, filters, hasUnknown, onFilters, onShelf, onTitle, onBack, onOpenDossier }: {
  shelves: WallShelf[];
  shelf: number;
  titleKey: string | null;
  columns: { rows: number; columns: number };
  filters: Filters;
  /** The kind has a title with an unknown codec: the filter offers "Onbekend", as on the wall. */
  hasUnknown: boolean;
  onFilters: (filters: Filters) => void;
  onShelf: (n: number) => void;
  onTitle: (key: string | null) => void;
  onBack: () => void;
  onOpenDossier: (entry: WallEntry) => void;
}) {
  const moving = useMotionAllowed();
  const railRef = useRef<HTMLDivElement | null>(null);
  // The rail as state too: it is missing while a shelf has vanished, and is measured from the moment it appears.
  const [rail, setRail] = useState<HTMLDivElement | null>(null);
  const attachRail = useCallback((element: HTMLDivElement | null) => {
    railRef.current = element;
    setRail(element);
  }, []);
  const spineRefs = useRef(new Map<number, HTMLButtonElement>());
  const [room, setRoom] = useState({ width: 0, height: typeof window === "undefined" ? 800 : window.innerHeight });
  const [view, setView] = useState<number | null>(null);
  const [focus, setFocus] = useState({ shelf, index: -1 });
  const [released, setReleased] = useState(false);
  const [auto, setAuto] = useState<{ shelf: number; key: string | null }>({ shelf: -1, key: null });

  // A shelf that vanished in a poll is said in words; there is no silent jump to another shelf.
  const index = shelves.findIndex((candidate) => candidate.number === shelf);
  const current = index >= 0 ? shelves[index] : undefined;
  const spines = current?.spines ?? [];
  const holds = (key: string | null) => key !== null && spines.some((part) => part.entry.key === key);

  // The default choice is taken once per shelf and kept while a poll reshuffles it.
  const keep = auto.shelf === shelf && holds(auto.key);
  const fallback = keep ? auto.key : (spines.find((part) => todoOf(part.entry) > 0) ?? spines[0])?.entry.key ?? null;
  if (!keep && (auto.shelf !== shelf || auto.key !== fallback)) setAuto({ shelf, key: fallback });

  // A title that left the library altogether falls back to the default choice.
  const known = titleKey !== null && shelves.some((candidate) => candidate.spines.some((part) => part.entry.key === titleKey));
  const chosenKey = released ? null : known ? titleKey : fallback;
  const chosenIndex = spines.findIndex((part) => part.entry.key === chosenKey);
  const picked = chosenKey === null ? null : shelves.flatMap((candidate) => candidate.spines).find((part) => part.entry.key === chosenKey)?.entry ?? null;
  const focusIndex = focus.shelf === shelf && focus.index >= 0 ? Math.min(focus.index, spines.length - 1) : Math.max(0, chosenIndex);

  const colorOf = useSpineColors(spines.map((part) => toArtworkProxyUrl(part.entry.posterUrl, "thumb")));
  const filtered = activeWallFilters(filters) > 0;
  const nicheHeight = Math.round(clamp(240, room.height * 0.4, 340));
  const scale = current ? zoomScale(current, Math.max(0, room.width - 20)) : 1;

  const measureView = () => {
    const rail = railRef.current;
    if (!rail) return;
    const next = rail.scrollWidth > rail.clientWidth + 4 ? Math.round((rail.clientWidth / rail.scrollWidth) * 100) : null;
    setView((value) => (value === next ? value : next));
  };

  useLayoutEffect(() => {
    const measure = () => {
      const width = rail?.clientWidth ?? 0;
      const height = window.innerHeight;
      setRoom((value) => (value.width === width && value.height === height ? value : { width, height }));
      measureView();
    };
    measure();
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (rail) observer?.observe(rail);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [rail]);

  useLayoutEffect(measureView, [current, scale]);

  // A new shelf starts with its own default choice.
  useEffect(() => setReleased(false), [shelf]);
  useEffect(() => {
    if (titleKey !== null) setReleased(false);
  }, [titleKey]);

  // A poll moved the chosen title to another shelf: follow it there (the title in the address wins).
  useEffect(() => {
    if (titleKey === null || holds(titleKey)) return;
    const home = shelves.find((candidate) => candidate.spines.some((part) => part.entry.key === titleKey));
    if (home && home.number !== shelf) onShelf(home.number);
  }, [shelves, shelf, titleKey]);

  const reveal = (element: HTMLElement | undefined) => element?.scrollIntoView?.({ inline: "nearest", block: "nearest", behavior: moving ? "smooth" : "instant" });

  useEffect(() => {
    if (chosenIndex >= 0) reveal(spineRefs.current.get(chosenIndex));
  }, [chosenKey, shelf]);

  // Opening the zoom puts the keyboard on the shelf, so the arrows and Escape work at once.
  useEffect(() => {
    spineRefs.current.get(focusIndex)?.focus({ preventScroll: true });
  }, []);

  const moveTo = (target: number) => {
    const next = clamp(0, target, spines.length - 1);
    setFocus({ shelf, index: next });
    const element = spineRefs.current.get(next);
    element?.focus({ preventScroll: true });
    reveal(element);
  };
  const choose = (at: number) => {
    setFocus({ shelf, index: at });
    setReleased(false);
    onTitle(spines[at]!.entry.key);
    reveal(spineRefs.current.get(at));
  };
  const onSpineKey = (event: KeyboardEvent<HTMLButtonElement>, at: number) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(at);
      return;
    }
    const target = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: spines.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    moveTo(target);
  };
  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    // A search field with text handles Escape itself (it clears the text).
    if (event.target instanceof HTMLInputElement && event.target.value !== "") return;
    event.preventDefault();
    if (chosenKey !== null) {
      setReleased(true);
      onTitle(null);
    } else onBack();
  };

  const kindName = current?.kind === "serie" ? "Series" : "Films";
  const back = <button className="ds-button zoom-back" onClick={onBack} type="button">← Hele wand</button>;
  if (!current) {
    return (
      <section aria-label="Plank van dichtbij" className="zoom" onKeyDown={(event) => event.key === "Escape" && onBack()}>
        <header className="zoom-head">{back}<p className="zoom-facts">Deze plank staat niet meer op de wand.</p></header>
      </section>
    );
  }

  const spine = (part: WallShelf["spines"][number], at: number) => {
    const { entry } = part;
    const width = spineWidth(part.bytes, scale);
    const height = Math.round(nicheHeight * (0.68 + (hash(entry.title) % 27) / 100));
    const wide = width > WIDE;
    const thin = width < THIN;
    const todo = todoOf(entry);
    const color = colorOf(toArtworkProxyUrl(entry.posterUrl, "thumb"), entry.title);
    const classes = ["zoom-spine"];
    const style: Record<string, string> = {
      "--zoom-w": `${width}px`,
      "--zoom-h": `${height}px`,
      "--zoom-fs": `${(wide ? clamp(20, width * 0.09, 40) : clamp(13, width * 0.62, 22)).toFixed(1)}px`,
      "--zoom-spine": color.background,
      "--zoom-ink": color.text,
    };
    if (wide) classes.push("zoom-spine--wide");
    if (thin) classes.push("zoom-spine--thin");
    if (entry.unknown) classes.push("zoom-spine--unknown");
    if (todo > 0) {
      classes.push("zoom-spine--todo");
      if (capColor(entry) === "h264") classes.push("zoom-spine--h264");
      style["--zoom-cap"] = `${entry.kind === "film" ? 10 : Math.max(8, Math.round((todo / entry.bytes) * height))}px`;
    }
    if (filtered && !matchesWall(entry, filters)) classes.push("zoom-spine--dim");
    const film = filmOf(entry);
    return (
      <button
        aria-label={spineLabel(entry, part.continued)}
        aria-pressed={at === chosenIndex}
        className={classes.join(" ")}
        data-key={entry.key}
        key={`${entry.key}:${at}`}
        onClick={() => choose(at)}
        onFocus={() => setFocus({ shelf, index: at })}
        onKeyDown={(event) => onSpineKey(event, at)}
        ref={(element) => {
          if (element) spineRefs.current.set(at, element);
          else spineRefs.current.delete(at);
        }}
        style={style as CSSProperties}
        tabIndex={at === focusIndex ? 0 : -1}
        type="button"
      >
        {thin ? null : <>
          <span className="zoom-spine__title">{part.continued ? `${entry.title} (vervolg)` : entry.title}</span>
          <span className="zoom-spine__sub">{film ? film.year ?? "" : `${formatCount(seriesOf(entry)!.episodes)} afl.`}</span>
        </>}
      </button>
    );
  };

  const pickedFilm = picked ? filmOf(picked) : null;
  const pickedSeries = picked ? seriesOf(picked) : null;
  const status = picked ? statusLine(picked) : null;
  const poster = picked ? toArtworkProxyUrl(picked.posterUrl, "card") : null;
  const [number, unit] = picked ? amount(picked.bytes) : ["", ""];

  return (
    <section aria-label={`Plank ${shelf} van dichtbij`} className={moving ? "zoom zoom--moving" : "zoom"} onKeyDown={onKey}>
      <header className="zoom-head">
        {back}
        <h2 className="zoom-title">Plank {current.number} <small>{kindName}</small></h2>
        <Facts shelf={current} />
        <div className="zoom-step">
          <button aria-label="Vorige plank" className="ds-button" disabled={index === 0} onClick={() => onShelf(current.number - 1)} type="button">‹</button>
          <button aria-label="Volgende plank" className="ds-button" disabled={index === shelves.length - 1} onClick={() => onShelf(current.number + 1)} type="button">›</button>
        </div>
        <div aria-label={`Plank ${current.number} van ${shelves.length} in de wand`} className="zoom-mini" role="group" style={{ "--zoom-columns": columns.columns } as CSSProperties}>
          {shelves.map((other, at) => (
            <button
              aria-current={other.number === current.number ? "true" : undefined}
              aria-label={`Plank ${other.number}, ${other.todoCount > 0 ? `${formatCount(other.todoCount)} nog om te zetten` : "niets nog om te zetten"}`}
              className="zoom-mini__shelf"
              key={other.number}
              onClick={() => onShelf(other.number)}
              style={{ gridColumn: Math.floor(at / columns.rows) + 1, gridRow: (at % columns.rows) + 1, "--zoom-todo": `${Math.min(100, (other.todoBytes / TB) * 100).toFixed(1)}%` } as CSSProperties}
              tabIndex={-1}
              type="button"
            />
          ))}
        </div>
      </header>
      <WallFilters filters={filters} folded={room.width > 0 && room.width <= PHONE} hasUnknown={hasUnknown} kind={current.kind} onFilters={onFilters} />
      <div className="zoom-cabinet">
        <div className="zoom-rail" onScroll={measureView} ref={attachRail}>
          <div aria-label={`Ruggen van plank ${current.number}`} className="zoom-niche" role="group">{spines.map(spine)}</div>
        </div>
        <div className="zoom-board" />
      </div>
      <p className="zoom-foot">
        <span>Dikte is grootte op schijf{current.kind === "serie" ? " van de hele serie" : ""} · ← → gaat langs de ruggen, Enter kiest, Escape gaat terug</span>
        <span className="zoom-foot__view">{view === null ? "hele plank in beeld" : `${view} % van de plank in beeld`}</span>
      </p>
      <div aria-live="polite" className="zoom-pick">
        {picked && status ? <>
          {poster ? <img alt="" className="zoom-pick__poster" src={poster} /> : <span aria-hidden="true" className="zoom-pick__poster" />}
          <div>
            <p className="zoom-pick__kind">
              {pickedFilm ? ["Film", pickedFilm.year, pickedFilm.resolution].filter(Boolean).join(" · ") : `Serie · ${countWords(pickedSeries!.episodes, "aflevering", "afleveringen")}`}
            </p>
            <h3 className="zoom-pick__title">{picked.title}</h3>
            <p className="zoom-pick__facts">
              <span className="zoom-pick__size">{number}<small> {unit}</small></span>
              <span className={status.done ? "zoom-pick__status zoom-pick__status--done" : "zoom-pick__status"}>{status.text}</span>
            </p>
          </div>
          <button className="ds-button zoom-pick__open" onClick={() => onOpenDossier(picked)} type="button">Dossier openen</button>
        </> : null}
      </div>
    </section>
  );
}
