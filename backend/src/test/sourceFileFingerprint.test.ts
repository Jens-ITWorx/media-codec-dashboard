import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, stat, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createSourceFileExistence, createSourceFileFingerprintReader } from "../services/sourceFileFingerprint";
import { mapWithConcurrency } from "../routes/operations";
const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, {recursive:true, force:true}); });
describe("bounded current-source fingerprint", () => {
  it("matches the auditor identity and changes with the actual physical generation", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mcd-fingerprint-")); dirs.push(dir);
    await mkdir(join(dir, "Films")); const file = join(dir, "Films", "film.mkv"); await writeFile(file,"one");
    const read = createSourceFileFingerprintReader(dir, ["/Films"]);
    const source = await stat(file,{bigint:true}); const first = await read("/Films/film.mkv");
    expect(first).toBe(createHash("sha256").update(`${source.size}:${source.mtimeNs}`).digest("hex"));
    await writeFile(file,"another generation"); expect(await read("/Films/film.mkv")).not.toBe(first);
  });
  it("rejects missing mounts, traversal, non-files and unmapped source paths", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mcd-fingerprint-")); dirs.push(dir); await mkdir(join(dir,"Films"));
    await mkdir(join(dir,"Private")); await writeFile(join(dir,"Private","file.mkv"),"private");
    const read = createSourceFileFingerprintReader(dir,["/Films"]);
    for (const path of ["/Films/../Private/file.mkv", "/Films/./file.mkv", "/Films/../../outside", "/run/secrets/token", "/Films/", "/Films/missing", "relative", "/Series/file"]) expect(await read(path)).toBeNull();
    await symlink(join(dir,"Private"),join(dir,"Films","escape"),"junction");
    expect(await read("/Films/escape/file.mkv")).toBeNull();
    expect(await createSourceFileFingerprintReader(null,["/Films"])("/Films/file")).toBeNull();
  });
});

describe("source file existence for the recovery review", () => {
  it("reports present and missing only below a reachable, non-empty library root", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mcd-exists-")); dirs.push(dir);
    await mkdir(join(dir, "Films")); await writeFile(join(dir, "Films", "film.mkv"), "one");
    await mkdir(join(dir, "Series"));
    const exists = createSourceFileExistence(dir, ["/Films", "/Series", "/Absent"]);
    const review = exists.forReview();
    expect(await review("/Films/film.mkv")).toBe("present");
    expect(await review("/Films/gone.mkv")).toBe("missing");
    expect(await exists("/Films/gone.mkv")).toBe("missing");
    // An empty or absent library root looks like an unmounted share: never "missing".
    expect(await review("/Series/episode.mkv")).toBe("unknown");
    expect(await review("/Absent/file.mkv")).toBe("unknown");
    for (const path of ["/Films/../Series/x.mkv", "relative", "/Other/file.mkv"]) expect(await review(path)).toBe("unknown");
    expect(await createSourceFileExistence(join(dir, "nope"), ["/Films"]).forReview()("/Films/film.mkv")).toBe("unknown");
    expect(await createSourceFileExistence(null, ["/Films"])("/Films/film.mkv")).toBe("unknown");
  });

  it("re-checks the library root before missing when a whole directory is gone", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mcd-exists-")); dirs.push(dir);
    await mkdir(join(dir, "Films", "Film (2024)"), { recursive: true }); await writeFile(join(dir, "Films", "Film (2024)", "film.mkv"), "one");
    await writeFile(join(dir, "Films", "keep.mkv"), "keep");
    const exists = createSourceFileExistence(dir, ["/Films"]);
    expect(await exists.forReview()("/Films/Film (2024)/film.mkv")).toBe("present");
    // The folder is gone while the share still holds entries: missing.
    await rm(join(dir, "Films", "Film (2024)"), { recursive: true });
    const review = exists.forReview();
    expect(await review("/Films/keep.mkv")).toBe("present");
    await rm(join(dir, "Films", "keep.mkv"));
    // The share empties during the review (an unmount): the cached root view
    // is re-checked before "missing", so the answer is unknown.
    expect(await review("/Films/Film (2024)/film.mkv")).toBe("unknown");
    await writeFile(join(dir, "Films", "keep.mkv"), "keep");
    expect(await exists.forReview()("/Films/Film (2024)/film.mkv")).toBe("missing");
  });

  it("lists each directory once per review instead of opening every file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mcd-exists-")); dirs.push(dir);
    const season = join(dir, "Series", "Show", "Season 01");
    await mkdir(season, { recursive: true });
    for (const name of ["e1.mkv", "e2.mkv", "e3.mkv"]) await writeFile(join(season, name), "x");
    await mkdir(join(season, "e4.mkv"));
    const calls = { readdir: 0, stat: 0, opendir: 0 };
    const io = {
      readdir: async (path: string) => { calls.readdir += 1; return (await import("node:fs/promises")).readdir(path, { withFileTypes: true }); },
      stat: async (path: string) => { calls.stat += 1; return (await import("node:fs/promises")).stat(path); },
      opendir: async (path: string) => { calls.opendir += 1; return (await import("node:fs/promises")).opendir(path); },
    };
    const review = createSourceFileExistence(dir, ["/Series"], { io }).forReview();
    const paths = ["e1.mkv", "e2.mkv", "e3.mkv", "gone-a.mkv", "gone-b.mkv", "e4.mkv"].map(name => `/Series/Show/Season 01/${name}`);
    await review.prepare(paths);
    const results = await Promise.all(paths.map(path => review(path)));
    expect(results).toEqual(["present", "present", "present", "missing", "missing", "unknown"]);
    // One listing for the season; present files need nothing else. Each name
    // the listing lacks is confirmed by the exact per-file check (stat plus
    // the root guard), so "missing" is only ever what that check says.
    expect(calls.readdir).toBe(1);
    expect(calls.stat).toBe(2);
    expect(calls.opendir).toBe(1 + 2);
  });

  it("treats a name absent from the listing only as a hint that the file itself must confirm", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mcd-exists-")); dirs.push(dir);
    await mkdir(join(dir, "Films", "A"), { recursive: true });
    await writeFile(join(dir, "Films", "A", "film.mkv"), "x");
    await writeFile(join(dir, "Films", "A", "other.mkv"), "x");
    const real = await import("node:fs/promises");
    let statError: string | null = null;
    const io = {
      // The listing leaves film.mkv out, as a different name normalisation or case would.
      readdir: async (path: string) => (await real.readdir(path, { withFileTypes: true })).filter(entry => entry.name !== "film.mkv"),
      stat: async (path: string) => { if (statError) throw Object.assign(new Error(statError), { code: statError }); return real.stat(path); },
      opendir: (path: string) => real.opendir(path),
    };
    const exists = createSourceFileExistence(dir, ["/Films"], { io });
    expect(await exists.forReview()("/Films/A/film.mkv")).toBe("present");
    statError = "EIO";
    expect(await exists.forReview()("/Films/A/film.mkv")).toBe("unknown");
    statError = "ESTALE";
    expect(await exists.forReview()("/Films/A/gone.mkv")).toBe("unknown");
    statError = null;
    expect(await exists.forReview()("/Films/A/gone.mkv")).toBe("missing");
  });

  it("falls back to the file itself when a listing cannot settle the answer", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mcd-exists-")); dirs.push(dir);
    await mkdir(join(dir, "Films", "A"), { recursive: true });
    await writeFile(join(dir, "Films", "A", "film.mkv"), "x");
    await writeFile(join(dir, "Films", "A", "other.mkv"), "x");
    // File symlinks need extra rights on Windows; the production share is Linux.
    const linked = await symlink(join(dir, "Films", "A", "film.mkv"), join(dir, "Films", "A", "link.mkv")).then(() => true, () => false);
    const real = await import("node:fs/promises");
    let undecodable = false;
    let listingFails = false;
    const io = {
      readdir: async (path: string) => {
        if (listingFails) throw Object.assign(new Error("EIO"), { code: "EIO" });
        const entries = await real.readdir(path, { withFileTypes: true });
        // A name that is not valid UTF-8 comes back with U+FFFD: absence can then not be read from the listing.
        return undecodable ? [...entries, Object.assign(Object.create(Object.getPrototypeOf(entries[0]!)), { ...entries[0], name: "bad�name.mkv" })] : entries;
      },
      stat: (path: string) => real.stat(path), opendir: (path: string) => real.opendir(path),
    };
    const exists = createSourceFileExistence(dir, ["/Films"], { io });
    // A symlink is followed like before.
    if (linked) expect(await exists.forReview()("/Films/A/link.mkv")).toBe("present");
    undecodable = true;
    expect(await exists.forReview()("/Films/A/gone.mkv")).toBe("missing");
    expect(await exists.forReview()("/Films/A/film.mkv")).toBe("present");
    undecodable = false; listingFails = true;
    expect(await exists.forReview()("/Films/A/film.mkv")).toBe("present");
    expect(await exists.forReview()("/Films/A/gone.mkv")).toBe("missing");
  });

  it("lets the library-root guard decide when a folder listing is empty", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mcd-exists-")); dirs.push(dir);
    await mkdir(join(dir, "Films", "Empty"), { recursive: true });
    await writeFile(join(dir, "Films", "keep.mkv"), "x");
    const exists = createSourceFileExistence(dir, ["/Films"]);
    const review = exists.forReview();
    expect(await review("/Films/keep.mkv")).toBe("present");
    await rm(join(dir, "Films", "keep.mkv"));
    // Only the empty folder is left: the root guard decides, and the root still holds "Empty".
    expect(await review("/Films/Empty/film.mkv")).toBe("missing");
  });

  it("checks a bounded number of files at a time and keeps the order", async () => {
    let active = 0;
    let peak = 0;
    const results = await mapWithConcurrency(Array.from({ length: 30 }, (_, index) => index), 8, async (value) => {
      active += 1; peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
      return value * 2;
    });
    expect(peak).toBe(8);
    expect(results).toEqual(Array.from({ length: 30 }, (_, index) => index * 2));
    expect(await mapWithConcurrency([], 8, async (value) => value)).toEqual([]);
  });
});
