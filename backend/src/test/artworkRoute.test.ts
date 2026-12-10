import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../app";

const tempDirectories: string[] = [];

function createTempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "media-codec-dashboard-artwork-"));
  tempDirectories.push(directory);
  return directory;
}

afterEach(() => {
  while (tempDirectories.length > 0) {
    rmSync(tempDirectories.pop()!, {
      force: true,
      recursive: true,
    });
  }

  vi.restoreAllMocks();
});

describe("GET /api/artwork", () => {
  it("caches allowlisted artwork and serves repeated requests without refetching", async () => {
    const artworkCacheDir = createTempDirectory();
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(Buffer.from("image-bytes"), {
        headers: {
          "content-type": "image/jpeg",
        },
        status: 200,
      }),
    );
    const app = createApp({
      artworkCacheDir,
      fetchImpl,
      health: {
        status: "ready",
      },
    });

    const firstResponse = await request(app)
      .get("/api/artwork")
      .query({
        url: "https://image.tmdb.org/t/p/original/poster.jpg",
        variant: "thumb",
      });
    const secondResponse = await request(app)
      .get("/api/artwork")
      .query({
        url: "https://image.tmdb.org/t/p/original/poster.jpg",
        variant: "thumb",
      });

    expect(firstResponse.status).toBe(200);
    expect(firstResponse.headers["content-type"]).toContain("image/jpeg");
    expect(firstResponse.headers["cache-control"]).toContain("max-age");
    expect(firstResponse.body.toString()).toBe("image-bytes");
    expect(secondResponse.status).toBe(200);
    expect(secondResponse.body.toString()).toBe("image-bytes");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://image.tmdb.org/t/p/w185/poster.jpg",
      expect.objectContaining({
        redirect: "manual",
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("serves grid cards at a dedicated mid-size TMDB variant with its own cache entry", async () => {
    const artworkCacheDir = createTempDirectory();
    const fetchImpl = vi.fn(async () => new Response("card-bytes", { status: 200, headers: { "content-type": "image/jpeg" } }));
    const app = createApp({ artworkCacheDir, fetchImpl, health: { status: "ready" } });

    const card = await request(app).get("/api/artwork").query({ url: "https://image.tmdb.org/t/p/original/poster.jpg", variant: "card" });
    await request(app).get("/api/artwork").query({ url: "https://image.tmdb.org/t/p/original/poster.jpg", variant: "thumb" });

    expect(card.status).toBe(200);
    expect(fetchImpl).toHaveBeenNthCalledWith(1, "https://image.tmdb.org/t/p/w342/poster.jpg", expect.objectContaining({ redirect: "manual" }));
    expect(fetchImpl).toHaveBeenNthCalledWith(2, "https://image.tmdb.org/t/p/w185/poster.jpg", expect.objectContaining({ redirect: "manual" }));
    expect((await request(app).get("/api/artwork").query({ url: "https://image.tmdb.org/t/p/original/poster.jpg", variant: "huge" })).status).toBe(400);
  });

  it("rejects artwork URLs outside the allowed image hosts", async () => {
    const artworkCacheDir = createTempDirectory();
    const fetchImpl = vi.fn();
    const app = createApp({
      artworkCacheDir,
      fetchImpl,
      health: {
        status: "ready",
      },
    });

    const response = await request(app)
      .get("/api/artwork")
      .query({
        url: "http://192.0.2.10/private-cover.jpg",
        variant: "detail",
      });

    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/not allowed/i);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("does not follow an allowlisted redirect to a private host", async () => {
    const artworkCacheDir = createTempDirectory();
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(null, {
        headers: { location: "http://127.0.0.1/private-cover.jpg" },
        status: 302,
      }),
    );
    const app = createApp({ artworkCacheDir, fetchImpl, health: { status: "ready" } });

    const response = await request(app)
      .get("/api/artwork")
      .query({ url: "https://image.tmdb.org/t/p/original/poster.jpg", variant: "detail" });

    expect(response.status).toBe(502);
    expect(response.body.error).toMatch(/redirect host is not allowed/i);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("continues to follow redirects when every destination remains allowlisted", async () => {
    const artworkCacheDir = createTempDirectory();
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(null, {
        headers: { location: "https://artworks.thetvdb.com/banners/poster.jpg" },
        status: 302,
      }))
      .mockResolvedValueOnce(new Response(Buffer.from("redirected-image"), {
        headers: { "content-type": "image/jpeg" },
        status: 200,
      }));
    const app = createApp({ artworkCacheDir, fetchImpl, health: { status: "ready" } });

    const response = await request(app)
      .get("/api/artwork")
      .query({ url: "https://image.tmdb.org/t/p/original/poster.jpg", variant: "detail" });

    expect(response.status).toBe(200);
    expect(response.body.toString()).toBe("redirected-image");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "https://artworks.thetvdb.com/banners/poster.jpg",
      expect.objectContaining({ redirect: "manual" }),
    );
  });
});
