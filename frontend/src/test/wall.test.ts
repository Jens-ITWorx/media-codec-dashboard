import { describe, expect, it } from "vitest";
import type { LibraryWallPayload, WallFilm, WallSeries } from "../lib/types";
import {
  filtersFromQuery,
  filtersToQuery,
  matchesWall,
  packWall,
  spineWidth,
  toWallEntries,
  wallColumns,
  wallMaxColumns,
  zoomScale,
  capColor,
  todoTotal,
  type WallEntry,
  type WallFilters,
  type WallShelf,
} from "../lib/wall";

const GB = 1e9;
const ALLE: WallFilters = { q: "", status: "alle", codec: "alle", res: "alle", grootte: "alle" };

function film(over: Partial<WallFilm> & { id: number }): WallFilm {
  return { title: `Film ${over.id}`, year: null, bytes: 10 * GB, status: "non-av1", codec: "h265", posterUrl: null, resolution: "1080p", ...over };
}
function serie(over: Partial<WallSeries> & { id: string }): WallSeries {
  return { title: `Serie ${over.id}`, episodes: 10, bytes: 0, av1Bytes: 0, hevcBytes: 0, h264Bytes: 0, otherBytes: 0, unknownBytes: 0, posterUrl: null, ...over };
}
function payload(films: WallFilm[], series: WallSeries[]): LibraryWallPayload {
  return {
    generatedAt: "2026-12-17T00:00:00Z",
    totals: { bytes: 0, av1Bytes: 0, hevcBytes: 0, h264Bytes: 0, otherBytes: 0, unknownBytes: 0, films: { count: films.length, bytes: 0 }, series: { count: series.length, bytes: 0 } },
    films,
    series,
    unsized: { films: 0, episodes: 0 },
  };
}
function filmEntry(over: Partial<WallFilm> & { id: number }): WallEntry {
  return toWallEntries(payload([film(over)], [])).films[0];
}
function serieEntry(over: Partial<WallSeries> & { id: string }): WallEntry {
  return toWallEntries(payload([], [serie(over)])).series[0];
}
function sized(title: string, bytes: number, kind: "film" | "serie" = "film"): WallEntry {
  const base = kind === "film" ? filmEntry({ id: 1, title, bytes }) : serieEntry({ id: "s", title, bytes, hevcBytes: bytes });
  return base;
}
const sizes = (shelf: WallShelf) => shelf.spines.map((s) => s.bytes);

describe("toWallEntries", () => {
  it("maps films by codec; a known legacy codec (other) is work to do with the H.264 cap", () => {
    const e = toWallEntries(
      payload(
        [
          film({ id: 1, codec: "h265", bytes: 5 * GB }),
          film({ id: 2, codec: "h264", bytes: 6 * GB }),
          film({ id: 3, codec: "av1", status: "av1" }),
          film({ id: 4, codec: "unknown", status: "unknown" }),
          film({ id: 5, codec: "other", bytes: 7 * GB }),
        ],
        [],
      ),
    ).films;
    expect(e[0].todo).toEqual({ hevc: 5 * GB, h264: 0, other: 0 });
    expect(e[1].todo).toEqual({ hevc: 0, h264: 6 * GB, other: 0 });
    expect(e[2]).toMatchObject({ todo: { hevc: 0, h264: 0, other: 0 }, unknown: false, hasUnknown: false });
    expect(e[3]).toMatchObject({ todo: { hevc: 0, h264: 0, other: 0 }, unknown: true, hasUnknown: true });
    expect(e[4]).toMatchObject({ todo: { hevc: 0, h264: 0, other: 7 * GB }, unknown: false, hasUnknown: false });
    expect(todoTotal(e[4])).toBe(7 * GB);
    expect(capColor(e[4])).toBe("h264");
    expect(capColor(e[0])).toBe("hevc");
    expect(capColor(e[2])).toBeNull();
    expect(capColor(e[3])).toBeNull();
  });
  it("a film in another codec counts as todo on its shelf and in the filters, but not as HEVC or H.264", () => {
    const other = filmEntry({ id: 5, title: "Oud", codec: "other", bytes: 7 * GB });
    const [shelf] = packWall([other], "film");
    expect(shelf).toMatchObject({ todoCount: 1, todoBytes: 7 * GB });
    expect(matchesWall(other, { ...ALLE, status: "niet" })).toBe(true);
    expect(matchesWall(other, { ...ALLE, status: "av1" })).toBe(false);
    expect(matchesWall(other, { ...ALLE, status: "onbekend" })).toBe(false);
    expect(matchesWall(other, { ...ALLE, codec: "hevc" })).toBe(false);
    expect(matchesWall(other, { ...ALLE, codec: "h264" })).toBe(false);
  });
  it("a series with some other bytes keeps its poster colour and counts them as todo", () => {
    const s = toWallEntries(payload([], [serie({ id: "a", bytes: 10, hevcBytes: 4, h264Bytes: 3, av1Bytes: 3 }), serie({ id: "b", bytes: 10, av1Bytes: 4, hevcBytes: 2, otherBytes: 4 })])).series;
    expect(s[0]).toMatchObject({ kind: "serie", key: "serie:a", todo: { hevc: 4, h264: 3, other: 0 }, unknown: false, hasUnknown: false });
    expect(s[1]).toMatchObject({ todo: { hevc: 2, h264: 0, other: 4 }, unknown: false, hasUnknown: false });
    expect(todoTotal(s[1])).toBe(6);
    // The cap follows the largest bucket not in AV1 yet; other bytes take the H.264 colour.
    expect(capColor(s[1])).toBe("h264");
    expect(capColor(serieEntry({ id: "c", bytes: 10, hevcBytes: 5, otherBytes: 3, h264Bytes: 1 }))).toBe("hevc");
    expect(matchesWall(s[1], { ...ALLE, status: "niet" })).toBe(true);
    expect(matchesWall(s[1], { ...ALLE, status: "deels" })).toBe(true);
    expect(matchesWall(s[1], { ...ALLE, status: "av1" })).toBe(false);
    expect(packWall([s[1]], "serie", 100)[0]).toMatchObject({ todoCount: 1, todoBytes: 6 });
  });
  it("a series with only unknown bytes is an outline; one with some unknown bytes keeps its colour and matches onbekend", () => {
    const only = serieEntry({ id: "u", bytes: 5, unknownBytes: 5 });
    expect(only).toMatchObject({ unknown: true, hasUnknown: true });
    const some = serieEntry({ id: "s", bytes: 10, av1Bytes: 8, unknownBytes: 2 });
    expect(some).toMatchObject({ unknown: false, hasUnknown: true });
    expect(matchesWall(some, { ...ALLE, status: "onbekend" })).toBe(true);
    // "Helemaal AV1" means every byte is AV1.
    expect(matchesWall(some, { ...ALLE, status: "av1" })).toBe(false);
    expect(matchesWall(serieEntry({ id: "k", bytes: 10, av1Bytes: 10 }), { ...ALLE, status: "onbekend" })).toBe(false);
  });
});

describe("packWall", () => {
  it("fills a shelf with the largest that fits, then fills gaps", () => {
    const shelves = packWall([60, 50, 30, 10, 5].map((b) => sized(`f${b}`, b)), "film", 100);
    expect(shelves.map(sizes)).toEqual([[60, 30, 10], [50, 5]]);
  });
  it("numbers each kind from 1", () => {
    expect(packWall([sized("a", 10)], "film", 100)[0].number).toBe(1);
    expect(packWall([sized("b", 10, "serie")], "serie", 100)[0]).toMatchObject({ number: 1, kind: "serie" });
  });
  it("continues a series larger than a shelf", () => {
    const shelves = packWall([sized("big", 230, "serie"), sized("small", 20, "serie")], "serie", 100);
    expect(shelves).toHaveLength(3);
    expect(shelves.map(sizes)).toEqual([[100], [100], [30, 20]]);
    expect(shelves.map((s) => s.spines.map((p) => p.continued))).toEqual([[false], [true], [true, false]]);
  });
  it("never splits a film", () => {
    const shelves = packWall([sized("a", 60), sized("b", 100)], "film", 100);
    expect(shelves.map(sizes)).toEqual([[100], [60]]);
    expect(shelves.flatMap((s) => s.spines).every((p) => !p.continued)).toBe(true);
  });
  it("returns no shelves for no entries", () => {
    expect(packWall([], "film")).toEqual([]);
  });
  it("packWall facts", () => {
    const todo = serieEntry({ id: "t", title: "T", bytes: 150, hevcBytes: 100, h264Bytes: 20, av1Bytes: 30 });
    const av1 = filmEntry({ id: 9, title: "Klaar", bytes: 40, codec: "av1", status: "av1" });
    const [one, two] = packWall([todo, av1], "serie", 100);
    expect(one.titles).toBe(1);
    expect(one.todoCount).toBe(1);
    expect(one.bytes).toBe(100);
    expect(one.todoBytes).toBeCloseTo(80); // 100 of 150 bytes, 120/150 todo
    expect(two.titles).toBe(2);
    expect(two.todoCount).toBe(1);
    expect(two.bytes).toBe(90);
    expect(two.todoBytes).toBeCloseTo(40);
  });
  it("is independent of width", () => {
    const list = [60, 50, 30].map((b) => sized(`f${b}`, b));
    expect(packWall(list, "film", 100)).toEqual(packWall(list, "film", 100));
  });
});

describe("wallColumns", () => {
  it("fills the height with as few bays as possible", () => {
    expect(wallColumns(12, 520, 5)).toEqual({ rows: 12, columns: 1, nicheHeight: 35 });
    expect(wallColumns(37, 520, 5)).toEqual({ rows: 13, columns: 3, nicheHeight: 32 });
    expect(wallColumns(37, 520, 1)).toEqual({ rows: 37, columns: 1, nicheHeight: 30 });
    expect(wallColumns(37, 2000, 5)).toEqual({ rows: 37, columns: 1, nicheHeight: 46 });
  });
});

describe("wallMaxColumns", () => {
  it("follows the width", () => {
    expect(wallMaxColumns(1440)).toBe(5);
    expect(wallMaxColumns(375)).toBe(1);
    expect(wallMaxColumns(100)).toBe(1);
  });
});

describe("matchesWall", () => {
  const h265 = filmEntry({ id: 1, title: "Dune", codec: "h265", resolution: "2160p", bytes: 50 * GB });
  const h264 = filmEntry({ id: 2, title: "Heat", codec: "h264", resolution: "720p", bytes: 5 * GB });
  const av1 = filmEntry({ id: 3, title: "Alien", codec: "av1", status: "av1", resolution: "1080p", bytes: 20 * GB });
  const unk = filmEntry({ id: 4, title: "Mystery", codec: "unknown", status: "unknown", resolution: null, bytes: 20 * GB });
  const m = (e: WallEntry, f: Partial<WallFilters>) => matchesWall(e, { ...ALLE, ...f });

  it("search is case-insensitive on title", () => {
    expect(m(h265, { q: "dUn" })).toBe(true);
    expect(m(h265, { q: "heat" })).toBe(false);
  });
  it("film status", () => {
    expect(m(h265, { status: "niet" })).toBe(true);
    expect(m(av1, { status: "niet" })).toBe(false);
    expect(m(unk, { status: "niet" })).toBe(false);
    expect(m(av1, { status: "av1" })).toBe(true);
    expect(m(h265, { status: "av1" })).toBe(false);
    expect(m(unk, { status: "av1" })).toBe(false);
    expect(m(unk, { status: "onbekend" })).toBe(true);
    expect(m(h265, { status: "onbekend" })).toBe(false);
    expect(m(h265, { status: "deels" })).toBe(false);
  });
  it("film codec", () => {
    expect(m(h265, { codec: "hevc" })).toBe(true);
    expect(m(h264, { codec: "hevc" })).toBe(false);
    expect(m(h264, { codec: "h264" })).toBe(true);
    expect(m(av1, { codec: "h264" })).toBe(false);
    expect(m(av1, { codec: "hevc" })).toBe(false);
    expect(m(unk, { codec: "h264" })).toBe(false);
  });
  it("film resolution", () => {
    expect(m(h265, { res: "4k" })).toBe(true);
    expect(m(av1, { res: "4k" })).toBe(false);
    expect(m(av1, { res: "1080" })).toBe(true);
    expect(m(h264, { res: "laag" })).toBe(true);
    expect(m(h265, { res: "laag" })).toBe(false);
    expect(m(av1, { res: "laag" })).toBe(false);
  });
  it("film resolution normalises aliases like the backend and keeps unknown unknown", () => {
    const withRes = (resolution: string | null) => filmEntry({ id: 20, resolution });
    expect(m(withRes("UHD"), { res: "4k" })).toBe(true);
    expect(m(withRes(" 3840x2160 "), { res: "4k" })).toBe(true);
    expect(m(withRes("1920x1080"), { res: "1080" })).toBe(true);
    expect(m(withRes("1080i"), { res: "1080" })).toBe(true);
    expect(m(withRes("1080i"), { res: "laag" })).toBe(false);
    expect(m(withRes("UHD"), { res: "laag" })).toBe(false);
    expect(m(withRes("720p"), { res: "laag" })).toBe(true);
    expect(m(withRes("576i"), { res: "laag" })).toBe(true);
    for (const res of ["4k", "1080", "laag"] as const) {
      expect(m(withRes(null), { res })).toBe(false);
      expect(m(withRes(""), { res })).toBe(false);
      expect(m(unk, { res })).toBe(false);
    }
    expect(m(withRes(null), { res: "alle" })).toBe(true);
  });
  it("film size", () => {
    expect(m(h265, { grootte: "groot" })).toBe(true);
    expect(m(av1, { grootte: "groot" })).toBe(false);
    expect(m(av1, { grootte: "mid" })).toBe(true);
    expect(m(h265, { grootte: "mid" })).toBe(false);
    expect(m(h264, { grootte: "klein" })).toBe(true);
    expect(m(av1, { grootte: "klein" })).toBe(false);
  });

  const deels = serieEntry({ id: "d", title: "Deels", bytes: 100, av1Bytes: 60, hevcBytes: 40 });
  const niets = serieEntry({ id: "n", title: "Niets", bytes: 100, h264Bytes: 100 });
  const klaar = serieEntry({ id: "k", title: "Klaar", bytes: 100, av1Bytes: 100 });
  const onbekend = serieEntry({ id: "o", title: "Onbekend", bytes: 100, unknownBytes: 100 });
  it("series status", () => {
    expect(m(deels, { status: "deels" })).toBe(true);
    expect(m(niets, { status: "deels" })).toBe(false);
    expect(m(klaar, { status: "deels" })).toBe(false);
    expect(m(deels, { status: "niet" })).toBe(true);
    expect(m(niets, { status: "niet" })).toBe(true);
    expect(m(klaar, { status: "niet" })).toBe(false);
    expect(m(klaar, { status: "av1" })).toBe(true);
    expect(m(deels, { status: "av1" })).toBe(false);
    expect(m(onbekend, { status: "av1" })).toBe(false);
    expect(m(onbekend, { status: "onbekend" })).toBe(true);
  });
  it("series codec", () => {
    expect(m(deels, { codec: "hevc" })).toBe(true);
    expect(m(deels, { codec: "h264" })).toBe(false);
    expect(m(niets, { codec: "h264" })).toBe(true);
    expect(m(klaar, { codec: "hevc" })).toBe(false);
  });
  it("res and grootte are ignored for series", () => {
    expect(m(deels, { res: "4k", grootte: "klein" })).toBe(true);
  });
});

describe("filter query", () => {
  it("drops what the kind does not offer", () => {
    const p = new URLSearchParams("?soort=series&res=4k&status=deels&grootte=groot&codec=hevc&q=ab");
    expect(filtersFromQuery(p, "serie")).toEqual({ q: "ab", status: "deels", codec: "hevc", res: "alle", grootte: "alle" });
    expect(filtersFromQuery(new URLSearchParams("status=deels&res=4k"), "film")).toEqual({ ...ALLE, res: "4k" });
  });
  it("falls back to alle on unknown values", () => {
    expect(filtersFromQuery(new URLSearchParams("status=zzz&codec=x&res=y&grootte=z"), "film")).toEqual(ALLE);
  });
  it("round-trips and omits defaults", () => {
    expect(filtersToQuery(ALLE).toString()).toBe("");
    const f: WallFilters = { q: "ab", status: "niet", codec: "h264", res: "1080", grootte: "mid" };
    expect(filtersFromQuery(filtersToQuery(f), "film")).toEqual(f);
  });
});

describe("zoom", () => {
  function shelfOf(bytes: number[], kind: "film" | "serie" = "film"): WallShelf {
    return packWall(bytes.map((b, i) => sized(`t${i}`, b, kind)), kind, 1e12)[0];
  }
  it("scale follows the median spine", () => {
    const films = shelfOf(Array.from({ length: 5 }, () => 6.6 * GB));
    expect(zoomScale(films, 1300)).toBeCloseTo(26 / 6.6, 5);
    expect(zoomScale(shelfOf([300 * GB, 300 * GB, 300 * GB], "serie"), 1300)).toBeCloseTo(1.3, 5);
  });
  it("spineWidth has a minimum", () => {
    expect(spineWidth(2e9, 1.3)).toBe(14);
    expect(spineWidth(100e9, 1.3)).toBe(130);
  });
});
