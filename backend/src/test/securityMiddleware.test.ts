import { createHash } from "node:crypto";
import request from "supertest";
import express from "express";
import { describe, expect, it, vi } from "vitest";

import { createApp } from "../app";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createSqliteSessionStore } from "../repositories/sessionRepository";
import { createSessionSecurity, createWebhookSignature } from "../security";

describe("optional app access control", () => {
  it("exchanges the access token for an HttpOnly session and requires CSRF on mutations", async () => {
    const security = createSessionSecurity({ appAccessToken: "local-access-token" });
    const app = express();
    app.use(express.json());
    app.use("/api/auth", security.authRouter);
    app.use(security.accessMiddleware);
    app.post("/api/operations/change", security.csrfMiddleware, (_req, res) => res.status(204).send());

    const agent = request.agent(app);
    const login = await agent.post("/api/auth/login").send({ token: "local-access-token" });
    expect(login.status).toBe(200);
    expect(login.headers["set-cookie"]?.[0]).toContain("HttpOnly");
    expect(login.headers["set-cookie"]?.[0]).toContain("SameSite=Strict");

    const blocked = await agent.post("/api/operations/change");
    const allowed = await agent.post("/api/operations/change").set("X-CSRF-Token", login.body.csrfToken);
    expect(blocked.status).toBe(403);
    expect(allowed.status).toBe(204);
  });

  it("does not persist an invalid access token in a session", async () => {
    const app = createApp({ health: { status: "ready" }, security: { appAccessToken: "expected" } });
    const response = await request(app).post("/api/auth/login").send({ token: "wrong" });
    expect(response.status).toBe(401);
    expect(response.headers["set-cookie"]).toBeUndefined();
  });

  describe("after too many wrong tokens", () => {
    function guarded(limit = 2) {
      const security = createSessionSecurity({ appAccessToken: "expected", loginRateLimitPerMinute: limit });
      const app = express();
      app.set("trust proxy", 1);
      app.use(express.json());
      app.use("/api/auth", security.authRouter);
      app.use(security.accessMiddleware);
      app.get("/api/platform/overview", (_req, res) => { res.status(200).json({ ok: true }); });
      app.post("/api/operations/change", security.csrfMiddleware, (_req, res) => { res.status(204).send(); });
      app.post("/api/webhooks/sonarr", (_req, res) => { res.status(202).send(); });
      return app;
    }
    const login = (app: express.Express, token: string, address = "192.0.2.1") =>
      request(app).post("/api/auth/login").set("X-Forwarded-For", address).send({ token });
    const bearer = (app: express.Express, token: string, address = "192.0.2.1") =>
      request(app).get("/api/platform/overview").set("X-Forwarded-For", address).set("Authorization", `Bearer ${token}`);

    async function at(run: (advance: (ms: number) => void) => Promise<void>) {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T10:00:00Z") });
      try { await run((ms) => { vi.setSystemTime(Date.now() + ms); }); } finally { vi.useRealTimers(); }
    }

    it("refuses even the right token without comparing it, until the window is over", () => at(async (advance) => {
      const app = guarded();
      await login(app, "wrong").expect(401);
      advance(20_000);
      await login(app, "wrong again").expect(401);
      const wrong = await login(app, "still wrong").expect(429);
      const right = await login(app, "expected").expect(429);
      // The same answer either way: nothing tells a right guess from a wrong one.
      expect(right.body).toEqual(wrong.body);
      expect(right.body).toEqual({ error: "Too many login attempts" });
      expect(right.headers["set-cookie"]).toBeUndefined();
      expect(right.headers["retry-after"]).toBe("40");
      advance(39_000);
      await login(app, "expected").expect(429);
      advance(1_000);
      expect((await login(app, "expected").expect(200)).body.authenticated).toBe(true);
    }));

    it("counts bearer and header guesses with the sign-ins of the same address", () => at(async (advance) => {
      const app = guarded();
      await bearer(app, "wrong").expect(401);
      await request(app).get("/api/platform/overview").set("X-Forwarded-For", "192.0.2.1").set("X-Media-Codec-Access-Token", "wrong").expect(401);
      const blocked = await bearer(app, "expected").expect(429);
      expect(blocked.headers["retry-after"]).toBe("60");
      await request(app).get("/api/platform/overview").set("X-Forwarded-For", "192.0.2.1").set("X-Media-Codec-Access-Token", "expected").expect(429);
      await request(app).post("/api/operations/change").set("X-Forwarded-For", "192.0.2.1").set("Authorization", "Bearer expected").expect(429);
      await login(app, "expected").expect(429);
      advance(60_000);
      await bearer(app, "expected").expect(200);
    }));

    it("keeps a signed-in session, other addresses and webhooks working during the block", () => at(async () => {
      const app = guarded();
      const signedIn = await login(app, "expected").expect(200);
      const cookie = signedIn.headers["set-cookie"]![0]!.split(";", 1)[0]!;
      await login(app, "wrong").expect(401);
      await login(app, "wrong").expect(401);
      const own = (path: string) => request(app).get(path).set("X-Forwarded-For", "192.0.2.1").set("Cookie", cookie);
      await own("/api/platform/overview").expect(200);
      expect((await own("/api/auth/session").expect(200)).body.authenticated).toBe(true);
      await request(app).post("/api/operations/change").set("X-Forwarded-For", "192.0.2.1").set("Cookie", cookie).set("X-CSRF-Token", signedIn.body.csrfToken).expect(204);
      await request(app).post("/api/webhooks/sonarr").set("X-Forwarded-For", "192.0.2.1").expect(202);
      // The session's own requests do not give the guesser new attempts.
      await login(app, "expected").expect(429);
      await login(app, "expected", "192.0.2.2").expect(200);
      await bearer(app, "expected", "192.0.2.3").expect(200);
    }));

    it("does not let a right bearer token from the same address reset the count", () => at(async () => {
      const app = guarded();
      await bearer(app, "wrong").expect(401);
      await bearer(app, "expected").expect(200);
      await bearer(app, "wrong").expect(401);
      await bearer(app, "expected").expect(429);
    }));

    it("does not count requests without a token: an expired session must not lock its owner out", () => at(async () => {
      const app = guarded();
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await request(app).get("/api/platform/overview").set("X-Forwarded-For", "192.0.2.1").set("Cookie", "media_codec_session=expired").expect(401);
      }
      await login(app, "expected").expect(200);
    }));
  });

  it("treats a cookie it cannot decode as absent instead of failing the request", async () => {
    const app = createApp({ health: { status: "ready" }, security: { appAccessToken: "expected" } });
    const broken = "media_codec_session=%E0%A4%A; other=1";
    expect((await request(app).get("/api/auth/session").set("Cookie", broken).expect(200)).body).toMatchObject({ authenticated: false });
    await request(app).get("/api/runtime").set("Cookie", broken).expect(401);
    await request(app).get("/api/runtime").set("Cookie", broken).set("Authorization", "Bearer expected").expect(200);
    await request(app).post("/api/auth/logout").set("Cookie", broken).expect(204);
  });

  it("does not say which framework answers", async () => {
    const response = await request(createApp({ health: { status: "ready" } })).get("/api/health/live");
    expect(response.headers["x-powered-by"]).toBeUndefined();
  });

  it("invalidates in-memory sessions across an application restart", async () => {
    const firstApp = createApp({ health: { status: "ready" }, security: { appAccessToken: "stable-access-token" } });
    const login = await request(firstApp).post("/api/auth/login").send({ token: "stable-access-token" });
    const cookie = login.headers["set-cookie"]?.[0]?.split(";", 1)[0];
    expect(cookie).toBeTruthy();

    const restartedApp = createApp({ health: { status: "ready" }, security: { appAccessToken: "stable-access-token" } });
    const session = await request(restartedApp).get("/api/auth/session").set("Cookie", cookie!);
    expect(session.body).toMatchObject({ authenticated: false, csrfToken: null });
  });

  describe("durable session store", () => {
    function durableApp(store: ReturnType<typeof createSqliteSessionStore>, appAccessToken = "stable-access-token", sessionTtlMs?: number) {
      const security = createSessionSecurity({ appAccessToken, sessionStore: store, sessionTtlMs });
      const app = express();
      app.use(express.json());
      app.use("/api/auth", security.authRouter);
      app.use(security.accessMiddleware);
      app.get("/api/private", (_req, res) => res.status(204).send());
      app.post("/api/operations/change", security.csrfMiddleware, (_req, res) => res.status(204).send());
      return app;
    }
    function database() {
      const db = createDatabaseConnection(":memory:");
      runMigrations(db);
      return db;
    }

    it("keeps a session and its CSRF binding across an application restart", async () => {
      const db = database();
      const login = await request(durableApp(createSqliteSessionStore(db))).post("/api/auth/login").send({ token: "stable-access-token" }).expect(200);
      const cookie = login.headers["set-cookie"]?.[0]?.split(";", 1)[0];
      expect(login.headers["set-cookie"]?.[0]).toContain("HttpOnly");

      const restarted = durableApp(createSqliteSessionStore(db));
      const session = await request(restarted).get("/api/auth/session").set("Cookie", cookie!);
      expect(session.body).toMatchObject({ authenticated: true, csrfToken: login.body.csrfToken });
      await request(restarted).get("/api/private").set("Cookie", cookie!).expect(204);
      await request(restarted).post("/api/operations/change").set("Cookie", cookie!).expect(403);
      await request(restarted).post("/api/operations/change").set("Cookie", cookie!).set("X-CSRF-Token", "forged").expect(403);
      await request(restarted).post("/api/operations/change").set("Cookie", cookie!).set("X-CSRF-Token", login.body.csrfToken).expect(204);
      db.close();
    });

    it("stores neither the cookie value nor the CSRF token", async () => {
      const db = database();
      const login = await request(durableApp(createSqliteSessionStore(db))).post("/api/auth/login").send({ token: "stable-access-token" });
      const id = decodeURIComponent(login.headers["set-cookie"]![0]!.split(";", 1)[0]!.split("=")[1]!);
      const rows = db.prepare("SELECT * FROM auth_sessions").all() as Array<Record<string, unknown>>;
      expect(rows).toHaveLength(1);
      const stored = JSON.stringify(rows);
      expect(stored).not.toContain(id);
      expect(stored).not.toContain(login.body.csrfToken);
      expect(stored).not.toContain("stable-access-token");
      expect(Object.keys(rows[0]!).sort()).toEqual(["absolute_expires_at", "expires_at", "id_hash", "idle_ttl_ms", "token_fingerprint"]);
      db.close();
    });

    it("invalidates durable sessions when the access token changes, on logout and on expiry", async () => {
      const db = database();
      const store = createSqliteSessionStore(db);
      const loginCookie = async (app: express.Express, token = "stable-access-token") =>
        (await request(app).post("/api/auth/login").send({ token })).headers["set-cookie"]![0]!.split(";", 1)[0]!;

      const rotatedCookie = await loginCookie(durableApp(store));
      const rotated = await request(durableApp(store, "new-access-token")).get("/api/auth/session").set("Cookie", rotatedCookie);
      expect(rotated.body).toMatchObject({ authenticated: false, csrfToken: null });

      const app = durableApp(store);
      const logoutCookie = await loginCookie(app);
      await request(app).post("/api/auth/logout").set("Cookie", logoutCookie).expect(204);
      expect((await request(durableApp(store)).get("/api/auth/session").set("Cookie", logoutCookie)).body.authenticated).toBe(false);

      const shortLived = durableApp(store, "stable-access-token", 1);
      const expiredCookie = await loginCookie(shortLived);
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect((await request(durableApp(store)).get("/api/auth/session").set("Cookie", expiredCookie)).body.authenticated).toBe(false);
      expect(store.count()).toBe(0);
      db.close();
    });

    it("slides the idle expiry on activity but never past the absolute lifetime", async () => {
      const db = database();
      const store = createSqliteSessionStore(db);
      const minute = 60_000;
      let now = Date.parse("2026-10-22T08:00:00Z");
      const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
      try {
        const security = createSessionSecurity({ appAccessToken: "stable-access-token", sessionStore: store, sessionTtlMs: 10 * minute, sessionMaxLifetimeMs: 25 * minute });
        const app = express();
        app.use(express.json());
        app.use("/api/auth", security.authRouter);
        app.use(security.accessMiddleware);
        app.get("/api/private", (_req, res) => res.status(204).send());
        app.post("/api/operations/change", security.csrfMiddleware, (_req, res) => res.status(204).send());
        const login = await request(app).post("/api/auth/login").send({ token: "stable-access-token" }).expect(200);
        const cookie = login.headers["set-cookie"]![0]!.split(";", 1)[0]!;
        expect(login.headers["set-cookie"]![0]).toContain("Max-Age=600");

        // Within the first minute nothing is rewritten.
        now += 30_000;
        expect((await request(app).get("/api/private").set("Cookie", cookie).expect(204)).headers["set-cookie"]).toBeUndefined();

        // Activity after 9 minutes renews the same cookie for a full idle TTL.
        now += 8.5 * minute;
        const renewed = await request(app).get("/api/private").set("Cookie", cookie).expect(204);
        expect(renewed.headers["set-cookie"]![0]).toBe(`${cookie}; HttpOnly; Path=/; SameSite=Strict; Max-Age=600`);
        now += 9 * minute;
        // At minute 18 the renewal is capped by the absolute lifetime (minute 25).
        const session = await request(app).get("/api/auth/session").set("Cookie", cookie).expect(200);
        expect(session.body).toMatchObject({ authenticated: true, csrfToken: login.body.csrfToken });
        expect(session.headers["set-cookie"]![0]).toContain("Max-Age=420");
        await request(app).post("/api/operations/change").set("Cookie", cookie).set("X-CSRF-Token", login.body.csrfToken).expect(204);

        // Further activity cannot extend past the cap.
        now += 6 * minute;
        expect((await request(app).get("/api/private").set("Cookie", cookie).expect(204)).headers["set-cookie"]).toBeUndefined();
        now += minute;
        await request(app).get("/api/private").set("Cookie", cookie).expect(401);
        expect(store.count()).toBe(0);

        // Without activity the idle TTL still ends the session.
        const idle = (await request(app).post("/api/auth/login").send({ token: "stable-access-token" })).headers["set-cookie"]![0]!.split(";", 1)[0]!;
        now += 11 * minute;
        expect((await request(app).get("/api/auth/session").set("Cookie", idle)).body.authenticated).toBe(false);
      } finally {
        clock.mockRestore();
        db.close();
      }
    });

    it("keeps a remembered device signed in for 30 idle days, capped at 90 days, and an unremembered one for the short TTL", async () => {
      const db = database();
      const store = createSqliteSessionStore(db);
      const day = 24 * 60 * 60 * 1000;
      let now = Date.parse("2026-12-23T08:00:00Z");
      const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
      try {
        const app = durableApp(store);
        const remembered = await request(app).post("/api/auth/login").send({ token: "stable-access-token", remember: true }).expect(200);
        expect(remembered.headers["set-cookie"]![0]).toContain(`Max-Age=${30 * 24 * 60 * 60}`);
        const cookie = remembered.headers["set-cookie"]![0]!.split(";", 1)[0]!;
        const short = (await request(app).post("/api/auth/login").send({ token: "stable-access-token" }).expect(200)).headers["set-cookie"]![0]!;
        expect(short).toContain(`Max-Age=${8 * 60 * 60}`);

        // Use every 20 days keeps the remembered device signed in, also past the 7-day cap of a short session...
        for (let visit = 0; visit < 4; visit += 1) {
          now += 20 * day;
          await request(app).get("/api/private").set("Cookie", cookie).expect(204);
        }
        // ...until its own 90-day cap.
        now += 11 * day;
        await request(app).get("/api/private").set("Cookie", cookie).expect(401);

        // Without use, a remembered device ends after 30 idle days.
        const idle = (await request(app).post("/api/auth/login").send({ token: "stable-access-token", remember: true })).headers["set-cookie"]![0]!.split(";", 1)[0]!;
        now += 31 * day;
        await request(app).get("/api/private").set("Cookie", idle).expect(401);
      } finally {
        clock.mockRestore();
        db.close();
      }
    });

    it("tells the sign-in screen how long sessions last, also before sign-in", async () => {
      const db = database();
      try {
        const security = createSessionSecurity({ appAccessToken: "stable-access-token", sessionStore: createSqliteSessionStore(db), sessionTtlMs: 4 * 60 * 60 * 1000, rememberedSessionTtlMs: 0 });
        const app = express();
        app.use("/api/auth", security.authRouter);
        const session = await request(app).get("/api/auth/session").expect(200);
        expect(session.body.sessionPolicy).toEqual({ idleMs: 4 * 60 * 60 * 1000, rememberedIdleMs: 0, rememberedMaxMs: 0 });
      } finally {
        db.close();
      }
    });

    it("lets the operator shorten or turn off remembered sessions", async () => {
      const db = database();
      try {
        const make = (rememberedSessionTtlMs: number) => {
          const security = createSessionSecurity({ appAccessToken: "stable-access-token", sessionStore: createSqliteSessionStore(db), rememberedSessionTtlMs });
          const app = express();
          app.use(express.json());
          app.use("/api/auth", security.authRouter);
          return app;
        };
        const short = await request(make(2 * 24 * 60 * 60 * 1000)).post("/api/auth/login").send({ token: "stable-access-token", remember: true }).expect(200);
        expect(short.headers["set-cookie"]![0]).toContain(`Max-Age=${2 * 24 * 60 * 60}`);
        const off = await request(make(0)).post("/api/auth/login").send({ token: "stable-access-token", remember: true }).expect(200);
        expect(off.headers["set-cookie"]![0]).toContain(`Max-Age=${8 * 60 * 60}`);
      } finally {
        db.close();
      }
    });

    it("signs out every device with a CSRF-checked request from a signed-in one", async () => {
      const db = database();
      const store = createSqliteSessionStore(db);
      try {
        const app = durableApp(store);
        const first = await request(app).post("/api/auth/login").send({ token: "stable-access-token", remember: true }).expect(200);
        const second = (await request(app).post("/api/auth/login").send({ token: "stable-access-token" })).headers["set-cookie"]![0]!.split(";", 1)[0]!;
        const cookie = first.headers["set-cookie"]![0]!.split(";", 1)[0]!;
        await request(app).post("/api/auth/logout-all").set("Cookie", cookie).expect(403);
        await request(app).post("/api/auth/logout-all").expect(401);
        expect(store.count()).toBe(2);
        const done = await request(app).post("/api/auth/logout-all").set("Cookie", cookie).set("X-CSRF-Token", first.body.csrfToken).expect(204);
        expect(done.headers["set-cookie"]![0]).toContain("Max-Age=0");
        expect(store.count()).toBe(0);
        await request(app).get("/api/private").set("Cookie", second).expect(401);
      } finally {
        db.close();
      }
    });

    it("caps sessions from before this release at their original expiry", async () => {
      const db = database();
      let now = Date.parse("2026-10-22T08:00:00Z");
      const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
      try {
        const app = durableApp(createSqliteSessionStore(db));
        const id = "legacy-session-cookie";
        const fingerprintRow = await request(app).post("/api/auth/login").send({ token: "stable-access-token" });
        const fingerprint = (db.prepare("SELECT token_fingerprint AS f FROM auth_sessions").get() as { f: string }).f;
        expect(fingerprintRow.status).toBe(200);
        db.prepare("INSERT INTO auth_sessions (id_hash, token_fingerprint, expires_at, absolute_expires_at) VALUES (?, ?, ?, NULL)")
          .run(createHash("sha256").update(id).digest("hex"), fingerprint, now + 5 * 60_000);
        now += 60_000;
        const active = await request(app).get("/api/private").set("Cookie", `media_codec_session=${id}`).expect(204);
        expect(active.headers["set-cookie"]).toBeUndefined();
        now += 5 * 60_000;
        await request(app).get("/api/private").set("Cookie", `media_codec_session=${id}`).expect(401);
      } finally {
        clock.mockRestore();
        db.close();
      }
    });
  });

  it("revokes a copied session cookie on logout", async () => {
    const app = createApp({ health: { status: "ready" }, security: { appAccessToken: "stable-access-token" } });
    const login = await request(app).post("/api/auth/login").send({ token: "stable-access-token" });
    const cookie = login.headers["set-cookie"]?.[0]?.split(";", 1)[0];
    expect(cookie).toBeTruthy();

    await request(app).post("/api/auth/logout").set("Cookie", cookie!).expect(204);
    const session = await request(app).get("/api/auth/session").set("Cookie", cookie!);
    expect(session.body).toMatchObject({ authenticated: false, csrfToken: null });
  });

  it("keeps liveness public but protects platform APIs when an app token is configured", async () => {
    const app = createApp({
      frontendDistPath: null,
      health: {
        status: "ready",
      },
      security: {
        appAccessToken: "local-access-token",
      },
    });

    const healthResponse = await request(app).get("/api/health");
    const livenessResponse = await request(app).get("/api/health/live");
    const readinessResponse = await request(app).get("/api/health/ready");
    const blockedResponse = await request(app).get("/api/platform/settings");
    const allowedResponse = await request(app)
      .get("/api/platform/settings")
      .set("Authorization", "Bearer local-access-token");

    expect(healthResponse.status).toBe(200);
    expect(livenessResponse.status).toBe(200);
    expect(readinessResponse.status).toBe(200);
    expect(readinessResponse.body).toMatchObject({ ready: true, status: "ready" });
    expect(blockedResponse.status).toBe(401);
    expect(blockedResponse.body).toEqual({
      error: "Unauthorized",
    });
    expect(allowedResponse.status).toBe(200);
  });

  it("accepts the access token from a dedicated header for simple reverse-proxy setups", async () => {
    const app = createApp({
      health: {
        status: "ready",
      },
      security: {
        appAccessToken: "local-access-token",
      },
    });

    const response = await request(app)
      .get("/api/platform/settings")
      .set("X-Media-Codec-Access-Token", "local-access-token");

    expect(response.status).toBe(200);
  });
});

describe("optional webhook hardening", () => {
  it("requires the shared webhook secret when configured", async () => {
    const handleRadarrWebhook = vi.fn();
    const app = createApp({
      health: {
        status: "ready",
      },
      handleRadarrWebhook,
      security: {
        webhookSharedSecret: "webhook-secret",
      },
    });

    const blockedResponse = await request(app).post("/api/webhooks/radarr").send({
      eventType: "Test",
    });
    const allowedResponse = await request(app)
      .post("/api/webhooks/radarr")
      .set("X-Media-Codec-Webhook-Secret", "webhook-secret")
      .send({
        eventType: "Test",
      });

    expect(blockedResponse.status).toBe(401);
    expect(allowedResponse.status).toBe(202);
    expect(handleRadarrWebhook).toHaveBeenCalledTimes(1);
  });

  it("rate limits webhook bursts before they can queue unlimited work", async () => {
    const handleRadarrWebhook = vi.fn();
    const app = createApp({
      health: {
        status: "ready",
      },
      handleRadarrWebhook,
      security: {
        webhookRateLimitPerMinute: 1,
      },
    });

    const firstResponse = await request(app).post("/api/webhooks/radarr").send({
      eventType: "Test",
    });
    const secondResponse = await request(app).post("/api/webhooks/radarr").send({
      eventType: "Test",
    });

    expect(firstResponse.status).toBe(202);
    expect(secondResponse.status).toBe(429);
    expect(secondResponse.body).toEqual({
      error: "Too many webhook requests",
    });
    expect(handleRadarrWebhook).toHaveBeenCalledTimes(1);
  });

  it("accepts a fresh HMAC signature and rejects tampering, staleness and replay", async () => {
    const secret = "webhook-secret";
    const path = "/api/webhooks/radarr";
    const body = JSON.stringify({ eventType: "Test" });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = "0123456789abcdef0123456789abcdef";
    const signature = createWebhookSignature({ secret, timestamp, nonce, method: "POST", path, body });
    const handleRadarrWebhook = vi.fn();
    const app = createApp({ health: { status: "ready" }, handleRadarrWebhook, security: { webhookSharedSecret: secret } });
    const signed = () => request(app)
      .post(path)
      .set("Content-Type", "application/json")
      .set("X-Media-Codec-Webhook-Timestamp", timestamp)
      .set("X-Media-Codec-Webhook-Nonce", nonce)
      .set("X-Media-Codec-Webhook-Signature", signature);

    await signed().send(body).expect(202);
    await signed().send(body).expect(409);

    const tamperedNonce = "abcdef0123456789abcdef0123456789";
    await request(app)
      .post(path)
      .set("Content-Type", "application/json")
      .set("X-Media-Codec-Webhook-Timestamp", timestamp)
      .set("X-Media-Codec-Webhook-Nonce", tamperedNonce)
      .set("X-Media-Codec-Webhook-Signature", signature)
      .send(JSON.stringify({ eventType: "Test", changed: true }))
      .expect(401);

    const staleTimestamp = String(Math.floor(Date.now() / 1000) - 301);
    const staleNonce = "fedcba9876543210fedcba9876543210";
    const staleSignature = createWebhookSignature({ secret, timestamp: staleTimestamp, nonce: staleNonce, method: "POST", path, body });
    await request(app)
      .post(path)
      .set("Content-Type", "application/json")
      .set("X-Media-Codec-Webhook-Timestamp", staleTimestamp)
      .set("X-Media-Codec-Webhook-Nonce", staleNonce)
      .set("X-Media-Codec-Webhook-Signature", staleSignature)
      .send(body)
      .expect(401);

    expect(handleRadarrWebhook).toHaveBeenCalledTimes(1);
  });

  it("does not downgrade an incomplete signed request to the legacy shared secret", async () => {
    const handleRadarrWebhook = vi.fn();
    const app = createApp({
      health: { status: "ready" },
      handleRadarrWebhook,
      security: { webhookSharedSecret: "webhook-secret" },
    });

    await request(app)
      .post("/api/webhooks/radarr")
      .set("X-Media-Codec-Webhook-Secret", "webhook-secret")
      .set("X-Media-Codec-Webhook-Timestamp", String(Math.floor(Date.now() / 1000)))
      .send({ eventType: "Test" })
      .expect(401);

    expect(handleRadarrWebhook).not.toHaveBeenCalled();
  });
});
