// @ts-expect-error Vitest executes this source-contract test in Node.
import { existsSync, readFileSync } from "node:fs";
// @ts-expect-error Vitest executes this source-contract test in Node.
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

declare const process: { cwd(): string };

const appPath = resolve(process.cwd(), "src/App.tsx");
const processingWrapperPath = resolve(process.cwd(), "src/components/ProcessingWorkspaceRoute.tsx");
const appSource = readFileSync(appPath, "utf8");

describe("quality control lazy boundary", () => {
  it("keeps the large processing and quality modules out of the eager App import graph", () => {
    // QualityControlWorkspace was split into ProcessingWorkspace and friends; the
    // former name must not come back, and the new modules stay lazy.
    expect(existsSync(resolve(process.cwd(), "src/components/QualityControlWorkspace.tsx"))).toBe(false);
    for (const module of ["ProcessingWorkspace", "ProcessingResultCard", "OperationalIssuesPanel", "ProcessingQueuePanel", "QualityAuditWorkspace"]) {
      // The module must exist: "not imported" says nothing about a file that was deleted or renamed.
      expect(existsSync(resolve(process.cwd(), `src/components/${module}.tsx`)), module).toBe(true);
      expect(appSource, module).not.toMatch(new RegExp(`from\\s*["']\\./components/${module}["']`));
    }
    // What App does load of them, it loads lazily.
    expect(appSource).toContain('const ProcessingWorkspace = lazy(() => import("./components/ProcessingWorkspaceRoute"));');
    expect(appSource).toContain('const QualityAuditWorkspace = lazy(() => import("./components/QualityAuditWorkspace")');
    expect(readFileSync(processingWrapperPath, "utf8")).toContain('from "./ProcessingWorkspace"');
    expect(appSource).toContain("lazy(");
  });

  it("keeps the processing workspace behind a stable lazy wrapper", () => {
    expect(existsSync(processingWrapperPath)).toBe(true);
    if (existsSync(processingWrapperPath)) {
      expect(readFileSync(processingWrapperPath, "utf8")).toContain("ProcessingWorkspace");
    }
  });

  it("uses one eager overview surface and keeps processing behind Suspense", () => {
    // Eager: imported directly, not through lazy(); and rendered exactly once.
    expect(appSource).toContain('import { OverviewWorkspace } from "./components/OverviewWorkspace";');
    expect(appSource.match(/<OverviewWorkspace\b/g)).toHaveLength(1);
    // The former second overview surface is gone and its file does not come back.
    expect(existsSync(resolve(process.cwd(), "src/components/QualityControlOverview.tsx"))).toBe(false);
    // Every other route surface sits behind its own lazy boundary.
    expect([...appSource.matchAll(/^const (\w+) = lazy\(/gm)].map((match) => match[1])).toEqual(["QualityAuditWorkspace", "LibrarySearchResults", "StatisticsWorkspace", "CodecLabWorkspace", "LedgerWorkspace", "ProcessingWorkspace", "SettingsWorkspace"]);
    expect(appSource).toMatch(/<Suspense\s+fallback=\{<RouteChunkFallback label="Verwerking wordt geladen"\s*\/>\}>[\s\S]*?<ProcessingWorkspace/);
  });
});
