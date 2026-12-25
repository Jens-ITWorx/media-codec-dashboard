import express from "express";
import { get, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { acceptsGzip, createJsonCompressionMiddleware } from "../jsonCompression";

const big = { items: Array.from({ length: 200 }, (_, index) => ({ index, title: `Episode ${index}`, path: `/media/series/show/S01E${index}.mkv` })) };

function app() {
  const server = express();
  server.use("/api", createJsonCompressionMiddleware());
  server.get("/api/big", (_req, res) => { res.json(big); });
  server.get("/api/small", (_req, res) => { res.json({ ok: true }); });
  server.get("/api/auth/session", (_req, res) => { res.json(big); });
  server.get("/api/text", (_req, res) => { res.type("text/plain").send("x".repeat(5000)); });
  return server;
}

/** The raw bytes and headers over plain HTTP, without any client-side decompression. */
async function raw(path: string, encoding?: string): Promise<{ headers: IncomingHttpHeaders; body: Buffer }> {
  const server = app().listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    return await new Promise((resolve, reject) => {
      get({ host: "127.0.0.1", port, path, headers: { "accept-encoding": encoding ?? "identity" } }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }));
      }).on("error", reject);
    });
  } finally {
    server.close();
  }
}

describe("JSON compression", () => {
  it("gzips a large JSON response for a client that accepts gzip, with Vary", async () => {
    const response = await raw("/api/big", "gzip, deflate, br");
    expect(response.headers["content-encoding"]).toBe("gzip");
    expect(response.headers.vary).toMatch(/Accept-Encoding/i);
    const body = response.body;
    expect(JSON.parse(gunzipSync(body).toString("utf8"))).toEqual(big);
    expect(body.length).toBeLessThan(JSON.stringify(big).length / 4);
  });

  it("leaves small bodies, other types and clients without gzip alone", async () => {
    expect((await raw("/api/small", "gzip")).headers["content-encoding"]).toBeUndefined();
    expect((await raw("/api/text", "gzip")).headers["content-encoding"]).toBeUndefined();
    const plain = await raw("/api/big");
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(JSON.parse(plain.body.toString("utf8"))).toEqual(big);
    expect((await raw("/api/big", "gzip;q=0")).headers["content-encoding"]).toBeUndefined();
  });

  it("never compresses the auth routes, whose bodies can carry a session or CSRF secret", async () => {
    expect((await raw("/api/auth/session", "gzip")).headers["content-encoding"]).toBeUndefined();
  });

  it("reads Accept-Encoding with its quality values", () => {
    expect(acceptsGzip("gzip")).toBe(true);
    expect(acceptsGzip("br;q=1.0, gzip;q=0.8")).toBe(true);
    expect(acceptsGzip("*")).toBe(true);
    expect(acceptsGzip("gzip;q=0")).toBe(false);
    expect(acceptsGzip("br, deflate")).toBe(false);
    expect(acceptsGzip(undefined)).toBe(false);
  });
});
