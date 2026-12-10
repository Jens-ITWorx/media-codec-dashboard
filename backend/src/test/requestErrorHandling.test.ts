import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { createApp } from "../app";

describe("request error handling", () => {
  it("maps Zod validation errors to a generic 400 response", async () => {
    const listDashboard = vi.fn();
    const sensitiveInput = "private-query-value";
    const app = createApp({ health: { status: "ready" }, listDashboard });

    const response = await request(app)
      .get("/api/platform/films")
      .query({ source: sensitiveInput });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "Invalid request" });
    expect(response.text).not.toContain(sensitiveInput);
    expect(listDashboard).not.toHaveBeenCalled();
  });

  it("maps malformed JSON to a generic 400 response without reflecting the body", async () => {
    const sensitiveInput = "private-body-value";
    const app = createApp({ health: { status: "ready" } });

    const response = await request(app)
      .post("/api/webhooks/radarr")
      .set("Content-Type", "application/json")
      .send(`{"eventType":"Download","value":"${sensitiveInput}"`);

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "Malformed JSON request body" });
    expect(response.text).not.toContain(sensitiveInput);
  });

  it("maps oversized JSON bodies to a generic 413 response without reflecting the body", async () => {
    const sensitiveInput = "private-large-body-value";
    const app = createApp({ health: { status: "ready" } });

    const response = await request(app)
      .post("/api/webhooks/radarr")
      .send({ value: sensitiveInput.repeat(10_000) });

    expect(response.status).toBe(413);
    expect(response.body).toEqual({ error: "Request body too large" });
    expect(response.text).not.toContain(sensitiveInput);
  });
});
