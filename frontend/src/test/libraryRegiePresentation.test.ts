import { describe, expect, it } from "vitest";

import { av1Share, commonReason, emptyKind, filmCards, priorityBandLabel, priorityCards, seriesCards } from "../lib/libraryRegiePresentation";
import { restatesStatus } from "../lib/priorityReasons";
import type { DashboardItem, SeriesLibrarySummary } from "../lib/types";

const series = (overrides: Partial<SeriesLibrarySummary>): SeriesLibrarySummary => ({
  av1Count: 18, backlogCount: 69, episodeCount: 87, id: "sonarr:1", latestImportedAt: null, posterUrl: null, status: "non-av1", title: "Andor", unknownCount: 0, ...overrides,
} as SeriesLibrarySummary);

const film = (overrides: Partial<DashboardItem>): DashboardItem => ({
  codecNormalized: "h265", id: 7, mediaType: "movie", source: "radarr", status: "non-av1", title: "Dune", ...overrides,
} as DashboardItem);

describe("library presentation", () => {
  it("draws an AV1 share only from two real numbers with a positive total", () => {
    expect(av1Share(18, 87)).toEqual({ done: 18, percent: 21, total: 87 });
    expect(av1Share(87, 87)).toEqual({ done: 87, percent: 100, total: 87 });
    expect(av1Share(0, 12)).toEqual({ done: 0, percent: 0, total: 12 });
    expect(av1Share(0, 0)).toBeNull();
    expect(av1Share(undefined, 87)).toBeNull();
    expect(av1Share(3, null)).toBeNull();
    expect(av1Share(Number.NaN, 4)).toBeNull();
    // More AV1 than episodes is a contradiction, not 100%.
    expect(av1Share(9, 4)).toBeNull();
  });

  it("gives a series one line with its AV1 count and the share from the payload", () => {
    const [card] = seriesCards([series({})]);
    expect(card).toMatchObject({ id: "sonarr:1", line: "18 van 87 AV1", share: { done: 18, percent: 21, total: 87 }, title: "Andor" });
    // A series is announced in episodes, in Dutch, not under the labels of a film.
    expect(card!.accessibleName).toBe("Andor, Serie, 18 van 87 afleveringen in AV1, 69 niet-AV1");
    expect(card!.lineTone).toBeUndefined();
    // The badge on the poster is kept as it was.
    expect(card).toMatchObject({ codec: "18/87 AV1", kind: "Serie", status: "non-av1" });
    expect(seriesCards([series({ av1Count: 87, backlogCount: 0, status: "av1" })])[0]).toMatchObject({ accessibleName: "Andor, Serie, 87 van 87 afleveringen in AV1", line: "87 van 87 AV1", lineTone: "ok" });
  });

  it("puts an unknown codec first in the line of a series and never counts it as AV1", () => {
    const [card] = seriesCards([series({ av1Count: 10, backlogCount: 0, episodeCount: 12, status: "unknown", unknownCount: 2 })]);
    expect(card).toMatchObject({ accessibleName: "Andor, Serie, 10 van 12 afleveringen in AV1, 2 met onbekende codec", line: "2 codec onbekend · 10 van 12 AV1", lineTone: "unknown", share: { done: 10, percent: 83, total: 12 } });
  });

  it("draws no share for a series without episodes", () => {
    const [card] = seriesCards([series({ av1Count: 0, backlogCount: 0, episodeCount: 0, status: "unknown" })]);
    expect(card!.share).toBeNull();
    expect(card!.line).toBe("geen afleveringen bekend");
    expect(card!.accessibleName).toBe("Andor, Serie, geen afleveringen bekend");
    expect(card!.lineTone).toBe("unknown");
  });

  it("says the counts are unknown when they are inconsistent or missing, and shows no badge without numbers", () => {
    const [inconsistent] = seriesCards([series({ av1Count: 90, episodeCount: 87 })]);
    expect(inconsistent).toMatchObject({ line: "aantallen onbekend", lineTone: "unknown", share: null });
    expect(seriesCards([series({ av1Count: 3, episodeCount: 0 })])[0]!.line).toBe("aantallen onbekend");
    const [missing] = seriesCards([series({ av1Count: undefined as unknown as number })]);
    expect(missing).toMatchObject({ badge: null, line: "aantallen onbekend", lineTone: "unknown", share: null });
    // The list cells show a dash for a count that is not there, never "undefined".
    expect(missing).toMatchObject({ codec: "—", resolution: "69 niet-AV1", size: "87 afl." });
    expect(JSON.stringify(seriesCards([series({ av1Count: undefined as unknown as number, backlogCount: undefined as unknown as number, episodeCount: undefined as unknown as number })]))).not.toMatch(/undefined|NaN|null niet/);
    expect(seriesCards([series({ episodeCount: null as unknown as number })])[0]).toMatchObject({ badge: null, line: "aantallen onbekend" });
    // Numbers that are there keep their badge.
    expect(seriesCards([series({})])[0]!.badge).toBeUndefined();
  });

  it("gives a film a state and never a share", () => {
    // The route is Films: the line does not repeat the type.
    expect(filmCards([film({})])[0]).toMatchObject({ line: "Niet-AV1", share: null });
    expect(filmCards([film({ codecNormalized: "av1", status: "av1" })])[0]).toMatchObject({ line: "AV1", lineTone: "ok", share: null });
    expect(filmCards([film({ codecNormalized: "unknown", status: "unknown" })])[0]).toMatchObject({ line: "Codec onbekend", lineTone: "unknown", share: null });
  });

  it("carries the first reason of a codec chance into its row and keeps the ranking order", () => {
    const cards = priorityCards([
      film({ id: 1, priorityBand: "critical", priorityReasons: ["HEVC/H.265 biedt een gerichte opslagkans", "Groot bestand boven 8 GB"], priorityScore: 92 }),
      film({ id: 2, mediaType: "episode", priorityReasons: [], secondaryTitle: "S01E02", title: "Andor" }),
    ]);
    expect(cards.map((card) => card.id)).toEqual([1, 2]);
    expect(cards[0]).toMatchObject({ line: "Film · Niet-AV1", reason: "HEVC/H.265 biedt een gerichte opslagkans", score: 92, scoreBand: "critical", share: null });
    expect(cards[1]).toMatchObject({ kind: "Aflevering", line: "Aflevering · Niet-AV1", title: "Andor S01E02" });
    expect(cards[1]!.reason).toBeUndefined();
    // Grootste besparing mixes films and episodes, so its line keeps the type word.
    expect(priorityBandLabel("critical")).toBe("Kritiek");
    expect(priorityBandLabel("new-band")).toBeNull();
    expect(priorityBandLabel(null)).toBeNull();
  });

  it("tells an empty filter result from a library that was never synchronised", () => {
    expect(emptyKind({ hasFilters: true, synced: true })).toBe("filters");
    expect(emptyKind({ hasFilters: true, synced: false })).toBe("filters");
    expect(emptyKind({ hasFilters: false, synced: false })).toBe("unsynced");
    expect(emptyKind({ hasFilters: false, synced: true })).toBe("none");
  });
});

describe("the reason of a codec chance (Afwerking slice 2 review)", () => {
  it("takes the first reason that does not only restate the codec status", () => {
    const cards = priorityCards([
      film({ id: 1, priorityReasons: ["Bekende niet-AV1-codec biedt een opslagkans", "H.264/AVC krijgt voorrang voor de grootste codecwinst"], status: "non-av1" }),
      film({ codecNormalized: "unknown", id: 2, priorityReasons: ["Codec vraagt handmatige controle", "Codec kon nog niet betrouwbaar worden herkend"], status: "unknown" }),
      film({ id: 3, priorityReasons: ["Bekende niet-AV1-codec biedt een opslagkans"], status: "non-av1" }),
    ]);
    expect(cards.map((card) => card.reason)).toEqual(["H.264/AVC krijgt voorrang voor de grootste codecwinst", "Codec kon nog niet betrouwbaar worden herkend", undefined]);
  });

  it("shares one status filter with the media detail", () => {
    expect(restatesStatus("non-av1", "Bekende niet-AV1-codec biedt een opslagkans")).toBe(true);
    expect(restatesStatus("unknown", "Codec vraagt handmatige controle")).toBe(true);
    expect(restatesStatus("av1", "Al AV1")).toBe(true);
    expect(restatesStatus("non-av1", "HEVC/H.265 biedt een gerichte opslagkans")).toBe(false);
    expect(restatesStatus(undefined, "Codec vraagt handmatige controle")).toBe(false);
  });
});

describe("commonReason (Afwerking slice 2)", () => {
  it("picks the reason most rows share, with how many rows it covers", () => {
    expect(commonReason([{ reason: "A" }, { reason: "B" }, { reason: "A" }, {}])).toEqual({ count: 2, reason: "A", total: 4 });
  });

  it("names no common reason when none repeats, so every row keeps its own", () => {
    expect(commonReason([{ reason: "A" }, { reason: "B" }])).toBeNull();
    expect(commonReason([{ reason: "A" }])).toBeNull();
    expect(commonReason([{}, {}])).toBeNull();
  });

  it("keeps the first reason in the list on a tie", () => {
    expect(commonReason([{ reason: "B" }, { reason: "A" }, { reason: "A" }, { reason: "B" }])?.reason).toBe("B");
  });
});
