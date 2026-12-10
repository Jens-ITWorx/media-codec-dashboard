import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const dockerfile = readFileSync(join(__dirname, "..", "..", "..", "Dockerfile"), "utf8");

function healthcheckOption(name: string): number {
  const match = new RegExp(String.raw`--${name}=(\d+)([sm])`).exec(dockerfile);
  if (!match) throw new Error(`Dockerfile has no --${name} on its HEALTHCHECK`);
  return Number(match[1]) * (match[2] === "m" ? 60 : 1);
}

describe("container healthcheck", () => {
  it("uses a bounded startup grace period after the server begins listening", () => {
    expect(healthcheckOption("start-period")).toBeGreaterThanOrEqual(120);
    expect(healthcheckOption("start-period")).toBeLessThanOrEqual(180);
  });

  it("probes readiness so a failed warm-up cannot be promoted", () => {
    expect(dockerfile).toContain("/api/health/ready");
  });
});
