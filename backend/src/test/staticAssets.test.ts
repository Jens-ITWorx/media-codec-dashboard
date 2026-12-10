import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import request from "supertest";
import { describe, expect, it } from "vitest";

import { createApp } from "../app";
import { resolveFrontendDistPath } from "../frontendAssets";

describe("frontend asset serving", () => {
  it("serves the SPA index for non-API routes when a frontend dist directory exists", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "media-codec-dashboard-frontend-"));
    const frontendDistDirectory = join(tempRoot, "frontend", "dist");

    mkdirSync(frontendDistDirectory, { recursive: true });
    writeFileSync(join(frontendDistDirectory, "index.html"), "<!doctype html><html><body>Codec Dashboard</body></html>");
    writeFileSync(join(frontendDistDirectory, "asset.txt"), "asset-ok");

    const app = createApp({
      health: {
        status: "ready",
      },
      frontendDistPath: frontendDistDirectory,
    });

    const pageResponse = await request(app).get("/library/non-av1");
    const assetResponse = await request(app).get("/asset.txt");
    const apiResponse = await request(app).get("/api/health");

    expect(pageResponse.status).toBe(200);
    expect(pageResponse.text).toContain("Codec Dashboard");
    expect(pageResponse.headers["cache-control"]).toBe("no-store");
    expect(assetResponse.status).toBe(200);
    expect(assetResponse.text).toBe("asset-ok");
    expect(apiResponse.status).toBe(200);
    expect(apiResponse.body).toEqual({ status: "ready" });
  });

  it("keeps hashed frontend assets immutable while the SPA shell always refreshes", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "media-codec-dashboard-cache-"));
    const frontendDistDirectory = join(tempRoot, "frontend", "dist");
    mkdirSync(join(frontendDistDirectory, "assets"), { recursive: true });
    writeFileSync(join(frontendDistDirectory, "index.html"), "<!doctype html><html><body>Current shell</body></html>");
    writeFileSync(join(frontendDistDirectory, "assets", "index-contenthash.css"), "body{}");

    const app = createApp({ health: { status: "ready" }, frontendDistPath: frontendDistDirectory });
    const shellResponse = await request(app).get("/");
    const assetResponse = await request(app).get("/assets/index-contenthash.css");

    expect(shellResponse.headers["cache-control"]).toBe("no-store");
    expect(assetResponse.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
  });

  it("serves the login shell publicly while keeping APIs protected", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "media-codec-dashboard-auth-shell-"));
    const frontendDistDirectory = join(tempRoot, "frontend", "dist");
    mkdirSync(frontendDistDirectory, { recursive: true });
    writeFileSync(join(frontendDistDirectory, "index.html"), "<!doctype html><html><body>Secure login</body></html>");

    const app = createApp({
      health: { status: "ready" },
      frontendDistPath: frontendDistDirectory,
      security: { appAccessToken: "local-access-token" },
    });

    const shellResponse = await request(app).get("/");
    const apiResponse = await request(app).get("/api/platform/settings");

    expect(shellResponse.status).toBe(200);
    expect(shellResponse.text).toContain("Secure login");
    expect(apiResponse.status).toBe(401);
  });

  it("resolves the configured frontend dist path when it contains an index file", () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "media-codec-dashboard-static-resolver-"));
    const frontendDistDirectory = join(tempRoot, "custom-dist");

    mkdirSync(frontendDistDirectory, { recursive: true });
    writeFileSync(join(frontendDistDirectory, "index.html"), "<html></html>");

    expect(
      resolveFrontendDistPath({
        configuredPath: frontendDistDirectory,
      }),
    ).toBe(frontendDistDirectory);
  });

  it("falls back to the repository frontend/dist directory when no custom path is configured", () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "media-codec-dashboard-static-fallback-"));
    const frontendDistDirectory = join(tempRoot, "frontend", "dist");
    const simulatedModuleDirectory = join(tempRoot, "backend", "dist");

    mkdirSync(frontendDistDirectory, { recursive: true });
    mkdirSync(simulatedModuleDirectory, { recursive: true });
    writeFileSync(join(frontendDistDirectory, "index.html"), "<html></html>");

    expect(
      resolveFrontendDistPath({
        currentWorkingDirectory: tempRoot,
        moduleDirectory: simulatedModuleDirectory,
      }),
    ).toBe(frontendDistDirectory);
  });
});
