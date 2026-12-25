import { useEffect, useMemo, useRef } from "react";

import { useLibraryWall } from "../hooks/useLibraryWall";
import { parseWallLocation, toWallSearch, type WallDossier, type WallLocation } from "../lib/navigation";
import type { DashboardFilters, WallFilm } from "../lib/types";
import { filtersFromQuery, filtersToQuery, packWall, toWallEntries, wallColumns, wallMaxColumns, type WallEntry, type WallFilters, type WallKind } from "../lib/wall";
import { LibraryWall } from "./LibraryWall";
import { ShelfZoom } from "./ShelfZoom";

const PHONE = 780;
/** Height above the cabinet on the wall (shell, page header, filters, legend); the mini wall of a zoom follows it. */
const ABOVE_CABINET = 420;

/**
 * The wall's filters as the lists know them. Only what has the same meaning there goes along: the search, the status
 * and the codec. The series list filters episodes, so its status means "has such an episode": that matches "Nog om te
 * zetten" and "Onbekend", but not "Helemaal AV1" (every byte AV1) nor "Deels omgezet"; those stay behind, as do the
 * resolution and size bands.
 */
export function listFiltersFromWall(filters: WallFilters, kind: WallKind): Partial<Pick<DashboardFilters, "codec" | "search" | "status">> {
  const result: Partial<Pick<DashboardFilters, "codec" | "search" | "status">> = {};
  if (filters.q.trim()) result.search = filters.q.trim();
  const statuses = kind === "film" ? ({ niet: "non-av1", av1: "av1", onbekend: "unknown" } as const) : ({ niet: "non-av1", onbekend: "unknown" } as const);
  const status = (statuses as Partial<Record<WallFilters["status"], "non-av1" | "av1" | "unknown">>)[filters.status];
  if (status) result.status = status;
  const codec = ({ hevc: "h265", h264: "h264" } as const)[filters.codec as "hevc" | "h264"];
  if (codec) result.codec = codec;
  return result;
}

/**
 * The route `library` (`/bibliotheek`): De wand, or one shelf of it up close. Kind, shelf, title and filters live in
 * the address that App keeps (`search`); this component reads them and reports every change with the kind of history
 * step it is: kind, shelf and title push a step; a filter, and letting a title go, replace the current one.
 */
export default function LibraryWallRoute({ onLocation, onOpenDossier, onOpenList, search }: {
  search: string;
  onLocation: (search: string, mode: "push" | "replace") => void;
  onOpenList: (route: "films" | "series", filters: Partial<Pick<DashboardFilters, "codec" | "search" | "status">>) => void;
  onOpenDossier: (dossier: WallDossier) => void;
}) {
  const wall = useLibraryWall();
  const location = useMemo(() => parseWallLocation(search), [search]);
  const entries = useMemo(() => {
    if (!wall.data) return null;
    const all = toWallEntries(wall.data);
    return location.kind === "film" ? all.films : all.series;
  }, [wall.data, location.kind]);
  const shelves = useMemo(() => (entries ? packWall(entries, location.kind) : []), [entries, location.kind]);
  const hasUnknown = Boolean(entries?.some((entry) => entry.hasUnknown));
  // "Onbekend" is offered only when the kind has such a title; an address that still asks for it shows Alles.
  const dropsUnknown = entries !== null && !hasUnknown && new URLSearchParams(search).get("status") === "onbekend";
  const filters = useMemo(() => {
    const read = filtersFromQuery(new URLSearchParams(search), location.kind);
    return dropsUnknown ? { ...read, status: "alle" as const } : read;
  }, [search, location.kind, dropsUnknown]);

  const write = (next: WallLocation, nextFilters: WallFilters, mode: "push" | "replace") => {
    const nextSearch = toWallSearch(next, filtersToQuery(nextFilters));
    if (nextSearch !== search) onLocation(nextSearch, mode);
  };

  // ...and the address follows, without a step of its own.
  useEffect(() => {
    if (dropsUnknown) write(location, filters, "replace");
  }, [dropsUnknown]);

  // Back on the wall from a zoom (its button, Escape or the browser), the keyboard lands on the shelf it left.
  const left = useRef<number | null>(null);
  const zoomed = location.shelf !== null && wall.data !== null;
  useEffect(() => {
    if (zoomed) {
      left.current = location.shelf;
      return;
    }
    const number = left.current;
    if (number === null || !wall.data) return;
    left.current = null;
    const buttons = document.querySelectorAll<HTMLButtonElement>(".library-wall button.wall-shelf");
    Array.from(buttons).find((button) => button.getAttribute("aria-label")?.startsWith(`Plank ${number},`))?.focus();
  }, [zoomed, location.shelf, wall.data]);

  if (zoomed && location.shelf !== null) {
    const phone = window.innerWidth <= PHONE;
    const layout = wallColumns(shelves.length, Math.max(300, window.innerHeight - ABOVE_CABINET), phone ? 1 : wallMaxColumns(window.innerWidth));
    const current = shelves.find((shelf) => shelf.number === location.shelf);
    const holds = (shelfNumber: number, key: string | null) => key !== null && Boolean(shelves.find((shelf) => shelf.number === shelfNumber)?.spines.some((part) => part.entry.key === key));
    return (
      <ShelfZoom
        columns={layout}
        filters={filters}
        hasUnknown={hasUnknown}
        key={location.kind}
        onBack={() => write({ ...location, shelf: null, titleKey: null }, filters, "push")}
        onFilters={(next) => write(location, next, "replace")}
        onOpenDossier={(entry: WallEntry) => onOpenDossier(entry.kind === "film"
          ? { route: "films", id: (entry.source as WallFilm).id, title: entry.title }
          : { route: "series", id: String(entry.source.id), title: entry.title })}
        onShelf={(number) => {
          // A poll moved the chosen title to another shelf: following it corrects the address, it is no new step.
          const follows = current !== undefined && !holds(current.number, location.titleKey) && holds(number, location.titleKey);
          write({ ...location, shelf: number, titleKey: follows ? location.titleKey : null }, filters, follows ? "replace" : "push");
        }}
        // Choosing a title is a step; letting it go (Escape) only corrects the current one.
        onTitle={(key) => write({ ...location, titleKey: key }, filters, key === null ? "replace" : "push")}
        shelf={location.shelf}
        shelves={shelves}
        titleKey={location.titleKey}
      />
    );
  }

  return (
    <LibraryWall
      data={wall.data}
      error={wall.error}
      filters={filters}
      isLoading={wall.isLoading}
      kind={location.kind}
      onFilters={(next) => write(location, next, "replace")}
      onKind={(kind) => {
        if (kind === location.kind) return;
        // The search stays; the status stays where the other kind has it; the rest goes back to Alle.
        const carried = filtersFromQuery(new URLSearchParams({ q: filters.q, status: filters.status }), kind);
        write({ kind, shelf: null, titleKey: null }, carried, "push");
      }}
      onOpenList={(route) => onOpenList(route, listFiltersFromWall(filters, route === "films" ? "film" : "serie"))}
      onRetry={wall.retry}
      onZoom={(shelf, titleKey) => write({ ...location, shelf, titleKey }, filters, "push")}
    />
  );
}
