// The Overzicht shelf (De plank): what was finished, what runs now and what comes next, on one shelf. Everything is
// read from existing payloads: the ledger for the finished conversions, the live Tdarr task, the queue and then the
// automation candidates. Unknown stays unknown: a size that is not reported is null, never 0, and nothing that only
// Tdarr can tell is claimed while Tdarr is stale.
import type { ShelfItem } from "../components/ui/Shelf";
import type { CandidatePreview } from "../hooks/useCandidates";
import { toArtworkProxyUrl } from "./artwork";
import { formatBytes, formatCodec, formatPercent, titleWithEpisode } from "./formatters";
import { getOverviewActiveTask, getOverviewQueuePreview } from "./overviewPresentation";
import { getProcessingProjection, getProcessingQueueRows } from "./processingProjection";
import type { RunningTask } from "./regiePresentation";
import { estimateShare } from "./spine";
import type { LedgerItem, LiveOperations, QualityControlWorkspace } from "./types";
import { workerPhase } from "./workerPresentation";

const SIDE = 8;
const CANDIDATES = 5;
/** Hybride v3: Overzicht shows a full cabinet, each side up to 48 files and up to 12 candidates. */
export const DENSE_SHELF = { side: 48, candidates: 12 } as const;

export type RunningSpine = {
  title: string; posterUrl: string | null; bytes: number | null; progress: number | null; share: number | null; phase: string;
  /** Hybride v3 hero: the source codec, the speed Tdarr reports now, the worker that runs it and its node. */
  codec?: string | null; fps?: number | null; key?: string | null; node?: string | null;
};

/** What the block under the shelf shows for a chosen spine: title, source, current size, outcome and where to look. */
export type SpinePick = { title: string; source: string; now: string; outcome: string; open: { kind: "dossier"; title: string } | { kind: "queue" } | { kind: "processing" } };
export type OverviewShelfItem = ShelfItem & { pick: SpinePick };

export type OverviewShelfInput = {
  ledger: LedgerItem[] | null;
  data: QualityControlWorkspace | null;
  live: LiveOperations | null | undefined;
  candidates: CandidatePreview | null;
  /** The candidates read has not answered, failed, or only the last answer is left: what follows the queue is unknown. */
  candidatesUnknown?: boolean;
  tdarrStale: boolean;
  /** How many files each side and the candidates may hold; Overzicht passes `DENSE_SHELF`. */
  limits?: { side: number; candidates: number };
};
/** `handoff`: tasks handed to Tdarr that it has not confirmed yet; they start before anything on the "next" side. */
export type OverviewShelf = { finished: OverviewShelfItem[]; running: RunningSpine | null; next: OverviewShelfItem[]; nextKnown: boolean; handoff: number };

const isKnown = (bytes: number | null | undefined): bytes is number => bytes != null && Number.isFinite(bytes) && bytes > 0;
const size = (bytes: number | null | undefined): string => isKnown(bytes) ? formatBytes(bytes) : "grootte onbekend";
const withCodec = (text: string, codec: string | null | undefined): string => codec ? `${text} · ${formatCodec(codec)}` : text;

/**
 * The running conversion as a spine: its source size, its progress and, only during "Definitieve encode" from 5 %, the
 * estimated share that is left (`estimateShare`). Shared by Overzicht and Verwerking, so both say the same.
 */
export function toRunningSpine(task: RunningTask): RunningSpine {
  const phase = workerPhase(task.worker);
  const bytes = task.worker.sourceSizeBytes ?? null;
  return {
    title: task.title,
    posterUrl: task.posterUrl,
    bytes,
    progress: task.progress,
    share: estimateShare({ phase, progress: task.progress, sourceSizeBytes: bytes, outputSizeBytes: task.worker.outputSizeBytes ?? null }),
    phase,
    codec: task.codec ?? null,
    fps: task.worker.fps != null && Number.isFinite(task.worker.fps) && task.worker.fps > 0 ? task.worker.fps : null,
    key: `${task.worker.nodeName ?? ""}:${task.worker.id}:${task.worker.file ?? ""}`,
    node: task.worker.nodeName ?? null,
  };
}

/**
 * The key of a finished conversion. The ledger can hold two conversions of the same file and its answer carries no
 * run id, so the key is the file with its completion time, and a counter for what still repeats (in payload order,
 * so it stays the same on the next poll).
 */
function finishedKeys(items: LedgerItem[]): string[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const base = `klaar-${item.mediaId}-${item.completedAt ?? "onbekend"}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}-${count + 1}`;
  });
}

function finishedItem(item: LedgerItem, key: string): OverviewShelfItem {
  const title = item.secondaryTitle ? `${item.title} · ${item.secondaryTitle}` : item.title;
  const output = item.outputSizeBytes ?? item.sizeBytes;
  const saving = item.savingPercent != null && Number.isFinite(item.savingPercent) && item.savingPercent > 0 ? `, ${formatPercent(item.savingPercent, 0)} kleiner` : "";
  return {
    key,
    title,
    detail: "omgezet",
    tone: "done",
    bytes: item.sourceSizeBytes,
    outputBytes: output,
    posterUrl: toArtworkProxyUrl(item.posterUrl ?? null, "thumb"),
    pick: {
      title,
      source: withCodec(size(item.sourceSizeBytes), item.sourceCodec),
      now: withCodec(isKnown(output) ? formatBytes(output) : "onbekend", item.outputCodec ?? item.currentCodec),
      outcome: `Omgezet${saving}`,
      open: { kind: "dossier", title: item.title },
    },
  };
}

/**
 * The Overzicht shelf. Finished: the converted files of the ledger, by default at most eight (`limits`), the oldest on the left so the
 * newest stands next to the running task. Next: the waiting queue in payload order, then the candidates (by default at most five,
 * without poster and without an estimate of their new size), by default at most eight, every file once and never the one that
 * runs. While Tdarr is stale nothing runs on the shelf and the order is the last known one.
 */
export function getOverviewShelf({ candidates, candidatesUnknown = false, data, ledger, limits, live, tdarrStale }: OverviewShelfInput): OverviewShelf {
  const side = limits?.side ?? SIDE;
  const converted = (ledger ?? []).filter((item) => item.outcome === "converted").slice(0, side);
  const keys = finishedKeys(converted);
  const finished = converted.map((item, index) => finishedItem(item, keys[index]!)).reverse();

  const active = getOverviewActiveTask(data, live);
  const taken = new Set<number>();
  if (active) {
    // The queue items behind the running worker (by its exact Tdarr path) never stand on the "next" side.
    const projection = getProcessingProjection(live?.tdarr, data);
    getProcessingQueueRows(live?.tdarr?.queue ?? [], data?.processing ?? [], projection.workers)
      .filter((row) => row.worker?.id === active.worker.id && row.worker.file === active.worker.file)
      .forEach((row) => taken.add(row.item.mediaId));
  }

  const next: OverviewShelfItem[] = [];
  const add = (mediaId: number, item: OverviewShelfItem) => {
    if (next.length >= side || taken.has(mediaId)) return;
    taken.add(mediaId);
    next.push(item);
  };
  const preview = getOverviewQueuePreview(data, live, Number.MAX_SAFE_INTEGER);
  for (const row of preview.rows) {
    const title = titleWithEpisode(row.qualityItem?.title ?? row.item.title, row.item.sourcePath);
    const bytes = row.item.sourceSizeBytes ?? null;
    add(row.item.mediaId, {
      key: `wachtrij-${row.item.mediaId}`,
      title,
      detail: "in de wachtrij",
      bytes,
      posterUrl: toArtworkProxyUrl(row.posterUrl, "thumb"),
      pick: {
        title,
        source: withCodec(size(bytes), row.item.sourceCodec),
        now: "Nog niet omgezet",
        outcome: row.waitLabel ? `Wacht in de wachtrij, al ${row.waitLabel}` : "Wacht in de wachtrij",
        open: { kind: "queue" },
      },
    });
  }
  // A queue that fills the side on its own leaves no place for the candidates, so they cannot make it incomplete.
  const queueFillsSide = next.length >= side;
  const proposed = (candidates?.items ?? []).filter((item) => !taken.has(item.mediaId)).slice(0, limits?.candidates ?? CANDIDATES);
  for (const item of proposed) {
    const title = item.secondaryTitle ? `${item.title} · ${item.secondaryTitle}` : item.title;
    add(item.mediaId, {
      key: `kandidaat-${item.mediaId}`,
      title,
      detail: "kandidaat",
      bytes: item.sizeBytes,
      posterUrl: toArtworkProxyUrl(item.posterUrl ?? null, "thumb"),
      pick: {
        title,
        source: [size(item.sizeBytes), formatCodec(item.codec), item.sourceTier].filter(Boolean).join(" · "),
        now: "Nog niet omgezet",
        outcome: `Kandidaat: ${item.reason}`,
        open: { kind: "queue" },
      },
    });
  }

  const running = active && !tdarrStale ? toRunningSpine(active) : null;

  // Handed-over tasks are not on the shelf (Tdarr has not confirmed them) but start first: the order is not confirmed.
  // Unknown candidates leave what follows the queue unknown, unless the queue fills the side.
  const nextKnown = !tdarrStale && preview.reachable && preview.known && preview.handoff === 0 && (!candidatesUnknown || queueFillsSide);
  return { finished, running, next, nextKnown, handoff: preview.handoff };
}
