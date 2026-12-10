import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { createRequestLoggingMiddleware, createStructuredLogger } from "../logger";

describe("structured request logging", () => {
  it("writes bounded JSON metadata without query strings or request bodies", async () => {
    const lines: string[] = [];
    const logger = createStructuredLogger({
      enabled: true,
      now: () => new Date("2026-08-30T10:00:00.000Z"),
      sink: (_level, line) => lines.push(line),
    });
    let clock = 100;
    const app = express();
    app.use((req, res, next) => { res.setHeader("X-Request-Id", "request-1"); next(); });
    app.use(createRequestLoggingMiddleware({ logger, nowMs: () => { clock += 5; return clock; } }));
    app.get("/resource", (_req, res) => res.status(200).json({ secret: "not-logged" }));

    await request(app).get("/resource?token=not-logged").expect(200);

    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toEqual({
      timestamp: "2026-08-30T10:00:00.000Z",
      level: "info",
      event: "http.request.completed",
      requestId: "request-1",
      method: "GET",
      path: "/resource",
      statusCode: 200,
      durationMs: 5,
    });
    expect(lines[0]).not.toContain("token");
    expect(lines[0]).not.toContain("not-logged");
  });

  it("logs a not-ready readiness probe as a warning while other 5xx stay errors", async () => {
    const levels: Array<{ level: string; path: string }> = [];
    const logger = createStructuredLogger({
      enabled: true,
      sink: (level, line) => levels.push({ level, path: (JSON.parse(line) as { path: string }).path }),
    });
    const app = express();
    app.use(createRequestLoggingMiddleware({ logger }));
    app.get("/api/health/ready", (_req, res) => res.status(503).json({ ready: false }));
    app.get("/api/broken", (_req, res) => res.status(500).json({}));

    await request(app).get("/api/health/ready").expect(503);
    await request(app).get("/api/broken").expect(500);

    expect(levels).toEqual([
      { level: "warn", path: "/api/health/ready" },
      { level: "error", path: "/api/broken" },
    ]);
  });
});
