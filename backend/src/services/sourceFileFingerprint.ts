import { createHash } from "node:crypto";
import type { Dir, Dirent, Stats } from "node:fs";
import { opendir, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";

export type SourceFileState = "present" | "missing" | "unknown";

/** Checks paths against one resolved view of the media roots. */
export type SourceFileCheck = (canonicalPath: string) => Promise<SourceFileState>;

/** A check context for one review; see `forReview`. */
export type SourceFileReviewCheck = SourceFileCheck & {
  /** Lists the folders of these paths up front, a bounded number at a time. Optional: checks list on demand. */
  prepare: (canonicalPaths: readonly string[]) => Promise<void>;
};

export type SourceFileExistence = SourceFileCheck & {
  /**
   * A check context for one review: the media root and every library root are
   * resolved and probed once, and every folder is listed once, shared by all
   * paths checked through it. On the Unraid user share (shfs) every cold
   * lookup is slow; one listing per folder answers every present file, and
   * only names it lacks are looked up, in an already listed folder.
   */
  forReview: () => SourceFileReviewCheck;
};

/** File-system calls, replaceable in tests. */
export type SourceFileIo = {
  readdir: (path: string) => Promise<Dirent[]>;
  stat: (path: string) => Promise<Stats>;
  opendir: (path: string) => Promise<Dir>;
};

/** Folders listed at the same time by `prepare`: the user share barely gains from more (measured on the server). */
export const SOURCE_FOLDER_LIST_CONCURRENCY = 8;

/**
 * Whether a canonical media path still exists inside the read-only media root.
 * "missing" requires the library root itself to be reachable, so an absent
 * mount never makes every file look deleted.
 */
export function createSourceFileExistence(root: string | null | undefined, canonicalPrefixes: readonly string[], options: { io?: Partial<SourceFileIo> } = {}): SourceFileExistence {
  const io: SourceFileIo = {
    readdir: (path) => readdir(path, { withFileTypes: true }),
    stat: (path) => stat(path),
    opendir: (path) => opendir(path),
    ...options.io,
  };
  const within = (path: string, base: string) => { const rel = relative(base, path); return rel !== "" && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`); };
  const rootStillHoldsEntries = async (directoryPath: string): Promise<boolean> => {
    try {
      const directory = await io.opendir(directoryPath);
      try { return (await directory.read()) !== null; } finally { await directory.close().catch(() => undefined); }
    } catch { return false; }
  };
  const forReview = (): SourceFileReviewCheck => {
    let mediaRoot: Promise<string | null> | null = null;
    const allowedRoots = new Map<string, Promise<string | null>>();
    const resolveMediaRoot = () => mediaRoot ??= root ? realpath(root).catch(() => null) : Promise.resolve(null);
    // A library root counts only when it resolves inside the media root and
    // holds at least one entry: an empty directory is what an unmounted share
    // looks like. One directory entry is enough, never a full listing.
    const resolveAllowedRoot = (prefix: string) => {
      let resolved = allowedRoots.get(prefix);
      if (!resolved) {
        resolved = (async () => {
          const base = await resolveMediaRoot();
          if (!base) return null;
          try {
            const allowedRoot = await realpath(resolve(base, `.${prefix}`));
            if (!within(allowedRoot, base)) return null;
            return (await rootStillHoldsEntries(allowedRoot)) ? allowedRoot : null;
          } catch { return null; }
        })();
        allowedRoots.set(prefix, resolved);
      }
      return resolved;
    };
    // One listing per folder for this review. It only ever proves presence.
    type Listing = { usable: true; entries: Map<string, Dirent> } | { usable: false };
    const listings = new Map<string, Promise<Listing>>();
    const listFolder = (folder: string): Promise<Listing> => {
      let listing = listings.get(folder);
      if (!listing) {
        listing = io.readdir(folder).then(
          (entries): Listing => ({ usable: true, entries: new Map(entries.map(entry => [entry.name, entry])) }),
          (): Listing => ({ usable: false }));
        listings.set(folder, listing);
      }
      return listing;
    };
    // The file inside its library root, or null for a path we may not answer for.
    const locate = async (canonicalPath: string): Promise<{ candidate: string; allowedRoot: string } | null> => {
      if (!root || !canonicalPath.startsWith("/") || canonicalPath.includes("\\") || canonicalPath.includes("\0")) return null;
      if (canonicalPath.split("/").some(segment => segment === "." || segment === "..")) return null;
      const prefix = canonicalPrefixes.find(value => value.startsWith("/") && value !== "/" && canonicalPath.startsWith(`${value.replace(/\/+$/, "")}/`));
      if (!prefix) return null;
      const base = await resolveMediaRoot();
      const allowedRoot = await resolveAllowedRoot(prefix);
      if (!base || !allowedRoot) return null;
      const candidate = resolve(base, `.${canonicalPath}`);
      return within(candidate, allowedRoot) ? { candidate, allowedRoot } : null;
    };
    // The answer from the file itself, exactly as before folder listings.
    const fromFile = async (candidate: string, allowedRoot: string): Promise<SourceFileState> => {
      try {
        return (await io.stat(candidate)).isFile() ? "present" : "unknown";
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return "unknown";
        // The cached root answer may predate a share that dropped during
        // this review: confirm the root still holds an entry before "missing".
        return (await rootStillHoldsEntries(allowedRoot)) ? "missing" : "unknown";
      }
    };
    const check = async (canonicalPath: string): Promise<SourceFileState> => {
      try {
        const located = await locate(canonicalPath);
        if (!located) return "unknown";
        const { candidate, allowedRoot } = located;
        const listing = await listFolder(dirname(candidate));
        if (listing.usable) {
          const entry = listing.entries.get(basename(candidate));
          if (entry?.isFile()) return "present";
          if (entry?.isDirectory()) return "unknown";
        }
        // A name the listing lacks is only a hint: "missing" comes solely from
        // the exact per-file check (stat, ENOENT and the root guard), so an
        // I/O error, a stale handle or a name spelled differently in the
        // listing can never turn into "missing". A symlink, an unknown entry
        // type or an unusable listing is settled the same way. The folder is
        // already listed, so this lookup is cheap.
        return await fromFile(candidate, allowedRoot);
      } catch { return "unknown"; }
    };
    const prepare = async (canonicalPaths: readonly string[]) => {
      const folders = new Set<string>();
      for (const path of canonicalPaths) {
        const located = await locate(path).catch(() => null);
        if (located) folders.add(dirname(located.candidate));
      }
      const queue = [...folders];
      await Promise.all(Array.from({ length: Math.min(SOURCE_FOLDER_LIST_CONCURRENCY, queue.length) }, async () => {
        for (let folder = queue.shift(); folder !== undefined; folder = queue.shift()) await listFolder(folder);
      }));
    };
    return Object.assign(check, { prepare });
  };
  // A single check resolves the roots afresh, as before.
  const check = ((canonicalPath: string) => forReview()(canonicalPath)) as SourceFileExistence;
  check.forReview = forReview;
  return check;
}

/** Read the auditor's size:mtimeNs identity only inside the configured read-only media root. */
export function createSourceFileFingerprintReader(root: string | null | undefined, canonicalPrefixes: readonly string[]) {
  return async (canonicalPath: string): Promise<string | null> => {
    if (!root || !canonicalPath.startsWith("/") || canonicalPath.includes("\\") || canonicalPath.includes("\0")) return null;
    if (canonicalPath.split("/").some(segment => segment === "." || segment === "..")) return null;
    const prefix = canonicalPrefixes.find(value => value.startsWith("/") && value !== "/" && canonicalPath.startsWith(`${value.replace(/\/+$/, "")}/`));
    if (!prefix) return null;
    try {
      const mediaRoot = await realpath(root);
      const candidate = resolve(mediaRoot, `.${canonicalPath}`);
      const within = (path: string, base = mediaRoot) => { const rel = relative(base, path); return rel !== "" && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`); };
      if (!within(candidate)) return null;
      const target = await realpath(candidate);
      const allowedRoot = await realpath(resolve(mediaRoot, `.${prefix}`));
      if (!within(allowedRoot) || !within(target, allowedRoot)) return null;
      const source = await stat(target, { bigint: true });
      return source.isFile() ? createHash("sha256").update(`${source.size}:${source.mtimeNs}`).digest("hex") : null;
    } catch { return null; }
  };
}
