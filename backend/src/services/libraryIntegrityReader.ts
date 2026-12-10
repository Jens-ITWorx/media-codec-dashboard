import { constants, type BigIntStats } from "node:fs";
import { open, realpath, stat, type FileHandle } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const BLOCK_BYTES = 1024 * 1024;
const DEFAULT_RATE = 32 * BLOCK_BYTES;

export type LibraryIntegrityInput = {
  sourcePath: string;
  expectedBytes: number | null;
  library?: "sonarr" | "radarr";
};

export type LibraryIntegrityReaderOptions = {
  root: string | null | undefined;
  canonicalPrefixes: readonly string[];
  signal?: AbortSignal;
  bytesPerSecond?: number;
  onProgress?: (bytesRead: number) => void;
};

export type LibraryIntegrityResult = {
  status: "clean" | "suspect" | "unreadable" | "changed";
  reason: "ok" | "zero-run" | "empty" | "size-mismatch" | "read-error" | "path-rejected" | "changed";
  bytesRead: number;
  observedBytes: number | null;
  /** First byte of the first run of at least 1 MiB. */
  firstZeroOffset: number | null;
  longestZeroRun: number;
};

function within(path: string, root: string): boolean {
  const part = relative(root, path);
  return part !== "" && !isAbsolute(part) && part !== ".." && !part.startsWith(`..${sep}`);
}

function sameGeneration(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size &&
    left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

function checkAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("Integriteitscontrole afgebroken", "AbortError");
}

/** Read only the inventory generation inside its configured media mount. A suspect run is evidence for review. */
export async function readLibraryIntegrity(
  input: LibraryIntegrityInput,
  { root, canonicalPrefixes, signal, bytesPerSecond = DEFAULT_RATE, onProgress }: LibraryIntegrityReaderOptions,
): Promise<LibraryIntegrityResult> {
  const result: LibraryIntegrityResult = {
    status: "unreadable", reason: "path-rejected", bytesRead: 0, observedBytes: null, firstZeroOffset: null, longestZeroRun: 0,
  };
  const changed = (): LibraryIntegrityResult => ({ ...result, status: "changed", reason: "changed" });
  checkAborted(signal);
  const path = input.sourcePath;
  if (!root || !path.startsWith("/") || path.includes("\\") || path.includes("\0") ||
      (process.platform === "win32" && path.includes(":")) ||
      path.split("/").slice(1).some(segment => !segment || segment === "." || segment === "..")) return result;
  const prefix = canonicalPrefixes.map(p => p.replace(/\/+$/, "")).find(p => p.startsWith("/") && path.startsWith(`${p}/`));
  if (!prefix) return result;

  let handle: FileHandle | undefined;
  try {
    const mediaRoot = await realpath(root);
    const allowedRoot = await realpath(resolve(mediaRoot, `.${prefix}`));
    if (!within(allowedRoot, mediaRoot)) return result;
    const candidate = resolve(mediaRoot, `.${path}`);
    const target = await realpath(candidate);
    if (!within(target, allowedRoot)) return result;
    const beforeOpen = await stat(target, { bigint: true });
    if (!beforeOpen.isFile()) return result;
    checkAborted(signal);
    handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const initial = await handle.stat({ bigint: true });
    if (!initial.isFile()) return result;
    if (!sameGeneration(initial, beforeOpen)) return changed();
    // On the deployment host, verify the opened object itself before reading through the descriptor.
    const openedPath = await realpath(process.platform === "linux" ? `/proc/self/fd/${handle.fd}` : candidate);
    if (!within(openedPath, allowedRoot) || relative(target, openedPath) !== "") return result;
    result.observedBytes = Number(initial.size);
    const rate = Number.isFinite(bytesPerSecond) && bytesPerSecond > 0 ? bytesPerSecond : DEFAULT_RATE;
    const buffer = Buffer.allocUnsafe(Math.min(BLOCK_BYTES, result.observedBytes));
    let trailingZeros = 0;
    while (result.bytesRead < result.observedBytes) {
      checkAborted(signal);
      const start = performance.now();
      const length = Math.min(buffer.length, result.observedBytes - result.bytesRead);
      const { bytesRead } = await handle.read(buffer, 0, length, null);
      if (bytesRead === 0) break;
      const block = buffer.subarray(0, bytesRead);
      let cursor = 0;
      while (cursor < bytesRead) {
        if (block[cursor] !== 0) {
          trailingZeros = 0;
          cursor = block.indexOf(0, cursor + 1);
          if (cursor < 0) break;
        }
        const zeroStart = cursor;
        while (cursor < bytesRead && block[cursor] === 0) cursor++;
        trailingZeros += cursor - zeroStart;
        result.longestZeroRun = Math.max(result.longestZeroRun, trailingZeros);
        if (trailingZeros >= BLOCK_BYTES && result.firstZeroOffset === null) {
          result.firstZeroOffset = result.bytesRead + cursor - trailingZeros;
        }
      }
      result.bytesRead += bytesRead;
      onProgress?.(result.bytesRead);
      checkAborted(signal);
      const wait = bytesRead * 1000 / rate - (performance.now() - start);
      if (wait >= 1) await delay(Math.ceil(wait), undefined, { signal });
    }
    checkAborted(signal);
    try {
      const currentPath = await realpath(candidate);
      if (relative(target, currentPath) !== "") return changed();
      const current = await stat(currentPath, { bigint: true });
      if (!sameGeneration(initial, current) || !sameGeneration(initial, await handle.stat({ bigint: true }))) return changed();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return changed();
      throw error;
    }
    checkAborted(signal);
    if (result.bytesRead !== result.observedBytes) return { ...result, reason: "read-error" };
    if (result.observedBytes === 0) return { ...result, status: "suspect", reason: "empty" };
    if (input.expectedBytes !== null && input.expectedBytes !== result.observedBytes) return { ...result, status: "suspect", reason: "size-mismatch" };
    if (result.firstZeroOffset !== null) return { ...result, status: "suspect", reason: "zero-run" };
    return { ...result, status: "clean", reason: "ok" };
  } catch {
    checkAborted(signal);
    return { ...result, reason: "read-error" };
  } finally {
    await handle?.close();
  }
}
