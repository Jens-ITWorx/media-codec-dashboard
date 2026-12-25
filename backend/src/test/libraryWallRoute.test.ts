import request from "supertest";
import { describe, expect, it } from "vitest";

import { createApp } from "../app";
import type { LibraryWallPayload } from "../services/libraryWallService";

const accessToken = "library-wall-test-token";
const payload: LibraryWallPayload = {
  generatedAt: "2026-12-17T10:00:00.000Z",
  totals: {
    bytes: 3, av1Bytes: 1, hevcBytes: 1, h264Bytes: 1, otherBytes: 0, unknownBytes: 0,
    films: { count: 1, bytes: 1 }, series: { count: 1, bytes: 2 },
  },
  films: [{ id: 1, title: "Film", year: "2012", bytes: 1, status: "av1", codec: "av1", posterUrl: null, resolution: "2160p" }],
  series: [],
  unsized: { films: 0, episodes: 0 },
};

function fixture(withService: boolean) {
  return createApp({
    health: { status: "ready" },
    security: { appAccessToken: accessToken },
    ...(withService ? { libraryWallService: { get: () => payload } } : {}),
  });
}

describe("library wall route", () => {
  it("serves the wall with a Server-Timing header", async () => {
    const agent = request.agent(fixture(true));
    await agent.post("/api/auth/login").send({ token: accessToken }).expect(200);

    const response = await agent.get("/api/platform/library/wall").expect(200);

    expect(response.body).toEqual(payload);
    expect(response.headers["server-timing"]).toMatch(/^wall;dur=\d+(?:\.\d+)?$/);
  });

  it("requires a session like the statistics route", async () => {
    const app = fixture(true);
    const wall = await request(app).get("/api/platform/library/wall").expect(401);
    const statistics = await request(app).get("/api/platform/statistics").expect(401);

    expect(wall.body).toEqual(statistics.body);
  });

  it("is not mounted without the service", async () => {
    const agent = request.agent(fixture(false));
    await agent.post("/api/auth/login").send({ token: accessToken }).expect(200);

    await agent.get("/api/platform/library/wall").expect(404);
  });
});
