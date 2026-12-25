import express from "express";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { get, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { createPrecompressedAssetsMiddleware } from "../precompressedAssets";

const dist = mkdtempSync(join(tmpdir(), "mcd-assets-"));
const css = `.a{color:red}\n${"x".repeat(4000)}`;
mkdirSync(join(dist, "assets"));
writeFileSync(join(dist, "assets", "index-abc.css"), css);
writeFileSync(join(dist, "assets", "index-abc.css.br"), brotliCompressSync(css));
writeFileSync(join(dist, "assets", "index-abc.css.gz"), gzipSync(css));
writeFileSync(join(dist, "assets", "only-plain.js"), "console.log(1)");
afterAll(() => rmSync(dist, { recursive: true, force: true }));

async function fetchRaw(path: string, encoding: string, root = dist): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> {
  const app = express();
  app.use(createPrecompressedAssetsMiddleware(root));
  app.use(express.static(root, { dotfiles: "allow" }));
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    return await new Promise((resolve, reject) => {
      get({ host: "127.0.0.1", port, path, headers: { "accept-encoding": encoding } }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      }).on("error", reject);
    });
  } finally {
    server.close();
  }
}

describe("precompressed assets", () => {
  it("sends the brotli copy first, with the stylesheet's own type and a year of caching", async () => {
    const response = await fetchRaw("/assets/index-abc.css", "gzip, deflate, br");
    expect(response.status).toBe(200);
    expect(response.headers["content-encoding"]).toBe("br");
    expect(response.headers["content-type"]).toMatch(/^text\/css/);
    expect(response.headers.vary).toMatch(/Accept-Encoding/i);
    expect(response.headers["cache-control"]).toContain("immutable");
    expect(brotliDecompressSync(response.body).toString()).toBe(css);
  });

  it("falls back to gzip, and to the plain file when nothing compressed fits", async () => {
    const gzip = await fetchRaw("/assets/index-abc.css", "gzip");
    expect(gzip.headers["content-encoding"]).toBe("gzip");
    expect(gunzipSync(gzip.body).toString()).toBe(css);
    const plain = await fetchRaw("/assets/index-abc.css", "identity");
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.body.toString()).toBe(css);
    const uncompressed = await fetchRaw("/assets/only-plain.js", "br, gzip");
    expect(uncompressed.headers["content-encoding"]).toBeUndefined();
    expect(uncompressed.body.toString()).toBe("console.log(1)");
  });

  it("never leaves the assets folder and leaves unknown files to the next handler", async () => {
    expect((await fetchRaw("/assets/..%2Findex-abc.css", "br")).headers["content-encoding"]).toBeUndefined();
    expect((await fetchRaw("/assets/missing.css", "br")).status).toBe(404);
  });

  it("serves the compressed copy from a build folder below a dot folder", async () => {
    const hidden = join(dist, ".worktree", "dist");
    mkdirSync(join(hidden, "assets"), { recursive: true });
    writeFileSync(join(hidden, "assets", "app-x.css"), css);
    writeFileSync(join(hidden, "assets", "app-x.css.br"), brotliCompressSync(css));
    const response = await fetchRaw("/assets/app-x.css", "br", hidden);
    expect(response.headers["content-encoding"]).toBe("br");
    expect(brotliDecompressSync(response.body).toString()).toBe(css);
  });

  it("falls back to the plain file without compressed headers when the copy went missing", async () => {
    const root = join(dist, "vanishing");
    mkdirSync(join(root, "assets"), { recursive: true });
    writeFileSync(join(root, "assets", "gone-x.css"), css);
    writeFileSync(join(root, "assets", "gone-x.css.br"), brotliCompressSync(css));
    const app = express();
    app.use(createPrecompressedAssetsMiddleware(root));
    rmSync(join(root, "assets", "gone-x.css.br"));
    app.use(express.static(root));
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const response = await new Promise<{ headers: IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
        get({ host: "127.0.0.1", port, path: "/assets/gone-x.css", headers: { "accept-encoding": "br" } }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }));
        }).on("error", reject);
      });
      expect(response.headers["content-encoding"]).toBeUndefined();
      expect(response.body.toString()).toBe(css);
    } finally {
      server.close();
    }
  });
});
