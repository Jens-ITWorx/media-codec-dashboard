import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createReleaseEstimateRouter } from "../routes/releaseEstimate";
import { createSessionSecurity } from "../security";
import type { ReleaseEstimateResult } from "../services/releaseEstimateService";

const result = { release: { name: "x" }, match: { status: "not-found", candidates: [], selected: null }, library: null, verdict: null } as unknown as ReleaseEstimateResult;

function app(estimate = vi.fn(() => result)) {
  const security = createSessionSecurity({ appAccessToken: "test-access-token" });
  const server = express();
  server.use(express.json({ limit: "100kb" }));
  server.use("/api/auth", security.authRouter);
  server.use(security.accessMiddleware, security.csrfMiddleware);
  server.use("/api/platform/release-estimate", createReleaseEstimateRouter({ estimate }));
  server.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status((error as { name?: string }).name === "ZodError" ? 400 : 500).json({ error: "Invalid request" });
  });
  return { server, estimate };
}

describe("release estimate route", () => {
  it("needs a session and a CSRF token, validates the body and returns the estimate", async () => {
    const { server, estimate } = app();
    const body = { releaseName: "Example.Movie.2019.1080p.BluRay.x264-GRP", nfo: "Size: 9 GB", sizeBytes: 9_000_000_000 };
    await request(server).post("/api/platform/release-estimate").send(body).expect(401);
    const agent = request.agent(server);
    const login = await agent.post("/api/auth/login").send({ token: "test-access-token" }).expect(200);
    await agent.post("/api/platform/release-estimate").send(body).expect(403);
    const csrf = login.body.csrfToken as string;
    await agent.post("/api/platform/release-estimate").set("x-csrf-token", csrf).send({ ...body, extra: 1 }).expect(400);
    await agent.post("/api/platform/release-estimate").set("x-csrf-token", csrf).send({ ...body, nfo: "x".repeat(30_001) }).expect(400);
    await agent.post("/api/platform/release-estimate").set("x-csrf-token", csrf).send({ ...body, releaseName: "  " }).expect(400);
    const response = await agent.post("/api/platform/release-estimate").set("x-csrf-token", csrf).send(body).expect(200);
    expect(response.body).toEqual(result);
    expect(estimate).toHaveBeenCalledExactlyOnceWith(body);
  });

  it("treats a missing NFO as empty", async () => {
    const { server, estimate } = app();
    const agent = request.agent(server);
    const login = await agent.post("/api/auth/login").send({ token: "test-access-token" }).expect(200);
    await agent.post("/api/platform/release-estimate").set("x-csrf-token", login.body.csrfToken).send({ releaseName: "Example.Movie.2019" }).expect(200);
    expect(estimate).toHaveBeenCalledExactlyOnceWith({ releaseName: "Example.Movie.2019", nfo: "" });
  });
});
