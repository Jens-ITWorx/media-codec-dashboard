import type { DashboardItem, TdarrQueueItem, TdarrWorkspace } from "../src/lib/types";
import type { ProcessingActiveWorker, ProcessingQueueGroups } from "../src/lib/processingProjection";
import type { ShelfItem } from "../src/components/ui";
import type { RunningSpine } from "../src/lib/overviewShelf";
import type { RunningIdle } from "../src/lib/regiePresentation";

export type FixtureName = "healthy" | "stale" | "blocked" | "empty" | "longtitle" | "no-art" | "permissionerror";

const baseTitle = "The Quiet Signal";
const longTitle = "The Quiet Signal and the Long Road Through the Winter Archive — A Very Long Feature Title";

function queueItem(id: number, title: string, artwork = true, status: TdarrQueueItem["status"] = "processing"): TdarrQueueItem {
  return {
    artwork: artwork ? { mediaId: id, path: `/media/${id}.mkv`, posterUrl: "/fixture-artwork.svg" } : null,
    id,
    batchId: `fixture-batch-${id}`,
    mediaId: id,
    externalRunId: `fixture-run-${id}`,
    title,
    sourcePath: `/media/${id}.mkv`,
    tdarrPath: `/mnt/media/${id}.mkv`,
    tdarrLibraryId: "fixture-library",
    tdarrLibraryName: "Fixturebibliotheek",
    sourceSizeBytes: 4_000_000_000,
    sourceCodec: "h264",
    status,
    tdarrStatus: status,
    submittedAt: "2026-10-18T08:00:00.000Z",
    lastCheckedAt: "2026-10-18T08:01:00.000Z",
    error: null,
  };
}

const worker: ProcessingActiveWorker = {
  id: "fixture-worker",
  type: "gpu",
  file: "/mnt/media/1.mkv",
  progress: 45,
  fps: 90,
  eta: null,
  stage: "Transcode",
  startedAt: "2026-10-18T08:00:00.000Z",
  sourceSizeBytes: 4_000_000_000,
  outputSizeBytes: null,
  nodeName: "Fixture GPU",
};

export const groupsByFixture: Record<FixtureName, ProcessingQueueGroups> = {
  healthy: { handoff: [], waiting: [], processing: [queueItem(1, baseTitle)], terminal: [], unknown: [] },
  stale: { handoff: [], waiting: [], processing: [], terminal: [], unknown: [queueItem(2, "Verouderde statusfixture", true, "unknown")] },
  blocked: { handoff: [], waiting: [queueItem(3, "Gesimuleerde wachtrijtaak", true, "queued")], processing: [], terminal: [], unknown: [] },
  empty: { handoff: [], waiting: [], processing: [], terminal: [], unknown: [] },
  longtitle: { handoff: [], waiting: [], processing: [queueItem(4, longTitle)], terminal: [], unknown: [] },
  "no-art": { handoff: [], waiting: [], processing: [queueItem(5, "Artwork unavailable", false)], terminal: [], unknown: [] },
  permissionerror: { handoff: [], waiting: [], processing: [], terminal: [], unknown: [] },
};

export const workersByFixture: Record<FixtureName, ProcessingActiveWorker[]> = {
  healthy: [worker], stale: [], blocked: [], empty: [], longtitle: [], "no-art": [], permissionerror: [],
};

export const statusUnknownByFixture: Record<FixtureName, boolean> = {
  healthy: false, stale: true, blocked: false, empty: false, longtitle: false, "no-art": false, permissionerror: true,
};

export const tdarrFixture: Record<FixtureName, TdarrWorkspace> = {
  healthy: {
    configured: true, reachable: true, checkedAt: "2026-10-18T08:01:00.000Z", queue: [],
    automation: { enabled: true, status: "running", intervalMs: 30_000, batchSize: 1, maxActive: 3, active: 1, pendingReady: 0, blockedItems: 0, lastRunAt: "2026-10-18T08:00:00.000Z", lastSubmitted: 1, lastBatchId: null, lastError: null },
    error: null,
  },
  stale: {
    configured: true, reachable: false, checkedAt: "2026-10-17T08:01:00.000Z", queue: [],
    automation: { enabled: true, status: "attention", intervalMs: 30_000, batchSize: 1, maxActive: 3, active: 0, pendingReady: 0, blockedItems: 0, lastRunAt: "2026-10-17T08:00:00.000Z", lastSubmitted: 0, lastBatchId: null, lastError: "Fixture: verouderde momentopname" },
    error: "Fixture: laatste succesvolle contact is verouderd; actuele status onbekend.",
  },
  blocked: {
    configured: true, reachable: true, checkedAt: "2026-10-18T08:01:00.000Z", queue: [],
    automation: { enabled: true, status: "running", intervalMs: 30_000, batchSize: 1, maxActive: 3, active: 0, pendingReady: 0, blockedItems: 1, lastRunAt: "2026-10-18T08:00:00.000Z", lastSubmitted: 0, lastBatchId: null, lastError: null },
    error: null,
  },
  empty: {
    configured: true, reachable: true, checkedAt: "2026-10-18T08:01:00.000Z", queue: [],
    automation: { enabled: true, status: "idle", intervalMs: 30_000, batchSize: 1, maxActive: 3, active: 0, pendingReady: 0, blockedItems: 0, lastRunAt: "2026-10-18T08:00:00.000Z", lastSubmitted: 0, lastBatchId: null, lastError: null },
    error: null,
  },
  longtitle: {
    configured: true, reachable: true, checkedAt: "2026-10-18T08:01:00.000Z", queue: [],
    automation: { enabled: true, status: "running", intervalMs: 30_000, batchSize: 1, maxActive: 3, active: 1, pendingReady: 0, blockedItems: 0, lastRunAt: "2026-10-18T08:00:00.000Z", lastSubmitted: 0, lastBatchId: null, lastError: null },
    error: null,
  },
  "no-art": {
    configured: true, reachable: true, checkedAt: "2026-10-18T08:01:00.000Z", queue: [],
    automation: { enabled: true, status: "idle", intervalMs: 30_000, batchSize: 1, maxActive: 3, active: 0, pendingReady: 0, blockedItems: 0, lastRunAt: "2026-10-18T08:00:00.000Z", lastSubmitted: 0, lastBatchId: null, lastError: null },
    error: null,
  },
  permissionerror: {
    configured: true, reachable: true, checkedAt: "2026-10-18T08:01:00.000Z", queue: [],
    automation: { enabled: true, status: "idle", intervalMs: 30_000, batchSize: 1, maxActive: 3, active: 0, pendingReady: 0, blockedItems: 0, lastRunAt: "2026-10-18T08:00:00.000Z", lastSubmitted: 0, lastBatchId: null, lastError: null },
    error: null,
  },
};

export const mediaFixture: DashboardItem = {
  id: 1,
  source: "radarr",
  mediaType: "movie",
  title: baseTitle,
  codecRaw: "H.264",
  codecNormalized: "h264",
  status: "non-av1",
  resolution: "1080p",
  sizeBytes: 4_000_000_000,
  path: "/media/The Quiet Signal.mkv",
  qualityProfile: "Web 1080p",
  posterUrl: "/fixture-artwork.svg",
};

/* De plank (task 11): shelves for every screen, in the five states the visual sweep checks. Fixed data, no API. */

export type ShelfFixtureState = "running" | "blocker" | "unreachable" | "empty" | "error";

export const shelfStates: Array<{ name: ShelfFixtureState; label: string }> = [
  { name: "running", label: "Loopt" }, { name: "blocker", label: "Blokkade" }, { name: "unreachable", label: "Onbereikbaar" },
  { name: "empty", label: "Leeg" }, { name: "error", label: "Fout" },
];

/** The fields the library shelves read from a film (LibraryShelves). */
export type LibraryFilmFixture = { bytes: number | null; codec: string; id: number; imageUrl: string | null; status: DashboardItem["status"]; title: string };

/** A season of the fixture series: its label and its episodes, with their number on the spine. */
export type SeasonFixture = { label: string; episodes: ShelfItem[] };

export type ShelfFixture = {
  /** What blocks, as the Overzicht and Verwerking headings show it; null when nothing blocks. */
  blocker: { title: string; detail?: string } | null;
  /** The stale text under the blocker when Tdarr was last reached long ago. */
  stale: string | null;
  /** A failed first load: the screens show this instead of their shelves. */
  error: string | null;
  overview: { finished: ShelfItem[]; next: ShelfItem[]; running: RunningSpine | null };
  films: LibraryFilmFixture[];
  seasons: SeasonFixture[];
  quality: { label: string; items: ShelfItem[] };
  processing: { running: RunningSpine | null; idle: RunningIdle };
};

const GB = 1_000_000_000;
const poster = "/fixture-artwork.svg";
const filmCodecs = ["h264", "hevc", "av1", "mpeg2"] as const;

/** 250 films from 98 GB down to 300 MB, a few of unknown size and a few without a poster: the full Bibliotheek page. */
function films(count: number): LibraryFilmFixture[] {
  return Array.from({ length: count }, (_, index) => {
    const codec = filmCodecs[index % filmCodecs.length]!;
    return {
      bytes: index % 61 === 7 ? null : Math.round((98 * GB) / (1 + index * 0.4)) + 300_000_000,
      codec,
      id: 10_000 + index,
      imageUrl: index % 17 === 3 ? null : poster,
      status: codec === "av1" ? "av1" : index % 53 === 11 ? "unknown" : "non-av1",
      title: index === 4 ? longTitle : `Fixturefilm ${String(index + 1).padStart(3, "0")}`,
    };
  });
}

function spine(key: string, title: string, bytes: number | null, extra: Partial<ShelfItem> = {}): ShelfItem {
  return { bytes, key, posterUrl: `/api/artwork?variant=thumb&url=${encodeURIComponent(poster)}`, title, ...extra };
}

const finished: ShelfItem[] = [
  spine("done-1", "Arrival", 21.5 * GB, { outputBytes: 7.2 * GB }),
  spine("done-2", "Heat", 34 * GB, { outputBytes: 36 * GB, detail: "groter geworden, origineel behouden" }),
  spine("done-3", "Moon", 0.3 * GB, { outputBytes: 0.18 * GB }),
  spine("done-4", "Onbekende grootte", null),
];
const next: ShelfItem[] = [spine("next-1", "Dune: Part Two", 98 * GB), spine("next-2", "Kandidaat zonder poster", 12 * GB, { posterUrl: null })];
const runningTask: RunningSpine = { title: baseTitle, posterUrl: poster, bytes: 40 * GB, progress: 45, share: 0.52, phase: "Definitieve encode" };

const seasons: SeasonFixture[] = [1, 2].map((season) => ({
  label: `S0${season}`,
  episodes: Array.from({ length: season === 1 ? 8 : 10 }, (_, index) => spine(
    `s${season}e${index + 1}`,
    `S0${season}E${String(index + 1).padStart(2, "0")}`,
    index === 5 ? null : (1.2 + index * 0.35) * GB,
    { short: String(index + 1), dimmed: index % 4 === 0, detail: index % 4 === 0 ? "al AV1" : "HEVC" },
  )),
}));

const quality = { label: "Bronactie vereist", items: [spine("kw-1", "Low", 4.4 * GB, { detail: "bron onder de grens" }), spine("kw-2", "Optional", 9 * GB, { estimated: true, share: 0.6 })] };

const ready = { films: films(250), seasons, quality };
const nothing = { films: [], seasons: [], quality: { label: "Bronactie vereist", items: [] } };

export const shelfFixtures: Record<ShelfFixtureState, ShelfFixture> = {
  running: {
    blocker: null, stale: null, error: null,
    overview: { finished, next, running: runningTask },
    ...ready,
    processing: { running: runningTask, idle: { reason: "Er loopt een omzetting." } },
  },
  blocker: {
    blocker: { title: "Verwerking staat stil", detail: "Geen verwerkingsworker beschikbaar. Nieuwe omzettingen wachten." }, stale: null, error: null,
    overview: { finished, next, running: null },
    ...ready,
    processing: { running: null, idle: { reason: "Geen verwerkingsworker beschikbaar." } },
  },
  unreachable: {
    // Tdarr fell away during a conversion: the last known shelf with its time, no running spine, unknown for Tdarr.
    blocker: { title: "Tdarr niet bereikbaar" }, stale: "Laatst bijgewerkt 17-10-2026 08:01", error: null,
    overview: { finished, next: [], running: null },
    ...ready,
    processing: { running: null, idle: { reason: "Tdarr niet bereikbaar.", title: "Status onbekend" } },
  },
  empty: {
    blocker: null, stale: null, error: null,
    overview: { finished: [], next: [], running: null },
    ...nothing,
    processing: { running: null, idle: { reason: "Er loopt nu niets." } },
  },
  error: {
    blocker: null, stale: null, error: "Fixture: het platform antwoordde met HTTP 500.",
    overview: { finished: [], next: [], running: null },
    ...nothing,
    processing: { running: null, idle: { reason: "Niet geladen.", title: "Status onbekend" } },
  },
};
