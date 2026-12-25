import { describe, expect, it } from "vitest";

import { createStorageCapacityReader } from "../services/storageCapacity";

const GiB = 1024 ** 3;
const NOW = Date.parse("2026-12-24T13:00:00.000Z");

function reader(allocation: unknown, options: { freeGiB?: number; raw?: string } = {}) {
  return createStorageCapacityReader({
    storagePath: "/tdarr-output",
    allocationPath: "/audit/storage-allocation.json",
    now: () => NOW,
    statfs: () => ({ bavail: (options.freeGiB ?? 200) * 1024, blocks: 40_000 * 1024, bsize: 1024 ** 2 }),
    readFile: (path) => {
      expect(path).toBe("/audit/storage-allocation.json");
      if (options.raw !== undefined) return options.raw;
      if (allocation === null) throw Object.assign(new Error("missing"), { code: "ENOENT" });
      return JSON.stringify(allocation);
    },
  });
}

const snapshot = (overrides: Record<string, unknown> = {}) => ({
  version: 1, measuredAt: "2026-12-24T13:55:00+01:00", share: "Media", floorBytes: 20 * GiB,
  pool: { name: "ssd", availableBytes: 100 * GiB },
  disks: [{ name: "disk1", availableBytes: 12 * GiB }, { name: "disk9", availableBytes: 27 * GiB }],
  ...overrides,
});

describe("storage capacity reader", () => {
  it("counts only the space above the share's floor, per disk and pool", () => {
    expect(reader(snapshot())()).toEqual({
      availableBytes: 87 * GiB, totalBytes: 40_000 * GiB, filesystemFreeBytes: 200 * GiB, largestFileBytes: 100 * GiB, blocker: null,
    });
  });

  it("names a full pool as the blocker, whatever the array still has", () => {
    const capacity = reader(snapshot({ pool: { name: "ssd", availableBytes: 0 }, disks: [{ name: "disk1", availableBytes: 900 * GiB }] }))();
    expect(capacity).toMatchObject({ availableBytes: 200 * GiB, largestFileBytes: 900 * GiB });
    expect(capacity.blocker).toContain("ssd-pool is vol");
  });

  it("does not call a pool below the floor but with room left full", () => {
    expect(reader(snapshot({ pool: { name: "ssd", availableBytes: 6 * GiB } }))()).toMatchObject({ availableBytes: 7 * GiB, blocker: null });
  });

  it("reports nothing usable when every disk is below the floor", () => {
    expect(reader(snapshot({ pool: null, disks: [{ name: "disk1", availableBytes: 19 * GiB }] }))())
      .toMatchObject({ availableBytes: 0, largestFileBytes: 0, blocker: null });
  });

  it.each([
    ["is absent", null, undefined],
    ["is older than 20 minutes", snapshot({ measuredAt: "2026-12-24T12:39:00.000Z" }), undefined],
    ["lies in the future", snapshot({ measuredAt: "2026-12-25T13:00:00.000Z" }), undefined],
    ["has another version", snapshot({ version: 2 }), undefined],
    ["is half written", null, "{\"version\":1,"],
  ])("falls back to the filesystem's free space when the snapshot %s", (_label, allocation, raw) => {
    expect(reader(allocation, { raw })()).toEqual({ availableBytes: 200 * GiB, totalBytes: 40_000 * GiB });
  });
});
