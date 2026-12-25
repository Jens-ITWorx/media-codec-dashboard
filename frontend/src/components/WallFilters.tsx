import { useId, useState } from "react";

import type { WallFilters as Filters, WallKind } from "../lib/wall";

export const NO_WALL_FILTERS: Filters = { q: "", status: "alle", codec: "alle", res: "alle", grootte: "alle" };

/** How many filters differ from "alles": the search counts as one. */
export function activeWallFilters(filters: Filters): number {
  return (filters.q ? 1 : 0) + (["status", "codec", "res", "grootte"] as const).filter((key) => filters[key] !== "alle").length;
}

type Option<V extends string> = [V, string];

const STATUS: Record<WallKind, Option<Filters["status"]>[]> = {
  film: [["alle", "Alles"], ["niet", "Nog om te zetten"], ["av1", "Al in AV1"]],
  serie: [["alle", "Alles"], ["niet", "Nog om te zetten"], ["deels", "Deels omgezet"], ["av1", "Helemaal AV1"]],
};
const CODEC: Option<Filters["codec"]>[] = [["alle", "Alle"], ["hevc", "HEVC"], ["h264", "H.264"]];
const RES: Option<Filters["res"]>[] = [["alle", "Alle resoluties"], ["4k", "4K"], ["1080", "1080p"], ["laag", "Lager dan 1080p"]];
const SIZE: Option<Filters["grootte"]>[] = [["alle", "Alle groottes"], ["groot", "40 GB of meer"], ["mid", "10 tot 40 GB"], ["klein", "Onder 10 GB"]];

/**
 * The filter bar of the wall, also used above a zoomed shelf. Filters dim, they never remove: this bar only reports a
 * new value. "Onbekend" is offered only when the kind has such a title. On a phone (`folded`) the bar sits behind one
 * button that counts the active filters.
 */
export function WallFilters({ filters, folded = false, hasUnknown, kind, onFilters }: {
  filters: Filters;
  folded?: boolean;
  hasUnknown: boolean;
  kind: WallKind;
  onFilters: (filters: Filters) => void;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const film = kind === "film";
  const active = activeWallFilters(filters);
  const set = <K extends keyof Filters>(key: K, value: Filters[K]) => onFilters({ ...filters, [key]: value });
  const status = hasUnknown ? [...STATUS[kind], ["onbekend", "Onbekend"] as Option<Filters["status"]>] : STATUS[kind];

  const segment = <K extends "status" | "codec">(key: K, label: string, options: Option<Filters[K]>[]) => (
    <div aria-label={label} className="wall-filters__group" role="group">
      <span aria-hidden="true" className="wall-filters__label">{label}</span>
      {options.map(([value, text]) => (
        <button aria-pressed={filters[key] === value} className="wall-filters__option" key={value} onClick={() => set(key, value)} type="button">{text}</button>
      ))}
    </div>
  );
  const select = <K extends "res" | "grootte">(key: K, label: string, options: Option<Filters[K]>[]) => (
    <label className="wall-filters__group">
      <span className="ds-visually-hidden">{label}</span>
      <select className="wall-filters__select" onChange={(event) => set(key, event.target.value as Filters[K])} value={filters[key]}>
        {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </label>
  );

  const bar = (
    <div className="wall-filters" id={`${id}-bar`}>
      <label className="wall-filters__search">
        <span className="ds-visually-hidden">{film ? "Zoek een film" : "Zoek een serie"}</span>
        <input onChange={(event) => set("q", event.target.value)} placeholder={film ? "Zoek een film" : "Zoek een serie"} type="search" value={filters.q} />
      </label>
      {segment("status", "Status", status)}
      {segment("codec", "Codec", CODEC)}
      {film ? select("res", "Resolutie", RES) : null}
      {film ? select("grootte", "Grootte", SIZE) : null}
      {active > 0 ? <button className="wall-filters__clear" onClick={() => onFilters(NO_WALL_FILTERS)} type="button">Filters wissen</button> : null}
    </div>
  );

  if (!folded) return bar;
  return (
    <div className="wall-filters-fold">
      <button aria-controls={`${id}-bar`} aria-expanded={open} className="wall-filters__toggle" onClick={() => setOpen(!open)} type="button">
        {active > 0 ? `Filters (${active})` : "Filters"}
      </button>
      {open ? bar : null}
    </div>
  );
}
