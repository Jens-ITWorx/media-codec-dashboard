// @ts-expect-error Vitest executes this source-contract test in Node.
import { readFileSync } from "node:fs";
// @ts-expect-error Vitest executes this source-contract test in Node.
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

declare const process: { cwd(): string };

function source(path: string): string {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

const appShell = source("src/components/AppShell.tsx");
const statistics = source("src/hooks/useStatistics.ts");
const quality = source("src/hooks/useQualityReport.ts");
const ledger = source("src/hooks/useLedger.ts");
const warmup = source("src/hooks/useVisibleWarmup.ts");

describe("visibility-aware warmup architecture", () => {
  it("centralizes hidden-tab recovery in one hook", () => {
    for (const consumer of [appShell, statistics, quality, ledger]) {
      expect(consumer).toContain("useVisibleWarmup");
      expect(consumer).not.toContain('document.addEventListener("visibilitychange"');
      expect(consumer).not.toContain('document.removeEventListener("visibilitychange"');
    }
  });

  it("keeps the shared warmup bounded, abortable and visibility-aware", () => {
    expect(warmup).toContain("new AbortController()");
    expect(warmup).toContain("document.hidden");
    expect(warmup).toContain("maximumAttempts");
    expect(warmup).toContain("controller.abort()");
  });
});
