import request from "supertest";
import { describe, expect, it } from "vitest";

import { createApp } from "../app";

describe("GET /api/health", () => {
  it("returns the starting health state", async () => {
    const app = createApp({
      health: {
        status: "starting",
        checkedAt: "2026-07-09T00:00:00.000Z",
      },
    });

    const response = await request(app).get("/api/health");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: "starting",
    });
  });

  it("returns a failing probe when the runtime is in an error state", async () => {
    const app = createApp({ health: { status: "error", checkedAt: "2026-07-09T00:00:00.000Z" } });

    const response = await request(app).get("/api/health");

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ status: "error" });
  });
});
