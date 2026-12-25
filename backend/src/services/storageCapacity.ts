import { readFileSync, statfsSync } from "node:fs";
import { z } from "zod";

export type StorageCapacity = {
  /** What a replacement may use: on Unraid only the space above the share's floor, elsewhere the filesystem's free space. */
  availableBytes: number;
  totalBytes: number;
  /** Free space of the whole filesystem, set when `availableBytes` is lower because of the per-disk floor. */
  filesystemFreeBytes?: number;
  /** The largest file one disk or pool still takes; a file never spans disks. */
  largestFileBytes?: number;
  /** Why no replacement can be placed now, whatever the totals say. */
  blocker?: string | null;
};

/** Written by the scheduled audit on the host (`storage-allocation.json`); a container only sees the total of the share. */
const allocationSchema = z.object({
  version: z.literal(1),
  measuredAt: z.string().refine((value) => Number.isFinite(Date.parse(value))),
  share: z.string(),
  floorBytes: z.number().nonnegative(),
  pool: z.object({ name: z.string(), availableBytes: z.number().nonnegative() }).nullable(),
  disks: z.array(z.object({ name: z.string(), availableBytes: z.number().nonnegative() })),
});

const MAX_AGE_MS = 20 * 60_000;
/**
 * Below this a pool counts as full. Renaming a file on a full ZFS pool already fails, so an original on that pool
 * cannot be replaced, however much room the array has. Downloads can fill the last gigabytes during one encode.
 */
const FULL_POOL_BYTES = 5 * 1024 ** 3;

export function createStorageCapacityReader(options: {
  storagePath: string;
  allocationPath: string;
  now?: () => number;
  statfs?: (path: string) => { bavail: number; blocks: number; bsize: number };
  readFile?: (path: string) => string;
}): () => StorageCapacity {
  const now = options.now ?? Date.now;
  const statfs = options.statfs ?? statfsSync;
  const readFile = options.readFile ?? ((path: string) => readFileSync(path, "utf8"));

  function readAllocation() {
    try {
      const allocation = allocationSchema.parse(JSON.parse(readFile(options.allocationPath)));
      const age = now() - Date.parse(allocation.measuredAt);
      // A small negative age is clock drift between host and container.
      return age <= MAX_AGE_MS && age >= -MAX_AGE_MS ? allocation : null;
    } catch {
      // Absent off Unraid; unreadable or invalid says nothing about the disks. The filesystem total still counts.
      return null;
    }
  }

  return () => {
    const filesystem = statfs(options.storagePath);
    const freeBytes = filesystem.bavail * filesystem.bsize;
    const totalBytes = filesystem.blocks * filesystem.bsize;
    const allocation = readAllocation();
    if (!allocation) return { availableBytes: freeBytes, totalBytes };
    const usable = [...(allocation.pool ? [allocation.pool] : []), ...allocation.disks]
      .filter((location) => location.availableBytes > allocation.floorBytes);
    const allocatable = usable.reduce((sum, location) => sum + location.availableBytes - allocation.floorBytes, 0);
    const fullPool = allocation.pool && allocation.pool.availableBytes < FULL_POOL_BYTES ? allocation.pool.name : null;
    return {
      availableBytes: Math.min(freeBytes, allocatable),
      totalBytes,
      ...(allocatable < freeBytes ? { filesystemFreeBytes: freeBytes } : {}),
      largestFileBytes: usable.reduce((largest, location) => Math.max(largest, location.availableBytes), 0),
      blocker: fullPool
        ? `De ${fullPool}-pool is vol: een origineel dat daarop staat kan niet worden vervangen. Maak daar ruimte vrij.`
        : null,
    };
  };
}
