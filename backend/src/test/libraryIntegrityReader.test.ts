import { renameSync, writeFileSync } from "node:fs";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readLibraryIntegrity, type LibraryIntegrityReaderOptions } from "../services/libraryIntegrityReader";

const MIB = 1024 * 1024;
let root: string;
let file: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mcd-integrity-"));
  await mkdir(join(root, "Films"));
  file = join(root, "Films", "test.mkv");
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function scan(expectedBytes: number | null, overrides: Partial<LibraryIntegrityReaderOptions> = {}, sourcePath = "/Films/test.mkv") {
  return readLibraryIntegrity({ sourcePath, expectedBytes }, { root, canonicalPrefixes: ["/Films"], bytesPerSecond: 512 * MIB, ...overrides });
}

describe("read-only library integrity scan", () => {
  it("reads the complete file and reports the first qualifying zero run and longest length across read boundaries", async () => {
    const content = Buffer.alloc(5 * MIB, 17);
    content.fill(0, MIB - 51, 2 * MIB - 51);
    content.fill(0, 3 * MIB + 1);
    await writeFile(file, content);
    expect(await scan(content.length)).toEqual({
      status: "suspect", reason: "zero-run", observedBytes: content.length, bytesRead: content.length,
      firstZeroOffset: MIB - 51, longestZeroRun: 2 * MIB - 1,
    });
  });

  it("does not add disjoint short zero runs together", async () => {
    const content = Buffer.alloc(2 * MIB - 1, 0);
    content[MIB - 1] = 1;
    await writeFile(file, content);
    expect(await scan(null)).toMatchObject({ status: "clean", reason: "ok", bytesRead: content.length, firstZeroOffset: null, longestZeroRun: MIB - 1 });
  });

  it("distinguishes empty, size mismatch and failure to open", async () => {
    expect(await scan(4)).toMatchObject({ status: "unreadable", reason: "read-error", bytesRead: 0 });
    await writeFile(file, "");
    expect(await scan(0)).toMatchObject({ status: "suspect", reason: "empty", observedBytes: 0 });
    await writeFile(file, "four");
    expect(await scan(9)).toMatchObject({ status: "suspect", reason: "size-mismatch", bytesRead: 4, observedBytes: 4 });
  });

  it("rejects other libraries, traversal, directories and a junction leading outside its library", async () => {
    await mkdir(join(root, "Private"));
    await writeFile(join(root, "Private", "target.mkv"), "private");
    await symlink(join(root, "Private"), join(root, "Films", "escape"), "junction");
    for (const path of ["/Private/target.mkv", "/Films/../Private/target.mkv", "/Films/escape/target.mkv", "/Films/escape", "test.mkv"]) {
      expect(await scan(null, {}, path)).toMatchObject({ status: "unreadable", reason: "path-rejected", bytesRead: 0 });
    }
    await mkdir(join(root, "Films", "folder"));
    expect(await scan(null, {}, "/Films/folder")).toMatchObject({ status: "unreadable", reason: "path-rejected", bytesRead: 0 });
  });

  it("discards a diagnosis after the scanned generation changes", async () => {
    await writeFile(file, Buffer.alloc(2 * MIB));
    const result = await scan(2 * MIB, {
      onProgress(bytesRead) {
        if (bytesRead === MIB) writeFileSync(file, "replacement");
      },
    });
    expect(result).toMatchObject({ status: "changed", reason: "changed" });
  });

  it("discards the open descriptor's result if the inventory path disappears during the scan", async () => {
    await writeFile(file, "media");
    const result = await scan(5, { onProgress() { renameSync(file, join(root, "Films", "moved.mkv")); } });
    expect(result).toMatchObject({ bytesRead: 5, status: "changed", reason: "changed" });
  });

  it("aborts an in-progress or pre-cancelled read without publishing a partial result", async () => {
    await writeFile(file, Buffer.alloc(2 * MIB));
    const controller = new AbortController();
    const progress: number[] = [];
    await expect(scan(null, {
      signal: controller.signal,
      onProgress(bytes) { progress.push(bytes); controller.abort(); },
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(progress).toEqual([MIB]);
    await expect(scan(null, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  });
});
