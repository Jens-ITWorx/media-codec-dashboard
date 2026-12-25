import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";

import { useMotionAllowed } from "../../hooks/useMotionAllowed";
import { useSpineColors } from "../../hooks/useSpineColors";
import { formatBytes } from "../../lib/formatters";
import { fitWords, layoutShelf, remainingShare } from "../../lib/spine";
import { quietSpine } from "../../lib/spineColor";
import "./shelf.css";

export type ShelfItem = {
  key: string;
  title: string;
  detail?: string;
  bytes: number | null;
  outputBytes?: number | null;
  share?: number | null;
  estimated?: boolean;
  posterUrl?: string | null;
  /** The episode number, upright on the spine and in its name. */
  short?: string;
  dimmed?: boolean;
  /** Dense shelf: what the small light at its foot says (done, running now); nothing for what waits. */
  tone?: "done" | "now";
};

export type ShelfProps = {
  label: string;
  items: ShelfItem[];
  selectedKey?: string | null;
  onSelect?: (key: string | null) => void;
  size?: "main" | "library" | "season";
  shrink?: boolean;
  empty?: string;
  between?: { at: number; node: ReactNode };
  stale?: string;
  /** Hybride v3 Overzicht: a full cabinet of narrow spines that carry their poster, instead of widths to scale. */
  dense?: boolean;
  /** Dense only: the spine the line under the cabinet describes. It is lit, not chosen (no aria-pressed). */
  featuredKey?: string | null;
};

/** Dense spines: they share the cabinet's width (Hybride v3: a full cabinet, no empty niche), a little wider for a
 * larger file, never narrower than DENSE_MIN or wider than DENSE_MAX. */
const DENSE_MIN = 9;
const DENSE_MAX = 44;

function denseWidths(items: ShelfItem[], available: number): number[] {
  if (items.length === 0) return [];
  const sizes = items.map((item) => (isKnown(item.bytes) ? item.bytes : null));
  const known = sizes.filter((value): value is number => value != null).sort((a, b) => a - b);
  const median = known[Math.floor(known.length / 2)] ?? 1;
  const factors = sizes.map((value) => (value == null ? 1 : Math.min(1.3, Math.max(0.75, Math.sqrt(value / median)))));
  const total = factors.reduce((sum, factor) => sum + factor, 0);
  // Seams of 2 px between the cases, and room at the ends for the running gauge and a lit case standing forward.
  const gaps = Math.max(0, items.length - 1) * 2;
  const base = Math.max(DENSE_MIN, available > 0 ? (available - gaps - 40) / total : 16);
  // Rounded down so the row never wraps or scrolls by a fraction of a pixel.
  return factors.map((factor) => Math.floor(Math.max(DENSE_MIN, Math.min(DENSE_MAX, base * factor)) * 10) / 10);
}

const COARSE_QUERY = "(pointer: coarse)";
/** A finger needs 44 px; an unknown spine is never narrower than a known one there. */
const TOUCH_WIDTH = 44;
/** The vertical title follows the width of the spine, but only from 13 to 20 px (the same clamp is in shelf.css), so
    neighbours read as one shelf. A spine whose body is narrower than MIN_TITLE_ROOM carries no title (its name stays). */
const FONT_PER_PX = 0.55;
const MIN_FONT = 13;
const MAX_FONT = 20;
const MIN_TITLE_ROOM = 15;
/** A character of the narrow spine face is at most this wide (Archivo at 70 % width, bold: 0.35-0.45 em). */
const CHAR_EM = 0.45;
/** The title starts 28 px above the foot of the spine and keeps 14 px from its top (shelf.css). */
const TITLE_INSET = 42;
/** "Mammals (2024) · S01E05": the episode code is what tells the spines of one series apart. */
const EPISODE_TITLE = /^(.*\S)\s+·\s+(S\d{1,3}E\d{1,3}(?:[-–]?E?\d{1,3})*)$/i;
/** Spines differ a little in height, like books; the step depends on the key so a poll does not reshuffle them. */
const DIP_STEP = 7;
/** The shrink starts one spine after the other, but never later than the 13th: a long shelf does not wait seconds. */
const MAX_SHRINK_ORDER = 12;

const isKnown = (bytes: number | null | undefined): bytes is number => bytes != null && Number.isFinite(bytes) && bytes > 0;
const round = (value: number): number => Math.round(value * 100) / 100;

/** Share of the source that is left (0..1): given by the caller, or from the output size. Null: nothing to show. */
function shareOf(item: ShelfItem): number | null {
  if (!isKnown(item.bytes)) return null;
  if (item.share != null && Number.isFinite(item.share)) return Math.min(1, Math.max(0, item.share));
  return remainingShare(item.bytes, item.outputBytes ?? null);
}

/**
 * The accessible name of a spine: "Dune, 94 GB, nu 41 GB", "Dune, 94 GB, geschat 47 GB" or "Dune, grootte onbekend".
 * The episode number on a spine is in it as well: "Pilot, aflevering 1, 1 GB" (label in name).
 */
export function shelfItemLabel(item: ShelfItem): string {
  const parts = [item.title];
  if (item.short) parts.push(`aflevering ${item.short}`);
  if (!isKnown(item.bytes)) {
    parts.push("grootte onbekend");
  } else {
    parts.push(formatBytes(item.bytes));
    const share = shareOf(item);
    if (item.estimated && share !== null) parts.push(`geschat ${formatBytes(item.bytes * share)}`);
    else if (isKnown(item.outputBytes)) parts.push(`nu ${formatBytes(item.outputBytes)}`);
    else if (share !== null) parts.push(`nu ${formatBytes(item.bytes * share)}`);
  }
  if (item.detail) parts.push(item.detail);
  return parts.join(", ");
}

function SpineTitle({ max, title }: { max: number; title: string }) {
  const episode = EPISODE_TITLE.exec(title);
  // A plain title sits in the name span too: the flex title cannot show an ellipsis for an anonymous text item.
  if (!episode) return <span className="ds-spine__title"><span className="ds-spine__name">{fitWords(title, max)}</span></span>;
  const code = episode[2]!.toUpperCase();
  const name = fitWords(episode[1]!, max - code.length - 1);
  return (
    <span className="ds-spine__title">
      {name ? <span className="ds-spine__name">{name}</span> : null}
      <span className="ds-spine__code">{code}</span>
    </span>
  );
}

/**
 * The name printed on a dense case (Hybride v3 materiaal): only what fits whole. An episode shows its code (the art
 * already says which series); a film its full title, or nothing. A cut-off "Ned's…" reads as a cheap print.
 */
function CaseTitle({ max, title }: { max: number; title: string }) {
  const episode = EPISODE_TITLE.exec(title);
  const text = episode ? episode[2]!.toUpperCase() : title;
  if (!Number.isFinite(max) || text.length > max) return null;
  return <span className="ds-spine__title"><span className="ds-spine__name">{text}</span></span>;
}

function dipOf(key: string): number {
  let hash = 0;
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return (hash % 4) * DIP_STEP;
}

function readCoarse(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(COARSE_QUERY).matches;
}

function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(readCoarse);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return undefined;
    const media = window.matchMedia(COARSE_QUERY);
    const update = () => setCoarse(media.matches);
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);
  return coarse;
}

/**
 * One shelf: every item is a spine whose width is its real size, on one scale for the whole shelf. Choosing a spine
 * is a toggle button; the arrow keys, Home and End move focus and choice together, Escape lets go. A spine shrinks to
 * what is left after conversion only the first time its key is shown, so a poll never replays it.
 */
export function Shelf({ between, dense = false, empty, featuredKey = null, items, label, onSelect, selectedKey = null, shrink = false, size = "main", stale }: ShelfProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const betweenRef = useRef<HTMLDivElement>(null);
  const spineRefs = useRef(new Map<string, HTMLButtonElement>());
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  const [shrinking, setShrinking] = useState<ReadonlySet<string>>(() => new Set());
  const [available, setAvailable] = useState(0);
  const [rowHeight, setRowHeight] = useState(0);
  const [inView, setInView] = useState(() => typeof IntersectionObserver === "undefined");
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const coarse = useCoarsePointer();
  const moving = useMotionAllowed();
  const hasBetween = Boolean(between);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return undefined;
    const measure = () => {
      const style = window.getComputedStyle(frame);
      const padding = (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
      // One pixel of slack, so rounding never tips the row into a scrollbar.
      setAvailable(Math.max(0, frame.clientWidth - padding - (betweenRef.current?.offsetWidth ?? 0) - 1));
      setRowHeight(rowRef.current?.clientHeight ?? 0);
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    if (betweenRef.current) observer.observe(betweenRef.current);
    return () => observer.disconnect();
  }, [hasBetween]);

  // Poster colours are only asked for once the shelf comes into view.
  useEffect(() => {
    if (inView) return undefined;
    const root = rootRef.current;
    if (!root || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return undefined;
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      setInView(true);
      observer.disconnect();
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [inView]);
  const colorOf = useSpineColors(inView ? items.map((item) => item.posterUrl) : []);

  const layout = useMemo(
    () => layoutShelf(items.map((item) => ({ bytes: item.bytes, key: item.key })), available, coarse ? { min: TOUCH_WIDTH, unknown: TOUCH_WIDTH } : {}),
    [available, coarse, items],
  );
  const denseWidth = useMemo(() => (dense ? denseWidths(items, available) : []), [available, dense, items]);

  // Only a key shown for the first time may shrink; the set of seen keys survives every poll. (State adjusted while
  // rendering: React renders again before anything is drawn.)
  const fresh = items.filter((item) => !seen.has(item.key));
  if (fresh.length > 0) {
    setSeen(new Set([...seen, ...fresh.map((item) => item.key)]));
    const shrinkable = fresh.filter((item) => {
      const share = shareOf(item);
      return shrink && !dense && moving && share !== null && share < 1;
    });
    if (shrinkable.length > 0) setShrinking(new Set([...shrinking, ...shrinkable.map((item) => item.key)]));
  }
  const settle = (key: string) => setShrinking((current) => {
    if (!current.has(key)) return current;
    const next = new Set(current);
    next.delete(key);
    return next;
  });

  const keys = items.map((item) => item.key);
  const tabKey = [selectedKey, activeKey].find((key): key is string => key != null && keys.includes(key)) ?? keys[0];

  const choose = (index: number) => {
    const key = keys[index];
    if (key === undefined) return;
    setActiveKey(key);
    spineRefs.current.get(key)?.focus();
    onSelect?.(key);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const target = { ArrowLeft: index - 1, ArrowRight: index + 1, End: keys.length - 1, Home: 0 }[event.key];
    if (target !== undefined) {
      event.preventDefault();
      choose(Math.min(keys.length - 1, Math.max(0, target)));
    } else if (event.key === "Escape") {
      onSelect?.(null);
    }
  };

  const spines = items.map((item, index) => {
    const spine = layout.spines[index]!;
    const share = shareOf(item);
    const unknown = !dense && spine.size === "unknown";
    const open = !dense && !unknown && share !== null && share < 1;
    const width = dense ? denseWidth[index] ?? DENSE_MIN : spine.width;
    // A title that is done already (dimmed) keeps a quiet version of its own colour; shelf.css adds its done cap.
    const own = colorOf(item.posterUrl, item.title);
    const color = item.dimmed ? quietSpine(own) : own;
    const name = shelfItemLabel(item);
    const dip = dipOf(item.key);
    const room = width * (open ? share : 1);
    const font = Math.min(MAX_FONT, Math.max(MIN_FONT, room * FONT_PER_PX));
    // How many characters stand on the spine; until the row is measured the title stays whole (CSS still cuts it).
    const maxChars = rowHeight > 0 ? Math.floor((rowHeight - dip - TITLE_INSET) / (font * CHAR_EM)) : Infinity;
    const style = {
      "--spine-bg": color.background,
      "--spine-dip": `${dip}px`,
      "--spine-font": `${round(font)}px`,
      "--spine-order": Math.min(index, dense ? 64 : MAX_SHRINK_ORDER),
      "--spine-share": `${round((open ? share : 1) * 100)}%`,
      "--spine-text": color.text,
      "--spine-width": `${round(width)}px`,
      ...(dense && item.posterUrl ? { "--spine-art": `url("${item.posterUrl.replace(/"/g, "%22")}")` } : {}),
    } as CSSProperties;
    const classes = ["ds-spine"];
    if (unknown) classes.push("ds-spine--unknown");
    if (item.estimated && share !== null) classes.push("ds-spine--estimated");
    // Of unknown size the open outline wins; that it is AV1 already stays in its name (the detail).
    if (item.dimmed && !unknown) classes.push("ds-spine--dimmed");
    if (shrinking.has(item.key)) classes.push("ds-spine--shrink");
    if (dense && item.tone) classes.push(`ds-spine--${item.tone}`);
    if (dense && item.posterUrl) classes.push("ds-spine--art");
    if (dense && item.key === featuredKey && item.key !== selectedKey) classes.push("ds-spine--featured");
    return (
      <button
        aria-label={name}
        aria-pressed={item.key === selectedKey}
        className={classes.join(" ")}
        key={item.key}
        onClick={() => {
          setActiveKey(item.key);
          onSelect?.(item.key === selectedKey ? null : item.key);
        }}
        onKeyDown={(event) => onKeyDown(event, index)}
        ref={(node) => {
          if (node) spineRefs.current.set(item.key, node);
          else spineRefs.current.delete(item.key);
        }}
        style={style}
        tabIndex={item.key === tabKey ? 0 : -1}
        title={name}
        type="button"
      >
        <span aria-hidden="true" className="ds-spine__body" onAnimationEnd={() => settle(item.key)}>
          {/* A dense spine is a case: a cap on top, its art, its name where it fits whole, a label at its foot. */}
          {dense ? <span className="ds-spine__cap" /> : null}
          {dense && room >= 15 ? <CaseTitle max={maxChars} title={item.title} /> : null}
          {!dense && room >= MIN_TITLE_ROOM ? <SpineTitle max={maxChars} title={item.title} /> : null}
          {item.short ? <span className="ds-spine__short">{item.short}</span> : null}
          {dense ? <span className="ds-spine__label" /> : null}
        </span>
        {dense ? <span aria-hidden="true" className="ds-spine__side" /> : null}
        {open ? <span aria-hidden="true" className="ds-spine__free" /> : null}
      </button>
    );
  });

  // One flat keyed row: the spines keep their identity (and focus) wherever the between node moves to.
  const row: ReactNode[] = [...spines];
  if (between) row.splice(Math.min(Math.max(0, between.at), spines.length), 0, <div className="ds-shelf__between" key="ds-shelf-between" ref={betweenRef}>{between.node}</div>);

  return (
    <div aria-label={label} className={`ds-shelf ds-shelf--${size}${dense ? " ds-shelf--dense" : ""}${moving ? " ds-shelf--moving" : ""}`} ref={rootRef} role="group">
      {stale ? <p className="ds-shelf__stale">{stale}</p> : null}
      <div className="ds-shelf__frame" ref={frameRef}>
        {/* With only the empty sentence the row is as wide as the frame and the sentence wraps: nothing to scroll. */}
        <div className={items.length === 0 && empty && !between ? "ds-shelf__spines ds-shelf__spines--empty" : "ds-shelf__spines"} ref={rowRef}>
          {row}
          {items.length === 0 && empty ? <p className="ds-shelf__empty">{empty}</p> : null}
        </div>
      </div>
    </div>
  );
}

/** The widths of the ghost spines: a calm, fixed rhythm, so the loading shelf never flickers between renders. */
const GHOST_WIDTHS = [38, 64, 30, 92, 46, 28, 70, 40, 56, 34];

/**
 * The shelf while its data loads: the same frame, height and base line as the real shelf, filled with neutral ghost
 * spines and no titles. Decoration only; the caller announces the loading once.
 */
export function ShelfGhost({ size = "main" }: { size?: ShelfProps["size"] }) {
  return (
    <div aria-hidden="true" className={`ds-shelf ds-shelf--${size} ds-shelf--ghost`}>
      <div className="ds-shelf__frame">
        <div className="ds-shelf__spines">
          {[...GHOST_WIDTHS, ...GHOST_WIDTHS, ...GHOST_WIDTHS].map((width, index) => (
            <span className="ds-spine ds-spine--ghost" key={index} style={{ "--spine-dip": `${(index % 4) * DIP_STEP}px`, "--spine-width": `${width}px` } as CSSProperties} />
          ))}
        </div>
      </div>
    </div>
  );
}
