// @ts-expect-error Vitest executes this source-contract test in Node.
import { readFileSync } from "node:fs";
// @ts-expect-error Vitest executes this source-contract test in Node.
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StatisticsWorkspace } from "../components/StatisticsWorkspace";
import { formatBytes, formatPercent } from "../lib/formatters";
import type { StatisticsPayload } from "../lib/types";

declare const process: { cwd(): string };
const read = (path: string): string => readFileSync(resolve(process.cwd(), path), "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");

/** The declarations of the rules inside `@media (max-width: 780px)` blocks whose selector list names this selector. */
function phoneBodies(css: string, selector: string, media = "(max-width: 780px)"): string {
  let scope = "";
  let from = 0;
  for (;;) {
    const start = css.indexOf(`@media ${media}`, from);
    if (start < 0) break;
    let depth = 0;
    let index = css.indexOf("{", start);
    const open = index;
    for (; index < css.length; index += 1) {
      if (css[index] === "{") depth += 1;
      if (css[index] === "}") { depth -= 1; if (depth === 0) break; }
    }
    scope += css.slice(open + 1, index);
    from = index;
  }
  return [...scope.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((match) => match[1]!.split(",").map((part) => part.replace(/\s+/g, " ").trim()).includes(selector))
    .map((match) => match[2]!).join(" ");
}

afterEach(cleanup);

describe("tap targets on a phone", () => {
  it.each([
    ["src/components/StatisticsPartsRegie.css", ".stats-panel--quality-history > nav button"],
    ["src/components/StatisticsPartsRegie.css", ".stats-quality-history__list > button"],
    ["src/components/QualityPartsRegie.css", ".quality-pagination button"],
    ["src/components/ProcessingActiveTasks.css", ".active-task-card__details summary"],
    ["src/components/ProcessingActiveTasks.css", ".processing-timing-details > summary"],
  ])("%s gives %s at least the tap target", (path, selector) => {
    expect(phoneBodies(read(path), selector)).toMatch(/min-height:\s*var\(--ds-tap-target\)/);
  });

  it("hides the arrow-key hint on a touch screen", () => {
    expect(phoneBodies(read("src/components/LibraryWorkspaceRegie.css"), ".bib-list__keys", "(pointer: coarse)")).toMatch(/display:\s*none/);
  });
});

describe("shared formatters", () => {
  it("says Onbekend for a size that is not known, and keeps a real zero", () => {
    expect(formatBytes(null)).toBe("Onbekend");
    expect(formatBytes(undefined)).toBe("Onbekend");
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1_500_000)).toBe("1,5 MB");
  });

  it("writes a percentage the Belgian way without a space, with a dash when there is none", () => {
    expect(formatPercent(47.3)).toBe("47,3%");
    expect(formatPercent(88)).toBe("88%");
    expect(formatPercent(0)).toBe("0%");
    expect(formatPercent(null)).toBe("—");
  });

  it("has one formatBytes: the media detail uses the shared one", () => {
    expect(read("src/components/MediaDetail.tsx")).not.toMatch(/function formatBytes/);
  });
});

const run = (id: string, extra: Record<string, unknown> = {}) => ({ externalRunId: id, title: `Film ${id}`, meanScore: 96.1, passed: true, validationPassed: true, currentGeneration: true, sourceCodec: "h264", outputCodec: "av1", completedAt: "2026-10-11T12:00:00Z", savingPercent: 40, percentile1: 91.5, evidenceScope: "full-file", sampleCount: null, sourcePath: `/media/${id}.mkv`, ...extra });
const payload = (overrides: Record<string, unknown> = {}) => ({
  library: { physicalFiles: 6812, logicalRecords: 7040, totalBytes: 9_400_000_000_000, av1Percent: 42.5, av1Files: 2895, nonAv1Files: 3917, sharedReferences: 228, multiEpisodeFiles: 12 },
  trend: [{ day: "2026-10-11", runs: 10, completed: 5, retained: 3, failed: 2, savedBytes: 0 }],
  recentQualityRuns: [], vmafTrend: [], sourceUpgrades: { searching: 0, detected: 0, failed: 0 },
  assessment: { assessed: 6000, assessedPercent: 88.1, review: 16, deepAnalyzed: 40, hdr: 310, generatedAt: null },
  distributions: { codecs: [], sourceTiers: [], resolutions: [], hdr: [] },
  processing: { active: 1, savedBytes: 1_250_000_000_000, completed: 1700, runs: 2100, preserved: 300, verifiedConversions: 1661, averageSavingPercent: 47.3, failed: 90, preservationReasons: [] },
  quality: { calibrationState: "empty", measuredRuns: 0, averageVmaf: null, sampledRuns: 3, validatedRuns: 0, vmafDistribution: [], evidence: { currentAv1: 0, platformVerified: 0, platformManaged: 0, managedWithoutVmaf: 0, legacyUnverified: 0 } },
  ...overrides,
}) as unknown as StatisticsPayload;

describe("Inzichten", () => {
  it("names pass and deviation in words, not only in colour", () => {
    render(<StatisticsWorkspace data={payload({ recentQualityRuns: [run("a"), run("b", { passed: false })] })} error={null} live={null} loading={false} />);
    expect(screen.getByRole("button", { name: /Film a/ })).toHaveTextContent("Geverifieerd");
    expect(screen.getByRole("button", { name: /Film b/ })).toHaveTextContent("Afwijking");
  });

  it("names the state of each calibration check in words", () => {
    render(<StatisticsWorkspace data={payload()} error={null} live={null} loading={false} />);
    const checks = document.querySelector(".stats-calibration__checks")!;
    expect(checks).toHaveTextContent(/3 steekproefruns.*klaar/);
    expect(checks).toHaveTextContent(/Streamvalidatie.*nog niet klaar/);
  });

  it("says when the list of recent results is cut off", () => {
    const runs = Array.from({ length: 23 }, (_, index) => run(String(index)));
    render(<StatisticsWorkspace data={payload({ recentQualityRuns: runs })} error={null} live={null} loading={false} />);
    expect(screen.getByText("5 van 23 getoond")).toBeInTheDocument();
    expect(within(document.querySelector(".stats-quality-history__list")!).getAllByRole("button")).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "Alle metingen tonen" }));
    expect(screen.getByText("23 zichtbaar")).toBeInTheDocument();
    expect(within(document.querySelector(".stats-quality-history__list")!).getAllByRole("button")).toHaveLength(23);
  });

  it("writes every percentage without a space before the sign", () => {
    render(<StatisticsWorkspace data={payload()} error={null} live={{ audit: { status: "running", percent: 42, completed: 1, total: 2, currentFile: null } } as never} loading={false} />);
    expect(document.body.textContent).not.toMatch(/\d %/);
    expect(screen.getByText("42%")).toBeInTheDocument();
  });

  it("opens a day of attempts inside the app instead of reloading the page", () => {
    const onOpenLedger = vi.fn();
    render(<StatisticsWorkspace data={payload()} error={null} live={null} loading={false} onOpenLedger={onOpenLedger} />);
    fireEvent.click(screen.getByText("Dagcijfers en pogingen bekijken"));
    const link = screen.getByRole("link", { name: "5 afgerond" });
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(onOpenLedger).toHaveBeenCalledWith(link.getAttribute("href"));
    // A modified click keeps the browser's own behaviour (new tab).
    const ctrl = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
    link.dispatchEvent(ctrl);
    expect(ctrl.defaultPrevented).toBe(false);
    expect(onOpenLedger).toHaveBeenCalledOnce();
  });
});
