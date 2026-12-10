import request from "supertest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../app";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { readLibraryIntegrity } from "../services/libraryIntegrityReader";
import { createLibraryIntegrityService } from "../services/libraryIntegrityService";

const route = "/api/library-integrity";
const token = "library-integrity-fixture";

function fixture(authenticated = true, startBlocker = () => null as string | null) {
  const snapshot = { scan: null, currentFile: null, items: [], offset: 0, limit: 25 };
  const service = {
    getStatus: vi.fn(() => snapshot),
    start: vi.fn(() => snapshot),
    pause: vi.fn(() => snapshot),
  };
  const app = createApp({
    health: { status: "ready" }, security: authenticated ? { appAccessToken: token } : undefined,
    libraryIntegrity: service, integrityStartBlocker: startBlocker,
  });
  return { app, service };
}

describe("library integrity HTTP control", () => {
  it("maps embedded null bytes in a real file through the authenticated scan API", async () => {
    const root = await mkdtemp(join(tmpdir(), "integrity-api-"));
    const db = createDatabaseConnection(":memory:");
    runMigrations(db);
    const service = createLibraryIntegrityService(db, (input, signal) =>
      readLibraryIntegrity(input, { root, canonicalPrefixes: ["/Films"], signal }));
    try {
      await mkdir(join(root, "Films"));
      const bytes = Buffer.concat([Buffer.from("video"), Buffer.alloc(1024 * 1024), Buffer.from("end")]);
      const path = join(root, "Films", "fixture.mkv");
      await writeFile(path, bytes);
      db.prepare(`INSERT INTO media_items (source, media_type, title, codec_normalized, status, path,
        size_bytes, external_media_id, updated_at) VALUES ('radarr','movie','Fixture','h264','non-av1',
        '/Films/fixture.mkv',?,'1','2026-11-26')`).run(bytes.length);
      const app = createApp({ health: { status: "ready" }, security: { appAccessToken: token }, libraryIntegrity: service });
      const agent = request.agent(app);
      const login = await agent.post("/api/auth/login").send({ token }).expect(200);
      await agent.post(route + "/start").set("X-CSRF-Token", login.body.csrfToken).expect(202);
      await vi.waitFor(async () => {
        const { body } = await agent.get(route).expect(200);
        expect(body.scan).toMatchObject({ status: "completed", total: 1, checked: 1, issues: 1 });
        expect(body.items).toMatchObject([{ title: "Fixture", reason: "zero-run", firstZeroOffset: 5, bytesRead: bytes.length }]);
      }, { timeout: 10000 });
      expect((await readFile(path)).equals(bytes)).toBe(true);
    } finally {
      await service.shutdown();
      db.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps library paths private and requires CSRF for every browser command", async () => {
    const { app, service } = fixture();
    await request(app).get(route).expect(401);
    await request(fixture(false).app).get(route).expect(403);
    const agent = request.agent(app);
    const login = await agent.post("/api/auth/login").send({ token }).expect(200);
    await agent.get(route + "?offset=25&limit=10").expect("Cache-Control", "no-store").expect(200);
    expect(service.getStatus).toHaveBeenCalledWith(10, 25);
    await agent.get(route + "?limit=101").expect(400);
    await agent.get(route + "?offset=-1").expect(400);
    for (const action of ["start", "pause", "resume"]) {
      await agent.post(route + "/" + action).expect(403);
    }
    expect(service.start).not.toHaveBeenCalled();
    expect(service.pause).not.toHaveBeenCalled();
    await agent.post(route + "/resume").set("X-CSRF-Token", login.body.csrfToken).expect(409);
    await agent.post(route + "/start").set("X-CSRF-Token", login.body.csrfToken).expect(202);
    await agent.post(route + "/pause").set("X-CSRF-Token", login.body.csrfToken).expect(200);
    expect(service.start).toHaveBeenCalledOnce();
    expect(service.pause).toHaveBeenCalledOnce();
  });

  it("explains an unavailable media root before starting any work", async () => {
    const { app, service } = fixture(true, () => "De mediamap is nog niet geconfigureerd.");
    const response = await request(app).post(route + "/start").set("Authorization", "Bearer " + token).expect(409);
    expect(response.body.error).toContain("mediamap");
    expect(service.start).not.toHaveBeenCalled();
  });

  it("only accepts scope on start and dispatches a recent import scan", async () => {
    const { app, service } = fixture();
    const client = request(app);
    for (const path of ["/start?scope=other", "/start?scope=recent&scope=all", "/resume?scope=recent"]) {
      await client.post(route + path).set("Authorization", "Bearer " + token).expect(400);
    }
    expect(service.start).not.toHaveBeenCalled();
    await client.post(route + "/start?scope=recent").set("Authorization", "Bearer " + token).expect(202);
    expect(service.start).toHaveBeenLastCalledWith("recent");
  });
});
