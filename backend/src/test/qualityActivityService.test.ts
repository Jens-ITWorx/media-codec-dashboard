import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createQualityActivityService } from "../services/qualityActivityService";

describe("quality activity service", () => {
  it("turns the active tracked deep-audit log into bounded live progress", () => {
    const directory = mkdtempSync(join(tmpdir(), "media-quality-activity-"));
    writeFileSync(join(directory, "tracked-audit.status"), "deep\n");
    writeFileSync(join(directory, "tracked-audit.started"), new Date(Date.now() - 60_000).toISOString());
    writeFileSync(join(directory, "tracked-deep-audit.log"), "Deep scan for 4034 candidate(s).\n  deep 671/4034: Example Movie.mkv\n  deep 672/4034: Current Episode.mkv\n");

    const result = createQualityActivityService(directory).read();

    expect(result).toMatchObject({
      available: true,
      status: "running",
      phase: "deep",
      completed: 672,
      total: 4034,
      currentFile: "Current Episode.mkv",
      percent: 16.7,
    });
    expect(result.throughputPerHour).toBeGreaterThan(0);
    expect(result.etaSeconds).toBeGreaterThan(0);
  });

  it("reports an intentional idle state when no runtime exists", () => {
    const directory = join(tmpdir(), `missing-quality-runtime-${Date.now()}`);
    expect(createQualityActivityService(directory).read()).toMatchObject({ available: false, status: "idle", phase: "idle", currentFile: null });
  });

  it("treats a fresh active run as running even when an old completion marker remains", () => {
    const directory = mkdtempSync(join(tmpdir(), "media-quality-active-marker-"));
    writeFileSync(join(directory, "tracked-quick-audit.status"), "quick\n");
    writeFileSync(join(directory, "tracked-quick-audit.started"), new Date(Date.now() - 10_000).toISOString());
    writeFileSync(join(directory, "tracked-quick-audit.completed"), new Date(Date.now() - 86_400_000).toISOString());
    writeFileSync(join(directory, "tracked-quick-audit.log"), "  metadata 25/100\n");

    expect(createQualityActivityService(directory).read()).toMatchObject({ status: "running", phase: "metadata", completed: 25, total: 100 });
  });
});
