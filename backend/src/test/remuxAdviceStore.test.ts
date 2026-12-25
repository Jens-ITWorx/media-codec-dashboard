import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createRemuxAdviceRouter, createRemuxAdviceStore } from "../services/remuxAdviceStore";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function tempFile() {
  const dir = mkdtempSync(join(tmpdir(), "remux-advice-"));
  dirs.push(dir);
  return join(dir, "remux-advice.json");
}
const snapshot = {
  schemaVersion: 2, label: "vergelijken", generatedAt: "2026-12-19T22:00:00Z", targetVmaf: 95,
  items: [
    { torrent: "aaa", release: "Dune.2021.REMUX", file: "Dune.mkv", status: "replace", mediaId: 1, title: "Dune", secondaryTitle: "2021",
      libraryBytes: 9e9, libraryVmaf: 91.2, av1Vmaf: 95.3, av1Crf: 30, av1PredictedBytes: 6e9, downloadBytes: 3e10, sourceKind: "remux" },
    { torrent: "ccc", release: "Dune.2021.2160p.WEB-DL", file: "Dune.web.mkv", status: "higher-resolution", sourceKind: "web", downloadHdr: "Dolby Vision",
      downloadResolution: "3840x2160", libraryResolution: "1920x1080", downloadVmaf: null, libraryVmaf: null, downloadBitrate: 2.4e7 },
    { torrent: "bbb", release: "Unknown.2019", file: "Unknown.mkv", status: "unmatched", detail: "Geen eenduidige titel" },
  ],
};

describe("remux advice store", () => {
  it("serves a valid snapshot and says when there is none", () => {
    const path = tempFile();
    const store = createRemuxAdviceStore(path);
    expect(store.read()).toEqual({ available: false, reason: "missing" });
    writeFileSync(path, JSON.stringify(snapshot));
    expect(store.read()).toMatchObject({ available: true, label: "vergelijken", items: [{ status: "replace", av1Vmaf: 95.3 }, { status: "higher-resolution", sourceKind: "web", downloadHdr: "Dolby Vision" }, { status: "unmatched" }] });
  });

  it("treats a malformed or unknown snapshot as not available", () => {
    const path = tempFile();
    writeFileSync(path, "{not json");
    expect(createRemuxAdviceStore(path).read()).toEqual({ available: false, reason: "invalid" });
    writeFileSync(path, JSON.stringify({ ...snapshot, items: [{ ...snapshot.items[0], status: "delete-it" }] }));
    expect(createRemuxAdviceStore(path).read()).toEqual({ available: false, reason: "invalid" });
    writeFileSync(path, JSON.stringify({ ...snapshot, schemaVersion: 1 }));
    expect(createRemuxAdviceStore(path).read()).toEqual({ available: false, reason: "invalid" });
  });

  it("rereads only when the file changed", () => {
    const path = tempFile();
    writeFileSync(path, JSON.stringify(snapshot));
    const store = createRemuxAdviceStore(path);
    const first = store.read();
    expect(store.read()).toBe(first);
    writeFileSync(path, JSON.stringify({ ...snapshot, items: [] }));
    utimesSync(path, new Date(), new Date(Date.now() + 5000));
    expect(store.read()).toMatchObject({ available: true, items: [] });
  });

  it("is served read-only without caching", async () => {
    const path = tempFile();
    writeFileSync(path, JSON.stringify(snapshot));
    const app = express().use("/api/platform/remux-advice", createRemuxAdviceRouter(createRemuxAdviceStore(path)));
    const response = await request(app).get("/api/platform/remux-advice");
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body.items).toHaveLength(3);
    expect((await request(app).post("/api/platform/remux-advice")).status).toBe(404);
  });
});
