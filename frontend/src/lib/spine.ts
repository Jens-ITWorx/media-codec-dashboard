export type SpineSize = "true" | "minimum" | "unknown";

export type SpineItem = { key: string; bytes: number | null };
export type Spine = { key: string; width: number; size: SpineSize };
export type ShelfLayout = { spines: Spine[]; pxPerByte: number; used: number };
export type ShelfOptions = { min?: number; unknown?: number; max?: number };

const MIN_WIDTH = 24;
const UNKNOWN_WIDTH = 36;
const MAX_WIDTH = 140;
const SPINE_TARGET = 44;
const ESTIMATE_PHASE = "Definitieve encode";
const ESTIMATE_FROM_PROGRESS = 5;

function isKnown(bytes: number | null): bytes is number {
  return bytes !== null && Number.isFinite(bytes) && bytes > 0;
}

// One scale per shelf: width = bytes * pxPerByte. A spine that would be too
// thin gets the minimum width, which shrinks the room left for the others, so
// the split is repeated until it holds. The widest spine never passes `max`.
export function layoutShelf(items: SpineItem[], available: number, options: ShelfOptions = {}): ShelfLayout {
  const min = options.min ?? MIN_WIDTH;
  const unknown = options.unknown ?? UNKNOWN_WIDTH;
  const max = options.max ?? MAX_WIDTH;

  const known = items.filter((item): item is { key: string; bytes: number } => isKnown(item.bytes));
  const unknownCount = items.length - known.length;
  const room = available - unknownCount * unknown;
  const largest = known.reduce((top, item) => Math.max(top, item.bytes), 0);

  const small = new Set<string>();
  let scale = 0;
  for (;;) {
    const free = known.filter((item) => !small.has(item.key));
    const sum = free.reduce((total, item) => total + item.bytes, 0);
    scale = sum > 0 ? Math.min(max / largest, Math.max(0, room - small.size * min) / sum) : 0;
    const next = free.filter((item) => item.bytes * scale < min);
    if (next.length === 0) break;
    next.forEach((item) => small.add(item.key));
  }

  const spines = items.map((item): Spine => {
    if (!isKnown(item.bytes)) return { key: item.key, width: unknown, size: "unknown" };
    if (small.has(item.key)) return { key: item.key, width: min, size: "minimum" };
    return { key: item.key, width: item.bytes * scale, size: "true" };
  });
  const used = spines.reduce((total, spine) => total + spine.width, 0);
  return { spines, pxPerByte: scale, used };
}

// Share of the source that is left after conversion, 0..1. A file that grew
// counts as 1 (no gain, never a negative gain). Unknown stays null.
export function remainingShare(sourceBytes: number | null, outputBytes: number | null): number | null {
  if (!isKnown(sourceBytes)) return null;
  if (!isKnown(outputBytes)) return null;
  return Math.min(1, Math.max(0, outputBytes / sourceBytes));
}

// Tdarr only reports the size of the half-written file. Extrapolating is only
// honest during the final encode and once enough of it has run.
export function estimateShare(task: {
  phase: string;
  progress: number | null;
  sourceSizeBytes: number | null;
  outputSizeBytes: number | null;
}): number | null {
  if (task.phase !== ESTIMATE_PHASE) return null;
  if (task.progress === null || !Number.isFinite(task.progress) || task.progress < ESTIMATE_FROM_PROGRESS) return null;
  if (!isKnown(task.outputSizeBytes)) return null;
  return remainingShare(task.sourceSizeBytes, (task.outputSizeBytes * 100) / task.progress);
}

export function chunkShelves<T>(items: T[], available: number, spineTarget: number = SPINE_TARGET): T[][] {
  const per = Math.max(1, Math.floor(available / spineTarget));
  const shelves: T[][] = [];
  for (let index = 0; index < items.length; index += per) shelves.push(items.slice(index, index + per));
  return shelves;
}

/**
 * A title that fits `max` characters: cut after a whole word, with an ellipsis, when the cut keeps a fair part of the
 * room; only a single long word is cut inside. Infinity (not measured yet) keeps the title whole.
 */
export function fitWords(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max < 2) return "";
  const room = text.slice(0, max - 1);
  const space = room.search(/\s\S*$/);
  const cut = space >= Math.max(1, (max - 1) * 0.4) ? room.slice(0, space) : room;
  return `${cut.replace(/[\s·:;,(–-]+$/, "")}…`;
}
