import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../app";

const previousRevision = process.env.APP_REVISION;
afterEach(() => {
  if (previousRevision === undefined) delete process.env.APP_REVISION;
  else process.env.APP_REVISION = previousRevision;
});

describe("runtime revision evidence", () => {
  it("keeps public health/readiness minimal and exposes revision only through authenticated runtime", async () => {
    process.env.APP_REVISION = "971df2cc305c1b447b4feb255d4e9fda871315c3";
    const app = createApp({
      health: { status: "ready" },
      security: { appAccessToken: "release-acceptance-token" },
    });

    const publicHealth = await request(app).get("/api/health");
    const publicLiveness = await request(app).get("/api/health/live");
    const publicReadiness = await request(app).get("/api/health/ready");
    const blockedRuntime = await request(app).get("/api/runtime");
    const runtime = await request(app)
      .get("/api/runtime")
      .set("Authorization", "Bearer release-acceptance-token");

    expect(publicHealth.body).toEqual({ status: "ready" });
    expect(publicLiveness.body).toEqual({ status: "live" });
    expect(publicReadiness.body).toEqual({ status: "ready", ready: true });
    expect(publicReadiness.body).not.toHaveProperty("revision");
    expect(blockedRuntime.status).toBe(401);
    expect(runtime.status).toBe(200);
    expect(runtime.body).toEqual({
      revision: "971df2cc305c1b447b4feb255d4e9fda871315c3",
    });
  });
});
