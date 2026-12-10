import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Router } from "express";
import { z } from "zod";

const ALLOWED_HOSTS = new Set([
  "artworks.thetvdb.com",
  "image.tmdb.org",
]);
const CACHE_CONTROL = "public, max-age=86400, stale-while-revalidate=604800";
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_ARTWORK_BYTES = 10 * 1024 * 1024;
const MAX_ARTWORK_REDIRECTS = 3;

export type ArtworkFetch = typeof fetch;
export type ArtworkVariant = "card" | "detail" | "thumb";

export type ArtworkRouterDeps = {
  cacheDir: string;
  fetchImpl?: ArtworkFetch;
  timeoutMs?: number;
  maxCacheEntries?: number;
};

const artworkQuerySchema = z.object({
  url: z.string().url(),
  variant: z.enum(["card", "detail", "thumb"]).optional().default("thumb"),
});

function toCacheKey(url: string, variant: ArtworkVariant): string {
  return createHash("sha256").update(`${variant}:${url}`).digest("hex");
}

function toCachePaths(cacheDir: string, cacheKey: string) {
  return {
    bodyPath: join(cacheDir, `${cacheKey}.body`),
    metaPath: join(cacheDir, `${cacheKey}.json`),
  };
}

function isAllowedArtworkUrl(url: URL): boolean {
  return (url.protocol === "https:" || url.protocol === "http:") && ALLOWED_HOSTS.has(url.hostname.toLowerCase());
}

function toVariantSourceUrl(originalUrl: string, variant: ArtworkVariant): string {
  const url = new URL(originalUrl);

  if (!isAllowedArtworkUrl(url)) {
    throw new Error(`Artwork host is not allowed: ${url.hostname}`);
  }

  if (url.hostname.toLowerCase() === "image.tmdb.org") {
    // card: grid posters (~170px wide at 2x DPI); detail: heroes; thumb: list rows.
    const size = variant === "thumb" ? "w185" : variant === "card" ? "w342" : "w780";
    url.pathname = url.pathname.replace("/t/p/original/", `/t/p/${size}/`);
  }

  return url.toString();
}

async function readCachedArtwork(cacheDir: string, cacheKey: string): Promise<{
  body: Buffer;
  contentType: string;
} | null> {
  const paths = toCachePaths(cacheDir, cacheKey);

  if (!existsSync(paths.bodyPath) || !existsSync(paths.metaPath)) {
    return null;
  }

  try {
    const [body, metadataRaw] = await Promise.all([readFile(paths.bodyPath), readFile(paths.metaPath, "utf8")]);
    const metadata = JSON.parse(metadataRaw) as { contentType?: string };
    if (body.length > MAX_ARTWORK_BYTES || !metadata.contentType?.startsWith("image/")) throw new Error("Corrupt artwork cache entry");
    return { body, contentType: metadata.contentType };
  } catch {
    await Promise.all([rm(paths.bodyPath, { force: true }), rm(paths.metaPath, { force: true })]);
    return null;
  }
}

async function writeCachedArtwork(
  cacheDir: string,
  cacheKey: string,
  input: {
    body: Buffer;
    contentType: string;
  },
): Promise<void> {
  const paths = toCachePaths(cacheDir, cacheKey);

  await mkdir(cacheDir, { recursive: true });
  const suffix = `.tmp-${randomUUID()}`;
  const tempBody = `${paths.bodyPath}${suffix}`;
  const tempMeta = `${paths.metaPath}${suffix}`;
  await Promise.all([
    writeFile(tempBody, input.body),
    writeFile(
      tempMeta,
      JSON.stringify({
        contentType: input.contentType,
        cachedAt: new Date().toISOString(),
      }),
    ),
  ]);
  await Promise.all([rename(tempBody, paths.bodyPath), rename(tempMeta, paths.metaPath)]);
}

async function pruneArtworkCache(cacheDir: string, maxEntries: number): Promise<void> {
  const metadata = (await readdir(cacheDir)).filter((name) => name.endsWith(".json"));
  if (metadata.length <= maxEntries) return;
  const entries = await Promise.all(metadata.map(async (name) => ({ name, mtime: (await stat(join(cacheDir, name))).mtimeMs })));
  for (const expired of entries.sort((a, b) => a.mtime - b.mtime).slice(0, entries.length - maxEntries)) {
    const key = expired.name.slice(0, -".json".length);
    await Promise.all([rm(join(cacheDir, `${key}.json`), { force: true }), rm(join(cacheDir, `${key}.body`), { force: true })]);
  }
}

async function fetchArtwork(input: {
  fetchImpl: ArtworkFetch;
  sourceUrl: string;
  timeoutMs: number;
}): Promise<{
  body: Buffer;
  contentType: string;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs);

  try {
    let currentUrl = new URL(input.sourceUrl);
    let response: Response | null = null;
    for (let redirectCount = 0; redirectCount <= MAX_ARTWORK_REDIRECTS; redirectCount += 1) {
      if (!isAllowedArtworkUrl(currentUrl)) throw new Error(`Artwork redirect host is not allowed: ${currentUrl.hostname}`);
      response = await input.fetchImpl(currentUrl.toString(), {
        redirect: "manual",
        signal: controller.signal,
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      if (redirectCount === MAX_ARTWORK_REDIRECTS) throw new Error("Artwork response exceeded the redirect limit");
      const location = response.headers.get("location");
      if (!location) throw new Error("Artwork redirect did not include a destination");
      currentUrl = new URL(location, currentUrl);
      response = null;
    }
    if (!response) throw new Error("Artwork fetch did not return a response");
    if (response.url) {
      const finalUrl = new URL(response.url);
      if (!isAllowedArtworkUrl(finalUrl)) throw new Error(`Artwork final host is not allowed: ${finalUrl.hostname}`);
    }

    if (!response.ok) {
      throw new Error(`Artwork fetch failed with status ${response.status}`);
    }

    const contentType = response.headers.get("content-type") ?? "application/octet-stream";
    const declaredLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > MAX_ARTWORK_BYTES) throw new Error("Artwork response exceeds the size limit");

    if (!contentType.toLowerCase().startsWith("image/")) {
      throw new Error(`Artwork response was not an image: ${contentType}`);
    }

    const body = Buffer.from(await response.arrayBuffer());
    if (body.length > MAX_ARTWORK_BYTES) throw new Error("Artwork response exceeds the size limit");
    return {
      body,
      contentType,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function createArtworkRouter(deps: ArtworkRouterDeps): Router {
  const router = Router();
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const inFlight = new Map<string, Promise<{ body: Buffer; contentType: string }>>();

  router.get("/", async (req, res) => {
    const parsedQuery = artworkQuerySchema.safeParse(req.query);

    if (!parsedQuery.success) {
      res.status(400).json({
        error: "Invalid artwork request",
      });
      return;
    }

    let sourceUrl: string;

    try {
      sourceUrl = toVariantSourceUrl(parsedQuery.data.url, parsedQuery.data.variant);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Artwork URL is not allowed",
      });
      return;
    }

    const cacheKey = toCacheKey(sourceUrl, parsedQuery.data.variant);

    try {
      const cachedArtwork = await readCachedArtwork(deps.cacheDir, cacheKey);
      let artwork = cachedArtwork;
      if (!artwork) {
        let pending = inFlight.get(cacheKey);
        if (!pending) {
          pending = fetchArtwork({ fetchImpl, sourceUrl, timeoutMs }).then(async (fresh) => {
            await writeCachedArtwork(deps.cacheDir, cacheKey, fresh);
            await pruneArtworkCache(deps.cacheDir, deps.maxCacheEntries ?? 2_000);
            return fresh;
          }).finally(() => inFlight.delete(cacheKey));
          inFlight.set(cacheKey, pending);
        }
        artwork = await pending;
      }

      res.setHeader("Cache-Control", CACHE_CONTROL);
      res.setHeader("Content-Type", artwork.contentType);
      res.setHeader("X-Artwork-Cache", cachedArtwork ? "HIT" : "MISS");
      res.status(200).send(artwork.body);
    } catch (error) {
      res.status(502).json({
        error: error instanceof Error ? error.message : "Artwork fetch failed",
      });
    }
  });

  return router;
}
