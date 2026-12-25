import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProcessingWorkspace } from "../components/ProcessingWorkspace";
import { apiFetch } from "../lib/auth";
import type { LiveOperations, QualityControlWorkspace, TdarrWorkspace } from "../lib/types";

vi.mock("../lib/auth", async (load) => ({ ...await load<typeof import("../lib/auth")>(), apiFetch: vi.fn() }));

const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const sourceProblem = (id: number) => ({
  queueItemId: id, mediaId: id, title: "The Walking Dead", sourcePath: `/Series/TWD/The Walking Dead - S07E0${id}.mkv`,
  tdarrPath: `/mnt/media/Series/TWD/The Walking Dead - S07E0${id}.mkv`, reasonCode: "source-irregular",
  summary: "De bron heeft onregelmatige tijdstempels.", detail: null, action: null, failedAt: "2026-11-18T01:00:00Z",
});
let sourceProblems: unknown[] = [];
const recoveryProgress = { total: 3, counts: { pending: 1, completed: 2 }, checkedAt: "2026-11-18T12:00:00Z", items: [] };

beforeEach(() => {
  sourceProblems = [];
  window.history.replaceState({}, "", "/processing");
  vi.mocked(apiFetch).mockImplementation(async (url) => {
    const path = String(url);
    if (path.endsWith("/source-problems")) return response({ items: sourceProblems });
    if (path.endsWith("/quality-retries")) return response({ recoveries: [], paused: false, recoveryProgress });
    if (path.endsWith("/automation/candidates")) return response({ checkedAt: "2026-11-18T12:00:00Z", totalEligible: 0, excludedUncertain: 0, items: [] });
    return response({ error: "niet in deze test" }, 404);
  });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); window.history.replaceState({}, "", "/"); });

const data: QualityControlWorkspace = {
  generatedAt: "2026-11-18T12:00:00.000Z",
  summary: { total: 1, needsAttention: 0, unlinkedEvidence: 0, assessedPercent: 100, verifiedPercent: 0,
    states: { "assessment-pending": 0, "source-review": 0, "ready-to-encode": 0, processing: 0, "av1-existing": 0, "qc-pending": 0, verified: 0, preserved: 0, "qc-failed": 0, exception: 0 } },
  review: [], ready: [], processing: [],
};
const node = { id: "node-1", name: "RTX 4080 Super", paused: false, workers: 2, activeWorkers: 0, gpuWorkers: 2, cpuWorkers: 0, healthCheckWorkers: 0, active: [] };
function tdarr(overrides: Partial<TdarrWorkspace> = {}): TdarrWorkspace {
  return {
    configured: true, reachable: true, checkedAt: "2026-11-18T12:00:00.000Z", version: "2.89.01", error: null, queue: [],
    globalPause: { paused: false, reason: null, checkedAt: new Date().toISOString(), stale: false, error: null },
    nodes: [node],
    qualityReporting: { ready: true, configuredFlows: 2, requiredFlows: 2, missingLibraries: [], error: null },
    automation: {
      enabled: false, status: "idle", intervalMs: 60_000, batchSize: 1, maxActive: 2, active: 0, pendingReady: 5, blockedItems: 0,
      lastRunAt: null, lastSubmitted: 0, lastBatchId: null, lastError: null, maintenanceActive: true,
      settings: { enabled: false, batchSize: 1, maxActive: 2, perCollectionLimit: 2, maintenanceStart: "01:00", maintenanceEnd: "07:00", updatedAt: null },
      storage: { availableBytes: 600_000_000_000, totalBytes: 4_000_000_000_000, minimumFreeBytes: 536_870_912_000, reservedForBatchBytes: 20_000_000_000, safe: true },
    },
    ...overrides,
  };
}
const live = (workspace: TdarrWorkspace | null): LiveOperations => ({ generatedAt: "2026-11-18T12:00:00.000Z", tdarr: workspace } as unknown as LiveOperations);
const follows = (first: Element, second: Element) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
const mainTabs = () => screen.getByRole("tablist", { name: "Verwerking" });
const mainTab = (name: RegExp) => within(mainTabs()).getByRole("tab", { name });

describe("Verwerking in four tabs (Afwerking slice 1)", () => {
  it("shows Nu, Problemen, Volgende and Beheer, with Nu chosen and the conditions above every tab panel", () => {
    render(<ProcessingWorkspace data={data} error={null} live={live(tdarr())} loading={false} />);
    expect(within(mainTabs()).getAllByRole("tab").map((tab) => tab.textContent?.replace(/\s+\d+$|\s+—$/, ""))).toEqual(["Nu", "Problemen", "Volgende", "Beheer"]);
    expect(mainTab(/^Nu/)).toHaveAttribute("aria-selected", "true");
    // Hybride v3: the tabs stand under the title; the conditions and what runs now stay outside every tab panel.
    const conditions = screen.getByRole("region", { name: "Voorwaarden voor automatische verwerking" });
    const lead = screen.getByRole("region", { name: "Lopende taak" });
    expect(follows(mainTabs(), conditions)).toBe(true);
    expect(conditions.closest("[role=tabpanel]")).toBeNull();
    expect(lead.closest("[role=tabpanel]")).toBeNull();
    const now = screen.getByRole("tabpanel", { name: /^Nu/ });
    expect(within(now).getAllByRole("tab").map((tab) => tab.textContent?.replace(/\s+[\d—]+$/, ""))).toEqual(["Actief", "Wachtrij", "Verifiëren", "Recent"]);
    expect(within(now).getByRole("region", { name: "Automatische Tdarr-doorstroming" })).toBeVisible();
  });

  it("keeps a blocking condition visible on every tab", () => {
    render(<ProcessingWorkspace data={data} error={null} live={live(tdarr({ nodes: [{ ...node, paused: true }] }))} loading={false} />);
    for (const name of [/^Problemen/, /^Volgende/, /^Beheer/, /^Nu/]) {
      fireEvent.click(mainTab(name));
      const line = screen.getByRole("list", { name: "Voorwaarden" });
      expect(line).toBeVisible();
      expect(within(line).getAllByRole("listitem")[0]).toHaveTextContent("Worker: Tdarr-node is gepauzeerd");
      expect(follows(mainTabs(), line)).toBe(true);
      expect(line.closest("[role=tabpanel]")).toBeNull();
    }
  });

  it("puts each former block in its tab", async () => {
    render(<ProcessingWorkspace data={data} error={null} live={live(tdarr())} loading={false} />);
    fireEvent.click(mainTab(/^Problemen/));
    const problems = screen.getByRole("tabpanel", { name: /^Problemen/ });
    expect(within(problems).getByText("Problemen en eerdere diagnoses")).toBeVisible();
    expect(within(problems).getByRole("region", { name: "Herstel van eerdere verwerkingspogingen" })).toBeVisible();
    expect(within(problems).getByRole("heading", { name: "Mislukt gemeld, maar bewezen geslaagd" })).toBeVisible();
    expect(problems.querySelector("#processing-recovery")).not.toBeNull();
    // The recovery history is administration: it is not repeated under Problemen.
    expect(within(problems).queryByText(/Herstelgeschiedenis/)).not.toBeInTheDocument();

    fireEvent.click(mainTab(/^Volgende/));
    expect(within(screen.getByRole("tabpanel", { name: /^Volgende/ })).getByRole("heading", { name: "Volgende kandidaten" })).toBeVisible();

    fireEvent.click(mainTab(/^Beheer/));
    const admin = screen.getByRole("tabpanel", { name: /^Beheer/ });
    const manual = within(admin).getByRole("region", { name: "Handmatig beheer" });
    expect(within(manual).getByRole("region", { name: "Omzettingen bedienen" })).toBeVisible();
    expect(within(manual).getByRole("region", { name: "Tdarr-nodes bedienen" })).toBeVisible();
    expect(await within(admin).findByText(/Herstelgeschiedenis: 3 opgeslagen aanvragen/)).toBeVisible();
    expect(within(admin).getByRole("button", { name: "Beheren" })).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps every former action, each in its tab", () => {
    render(<ProcessingWorkspace data={data} error={null} live={live(tdarr())} loading={false} />);
    expect(screen.getByRole("button", { name: "Fouten en herstel" })).toBeVisible();
    for (const name of ["Actief", "Wachtrij", "Verifiëren", "Recent"]) expect(screen.getByRole("tab", { name: new RegExp(`^${name}`) })).toBeVisible();
    fireEvent.click(mainTab(/^Problemen/));
    expect(screen.getByRole("button", { name: "Fouten opnieuw beoordelen" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Zoek afrondbare overdrachten" })).toBeVisible();
    fireEvent.click(mainTab(/^Volgende/));
    expect(screen.getByRole("button", { name: /^(Opnieuw controleren|Controleren…)$/ })).toBeInTheDocument();
    fireEvent.click(mainTab(/^Beheer/));
    expect(screen.getByRole("button", { name: "Start omzettingen" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Pauzeer node" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Beheren" }));
    expect(screen.getByText("Handmatige tussenkomst")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Automatisering instellen" })).toHaveAttribute("href", "/settings#automation");
  });

  it("still asks for confirmation before a node is paused or conversions start", () => {
    render(<ProcessingWorkspace data={data} error={null} live={live(tdarr())} loading={false} />);
    fireEvent.click(mainTab(/^Beheer/));
    fireEvent.click(screen.getByRole("button", { name: "Pauzeer node" }));
    expect(screen.getByRole("button", { name: "Bevestig pauzeren" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Start omzettingen" }));
    expect(screen.getByText(/Dit kan mediabestanden wijzigen/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Bevestig start omzettingen" })).toBeVisible();
    expect(vi.mocked(apiFetch).mock.calls.some(([, options]) => options?.method === "POST" || options?.method === "PATCH")).toBe(false);
  });

  it("writes the chosen tab to the address and reads it back after a reload", () => {
    const view = render(<ProcessingWorkspace data={data} error={null} live={live(tdarr())} loading={false} />);
    fireEvent.click(mainTab(/^Beheer/));
    expect(window.location.pathname).toBe("/processing");
    expect(new URLSearchParams(window.location.search).get("tab")).toBe("beheer");
    view.unmount();
    render(<ProcessingWorkspace data={data} error={null} live={live(tdarr())} loading={false} />);
    expect(mainTab(/^Beheer/)).toHaveAttribute("aria-selected", "true");
  });

  it("opens a deep link to a tab, and ignores an unknown tab and takes it out of the address", () => {
    window.history.replaceState({}, "", "/processing?tab=volgende");
    const first = render(<ProcessingWorkspace data={data} error={null} live={live(tdarr())} loading={false} />);
    expect(mainTab(/^Volgende/)).toHaveAttribute("aria-selected", "true");
    first.unmount();
    window.history.replaceState({}, "", "/processing?tab=onbekend&x=1");
    render(<ProcessingWorkspace data={data} error={null} live={live(tdarr())} loading={false} />);
    expect(mainTab(/^Nu/)).toHaveAttribute("aria-selected", "true");
    expect(window.location.search).toBe("?x=1");
  });

  it("opens Problemen for the recovery anchor, also over a tab in the address, scrolls once and then drops the anchor", () => {
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    window.history.replaceState({}, "", "/processing?tab=beheer#processing-recovery");
    const view = render(<ProcessingWorkspace data={data} error={null} live={live(tdarr())} loading={false} />);
    expect(mainTab(/^Problemen/)).toHaveAttribute("aria-selected", "true");
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe("");
    expect(window.location.search).toBe("?tab=beheer");
    view.rerender(<ProcessingWorkspace data={{ ...data }} error={null} live={live(tdarr())} loading={false} />);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("drops an anchor from the address when a tab is chosen", () => {
    window.history.replaceState({}, "", "/processing#elders");
    render(<ProcessingWorkspace data={data} error={null} live={live(tdarr())} loading={false} />);
    fireEvent.click(mainTab(/^Volgende/));
    expect(`${window.location.search}${window.location.hash}`).toBe("?tab=volgende");
  });

  it("restores the previous tab on Back", async () => {
    render(<ProcessingWorkspace data={data} error={null} live={live(tdarr())} loading={false} />);
    fireEvent.click(mainTab(/^Beheer/));
    fireEvent.click(mainTab(/^Volgende/));
    window.history.back();
    await vi.waitFor(() => expect(mainTab(/^Beheer/)).toHaveAttribute("aria-selected", "true"));
    expect(new URLSearchParams(window.location.search).get("tab")).toBe("beheer");
  });

  it("starts on Beheer when items arrive for manual acceleration", () => {
    const alerts = [{ id: "storage", severity: "critical" as const, title: "Opslag geblokkeerd", message: "Ruimte op", action: "Controleer opslag" }];
    render(<ProcessingWorkspace data={data} error={null} live={live(tdarr({ alerts } as Partial<TdarrWorkspace>))} loading={false} pilotReportIds={["r1", "r2"]} />);
    expect(mainTab(/^Beheer/)).toHaveAttribute("aria-selected", "true");
    // The chosen files are in view at once, without a second click on Beheren.
    expect(screen.getByText("Gekozen items handmatig versnellen")).toBeVisible();
    expect(screen.getByRole("button", { name: "Sluit beheren" })).toHaveAttribute("aria-expanded", "true");
  });

  it("moves between the tabs with the arrow keys", () => {
    render(<ProcessingWorkspace data={data} error={null} live={live(tdarr())} loading={false} />);
    fireEvent.keyDown(mainTab(/^Nu/), { key: "ArrowRight" });
    expect(mainTab(/^Problemen/)).toHaveAttribute("aria-selected", "true");
    expect(mainTab(/^Problemen/)).toHaveFocus();
    fireEvent.keyDown(mainTab(/^Problemen/), { key: "End" });
    expect(mainTab(/^Beheer/)).toHaveAttribute("aria-selected", "true");
  });

  it("opens Problemen from the Fouten en herstel button", () => {
    render(<ProcessingWorkspace data={data} error={null} live={live(tdarr())} loading={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Fouten en herstel" }));
    expect(mainTab(/^Problemen/)).toHaveAttribute("aria-selected", "true");
    expect(new URLSearchParams(window.location.search).get("tab")).toBe("problemen");
  });

  it("counts what needs action on the Problemen tab: actionable issues and files that need a new source", async () => {
    sourceProblems = [sourceProblem(1), sourceProblem(2), sourceProblem(3)];
    const alerts = [{ id: "storage", severity: "critical" as const, title: "Opslag geblokkeerd", message: "Ruimte op", action: "Controleer opslag" }];
    render(<ProcessingWorkspace data={data} error={null} live={live(tdarr({ alerts } as Partial<TdarrWorkspace>))} loading={false} />);
    await vi.waitFor(() => expect(mainTab(/^Problemen/)).toHaveTextContent("Problemen 4"));
    expect(mainTab(/^Problemen/).querySelector(".detail-tab__badge--warning")).not.toBeNull();
    // A blocker with nothing running opens Problemen on the first load, without a click.
    expect(mainTab(/^Problemen/)).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Opslag geblokkeerd")).toBeVisible();
  });

  it("stays on Nu while a conversion runs, and on the tab the address names, even with a blocker", () => {
    const alerts = [{ id: "storage", severity: "critical" as const, title: "Opslag geblokkeerd", message: "Ruimte op", action: "Controleer opslag" }];
    const encoding = { ...node, activeWorkers: 1, active: [{ id: "w1", type: "transcodegpu", file: "/mnt/media/Films/A.mkv", progress: 40, fps: 30, eta: "5m", stage: "AV1 encode", startedAt: null, sourceSizeBytes: null, outputSizeBytes: null }] };
    const first = render(<ProcessingWorkspace data={data} error={null} live={live(tdarr({ alerts, nodes: [encoding] } as Partial<TdarrWorkspace>))} loading={false} />);
    expect(mainTab(/^Nu/)).toHaveAttribute("aria-selected", "true");
    first.unmount();
    window.history.replaceState({}, "", "/processing?tab=volgende");
    render(<ProcessingWorkspace data={data} error={null} live={live(tdarr({ alerts } as Partial<TdarrWorkspace>))} loading={false} />);
    expect(mainTab(/^Volgende/)).toHaveAttribute("aria-selected", "true");
  });

  it("does not count a file twice when it is both a source problem and a failed queue group", async () => {
    sourceProblems = [sourceProblem(1), sourceProblem(2)];
    const failed = (id: number) => ({ id, batchId: `b${id}`, mediaId: id, externalRunId: `run-${id}`, title: "The Walking Dead", sourcePath: `/Series/TWD/The Walking Dead - S07E0${id}.mkv`,
      tdarrPath: `/mnt/media/Series/TWD/The Walking Dead - S07E0${id}.mkv`, tdarrLibraryId: "tv", tdarrLibraryName: "Series", status: "failed", tdarrStatus: "Transcode error",
      submittedAt: "2026-11-18T00:00:00.000Z", lastCheckedAt: "2026-11-18T01:00:00.000Z", error: "Bron onregelmatig", terminalOutcome: "failed",
      failureCause: { reasonCode: "source-irregular", summary: "De bron heeft onregelmatige tijdstempels.", detail: null, action: null, jobId: null } });
    render(<ProcessingWorkspace data={data} error={null} live={live(tdarr({ queue: [failed(1), failed(2)] } as unknown as Partial<TdarrWorkspace>))} loading={false} />);
    await vi.waitFor(() => expect(mainTab(/^Problemen/)).toHaveTextContent("Problemen 2"));
  });

  it("marks the count unknown, in the warning tone, when the source problems could not be read", async () => {
    vi.mocked(apiFetch).mockImplementation(async (url) => String(url).endsWith("/source-problems") ? response({ error: "x" }, 502) : response({ recoveries: [], paused: false }));
    render(<ProcessingWorkspace data={data} error={null} live={live(tdarr())} loading={false} />);
    await vi.waitFor(() => expect(mainTab(/^Problemen/)).toHaveAccessibleName("Problemen onbekend"));
    expect(mainTab(/^Problemen/).querySelector(".detail-tab__badge--warning")).not.toBeNull();
  });

  it("shows no warning count when nothing needs action, and an unknown count while Tdarr is unknown", async () => {
    const view = render(<ProcessingWorkspace data={data} error={null} live={live(tdarr())} loading={false} />);
    await vi.waitFor(() => expect(vi.mocked(apiFetch)).toHaveBeenCalledWith("/api/operations/tdarr/source-problems"));
    expect(mainTab(/^Problemen/)).toHaveTextContent("Problemen 0");
    expect(mainTab(/^Problemen/).querySelector(".detail-tab__badge--warning")).toBeNull();
    view.unmount();
    render(<ProcessingWorkspace data={data} error={null} live={live(null)} liveError="De Tdarr-status is niet beschikbaar" loading={false} />);
    // Unknown is said to a screen reader, not a bare dash, and in the warning tone; Problemen opens by itself.
    expect(mainTab(/^Problemen/)).toHaveAccessibleName("Problemen onbekend");
    expect(mainTab(/^Problemen/).querySelector(".detail-tab__badge--warning")).not.toBeNull();
    expect(mainTab(/^Problemen/)).toHaveAttribute("aria-selected", "true");
  });
});

describe("Nu names the next candidates when the queue is empty (Hybride v3 details pass 2)", () => {
  it("lists the selection's next files, says they are not in the queue yet, and keeps the conditions", async () => {
    vi.mocked(apiFetch).mockImplementation(async (url) => {
      const path = String(url);
      if (path.endsWith("/automation/candidates")) return response({ checkedAt: "2026-11-18T12:00:00Z", totalEligible: 2, excludedUncertain: 0, items: [
        { mediaId: 7, title: "Dune", secondaryTitle: null, codec: "hevc", sourceTier: "bluray", sizeBytes: 48_200_000_000, rank: 1, reason: "groot" },
        { mediaId: 8, title: "Severance", secondaryTitle: "S01E01", codec: "h264", sourceTier: "web", sizeBytes: 4_000_000_000, rank: 2, reason: "groot" },
      ] });
      return response({ error: "niet in deze test" }, 404);
    });
    render(<ProcessingWorkspace data={data} error={null} live={live(tdarr())} loading={false} />);
    const list = await screen.findByRole("region", { name: "Volgende kandidaten" });
    expect(within(list).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["DuneHEVC48,2 GB", "Severance · S01E01H.2644 GB"]);
    expect(list).toHaveTextContent("De wachtrij is leeg; de automatische toelating biedt deze pas aan na haar eigen controle.");
    expect(screen.getByRole("region", { name: "Voorwaarden voor automatische verwerking" })).toBeVisible();
  });
});
