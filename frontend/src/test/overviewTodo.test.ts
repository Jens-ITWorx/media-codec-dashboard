import { describe, expect, it } from "vitest";

import { getOverviewStatusSentence, getRecentGroupStatus, groupRecentImports, seriesIdFor } from "../lib/overviewPresentation";
import { parseMediaFileName } from "../lib/formatters";
import { getOverviewTodo } from "../lib/overviewTodo";
import { getSystemSignal } from "../lib/systemSignal";
import type { DashboardItem, DashboardShellSnapshot, LiveOperations, QualityControlWorkspace } from "../lib/types";

const states = {
  "assessment-pending": 0, "source-review": 0, "ready-to-encode": 0, processing: 0, "av1-existing": 0,
  "qc-pending": 0, verified: 0, preserved: 0, "qc-failed": 0, exception: 0,
} as QualityControlWorkspace["summary"]["states"];
const data: QualityControlWorkspace = {
  generatedAt: "2026-11-19T10:00:00.000Z",
  summary: { total: 0, needsAttention: 0, unlinkedEvidence: 0, assessedPercent: 100, verifiedPercent: 0, states },
  review: [], ready: [], processing: [],
};
const freshPause = () => ({ paused: false, reason: null, checkedAt: new Date().toISOString(), stale: false, error: null });
const gpuNode = (paused = false) => ({ id: "node", name: "GPU node", paused, workers: 1, activeWorkers: 0, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0, active: [] });
const healthy = {
  configured: true, reachable: true, queue: [] as unknown[], error: null, globalPause: freshPause(), nodes: [gpuNode()],
  qualityReporting: { ready: true, configuredFlows: 2, requiredFlows: 2, missingLibraries: [], error: null },
  automation: {
    enabled: true, status: "idle", intervalMs: 15_000, batchSize: 3, maxActive: 3, active: 0, pendingReady: 0, blockedItems: 0,
    lastRunAt: null, lastSubmitted: 0, lastBatchId: null, lastError: null, maintenanceActive: true,
    storage: { availableBytes: 1_000_000_000, totalBytes: null, reservedForBatchBytes: 0, safe: true },
  },
};
const liveWith = (overrides: Record<string, unknown> = {}) => ({ tdarr: { ...healthy, ...overrides } }) as unknown as LiveOperations;
const shellWith = (overrides: Record<string, unknown> = {}) => ({ warnings: [], recentImports: [], operations: { webhooks: { recent: [], pending: 0, failed: 0 } }, ...overrides }) as unknown as DashboardShellSnapshot;

function failedQueueItem(id: number, reasonCode: string) {
  return {
    id, mediaId: id, externalRunId: `run-${id}`, title: `Bestand ${id}`, batchId: "b", tdarrLibraryId: "lib", tdarrLibraryName: "Films", artwork: null,
    tdarrPath: `/media/${id}.mkv`, sourcePath: `/source/${id}.mkv`, sourceCodec: "h264", status: "failed", tdarrStatus: null,
    submittedAt: new Date().toISOString(), lastCheckedAt: null, error: "Mislukt",
    failureCause: { reasonCode, summary: `Oorzaak ${reasonCode}`, detail: null, action: `Actie ${reasonCode}` },
  };
}
const problem = (id: string, reasonCode = "encoder") => ({ jobId: id, file: `/media/${id}.mkv`, title: id, libraryId: null, nodeName: null, status: "error", startedAt: null, completedAt: null, durationSeconds: null, reasonCode, summary: `Fout ${reasonCode}`, technicalDetail: null, action: "Controleer", reportAvailable: true });

describe("Unraid array in Te doen", () => {
  const disk = (slot: number, status = "DISK_DSBL") => ({ slot, disk: `disk${slot}`, status });

  it("is a blocking line with the downed disks, their count and Verwerking as the place to look", () => {
    const items = getOverviewTodo(data, liveWith({ arrayState: { known: true, dataHealthy: false, problems: [disk(7)] } }), shellWith(), 0);
    expect(items).toEqual([{
      count: 1, detail: "disk7 uitgeschakeld", key: "array-state", severity: "danger", target: { route: "processing", tab: "problemen" }, title: "Array niet volledig",
    }]);
    const two = getOverviewTodo(data, liveWith({ arrayState: { known: true, dataHealthy: false, problems: [disk(3, "DISK_NP_MISSING"), disk(7)] } }), shellWith(), 0);
    expect(two.map((item) => [item.title, item.count, item.detail])).toEqual([["Array niet volledig", 2, "disk3 ontbreekt, disk7 uitgeschakeld"]]);
  });

  it("says the array is not started, without a count, when no disk is named", () => {
    const items = getOverviewTodo(data, liveWith({ arrayState: { known: true, dataHealthy: false, problems: [] } }), shellWith(), 0);
    expect(items.map((item) => [item.title, item.count, item.severity])).toEqual([["Array niet gestart", undefined, "danger"]]);
  });

  it("comes before the other lines and adds nothing when the array is healthy, unknown or not reported", () => {
    const withOthers = getOverviewTodo(data, liveWith({ nodes: [gpuNode(true)], arrayState: { known: true, dataHealthy: false, problems: [disk(7)] } }), shellWith(), 0);
    expect(withOthers.map((item) => [item.key, item.severity])).toEqual([["array-state", "danger"], [expect.stringMatching(/^platform:/), "danger"]]);
    for (const arrayState of [{ known: true, dataHealthy: true, problems: [] }, { known: false, dataHealthy: true, problems: [] }, undefined]) {
      expect(getOverviewTodo(data, liveWith({ arrayState }), shellWith(), 0)).toEqual([]);
    }
  });
});

describe("Te doen", () => {
  it("is empty when nothing needs action, also with failed events that Instellingen does not flag", () => {
    expect(getOverviewTodo(data, liveWith(), shellWith(), 0)).toEqual([]);
    expect(getOverviewTodo(data, liveWith(), shellWith({ operations: { webhooks: { recent: [], pending: 0, failed: 158 } } }), 0)).toEqual([]);
  });

  it("aggregates every source with a count and the place where it is solved", () => {
    const live = liveWith({ nodes: [gpuNode(true)], problems: [problem("a"), problem("b")], queue: [failedQueueItem(1, "source-damaged"), failedQueueItem(2, "source-damaged")] });
    const shell = shellWith({ warnings: ["Radarr onbereikbaar"], operations: { webhooks: { recent: [], pending: 3, failed: 1 } } });
    const items = getOverviewTodo({ ...data, summary: { ...data.summary, needsAttention: 42, states: { ...states, "source-review": 42 } } }, live, shell, 5);
    expect(items.map((item) => [item.title, item.count, item.severity, item.target])).toEqual([
      ["Tdarr-node staat gepauzeerd", undefined, "danger", { route: "processing", tab: "beheer" }],
      ["Verwerking mislukt", 2, "danger", { route: "processing", tab: "problemen" }],
      ["Nieuwe bron nodig", 5, "warning", { route: "processing", tab: "problemen" }],
      ["Bronbeslissingen in Kwaliteit", 42, "warning", { route: "quality" }],
      ["Bronnen vragen aandacht", 1, "warning", { route: "settings", section: "source-monitoring" }],
      ["Bronevents wachten op verwerking", 3, "info", { route: "settings", section: "source-monitoring" }],
    ]);
  });

  it("says what a paused node does under its title instead of the same words again", () => {
    const [paused] = getOverviewTodo(data, liveWith({ nodes: [gpuNode(true)] }), shellWith(), 0);
    expect(paused?.title).toBe("Tdarr-node staat gepauzeerd");
    expect(paused?.detail).toBe("Nieuwe taken starten pas na hervatten; wat al loopt, rondt af.");
  });

  it("counts a failed job with a source cause once, as a file that needs a new source", () => {
    const live = liveWith({ queue: [failedQueueItem(1, "source-damaged"), failedQueueItem(2, "source-irregular")] });
    // The list is known: its count wins and the job groups do not come back as failed conversions.
    expect(getOverviewTodo(data, live, shellWith(), 2).map((item) => [item.title, item.count])).toEqual([["Nieuwe bron nodig", 2]]);
    // While the list loads, the files of the source-cause groups are counted.
    expect(getOverviewTodo(data, live, shellWith(), undefined).map((item) => [item.title, item.count])).toEqual([["Nieuwe bron nodig", 2]]);
  });

  it("says onbekend, never 0, when the source-problems list cannot be read", () => {
    const items = getOverviewTodo(data, liveWith(), shellWith(), null);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ count: null, title: "Bronproblemen niet bevestigd", target: { route: "processing", tab: "problemen" } });
  });

  it("names each platform blocker once and sorts by severity", () => {
    const live = liveWith({
      qualityReporting: { ready: false, configuredFlows: 0, requiredFlows: 2, missingLibraries: [], error: "Reporter ontbreekt" },
      alerts: [{ id: "indexing-stalled", severity: "warning", title: "Indexering staat stil", message: "Al een uur niet bijgewerkt.", action: "Controleer" }],
    });
    const items = getOverviewTodo({ ...data, summary: { ...data.summary, needsAttention: 1, states: { ...states, "source-review": 1 } } }, live, shellWith(), 0);
    expect(items.map((item) => item.title)).toEqual(["Kwaliteitsrapportage niet gereed", "Indexering staat stil", "Bronbeslissingen in Kwaliteit"]);
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
    expect(items[0]!.detail).toBe("Reporter ontbreekt");
  });

  it("keeps an unknown Tdarr state as a line instead of claiming calm", () => {
    expect(getOverviewTodo(data, null, shellWith(), 0).map((item) => item.title)).toEqual(["Tdarr-status onbekend"]);
  });
});

describe("status sentence and Te doen agree", () => {
  it("counts exactly the lines of Te doen", () => {
    const live = liveWith({ problems: [problem("a")] });
    const shell = shellWith({ warnings: ["Radarr onbereikbaar"] });
    const reviewData = { ...data, summary: { ...data.summary, needsAttention: 6787, states: { ...states, "source-review": 6787 } } };
    const lines = getOverviewTodo(reviewData, live, shell, 0).length;
    expect(lines).toBe(3);
    // The screen computes Te doen once and hands its length to the sentence.
    expect(getOverviewStatusSentence(reviewData, live, shell, lines).attention).toBe("3 vragen je aandacht");
    expect(getOverviewStatusSentence(data, liveWith(), shellWith(), 0).attention).toBeNull();
    // Without a count it builds Te doen itself, with the same result.
    expect(getOverviewStatusSentence(reviewData, live, shell).attention).toBe("3 vragen je aandacht");
  });
});

describe("Net binnen per series", () => {
  const episode = (id: number, code: string, title = "The Walking Dead", series = "tvdb-1") => ({ id, source: "sonarr", mediaType: "episode", title, secondaryTitle: code, seriesExternalId: series, status: "non-av1" }) as unknown as DashboardItem;
  const film = (id: number, title: string) => ({ id, source: "radarr", mediaType: "movie", title, secondaryTitle: "2024", status: "non-av1" }) as unknown as DashboardItem;

  it("groups the episodes of one series and names a contiguous range", () => {
    const groups = groupRecentImports([episode(6, "S03E20"), episode(5, "S03E19"), film(9, "Dune"), episode(4, "S03E18"), episode(3, "S03E17"), episode(2, "S03E16"), episode(1, "S03E15")]);
    expect(groups.map((group) => [group.lead.title, group.code, group.items.length])).toEqual([["The Walking Dead", "S03E15–E20", 6], ["Dune", "2024", 1]]);
    // The lead is the most recent import, at the place of the series' most recent import.
    expect(groups[0]!.lead.id).toBe(6);
  });

  it("counts episodes that are not one contiguous range", () => {
    const groups = groupRecentImports([episode(1, "S01E01"), episode(2, "S02E05"), episode(3, "S01E09", "Andor", "tvdb-2")]);
    expect(groups.map((group) => group.code)).toEqual(["2 afleveringen", "S01E09"]);
  });

  it("keeps two instances of one series apart and counts an episode imported twice once", () => {
    const other = { ...episode(7, "S03E16"), instanceId: "4k" } as DashboardItem;
    const groups = groupRecentImports([episode(1, "S03E15"), episode(2, "S03E16"), episode(3, "S03E16"), other]);
    expect(groups.map((group) => [group.code, group.items.length])).toEqual([["S03E15–E16", 3], ["S03E16", 1]]);
  });

  it("names the series of a group so the click can open it", () => {
    expect(seriesIdFor({ ...episode(1, "S01E01"), seriesExternalId: "1234" } as DashboardItem)).toBe("series:v1:sonarr:default:1234");
    expect(seriesIdFor({ ...episode(1, "S01E01"), seriesExternalId: "1234", instanceId: "4k" } as DashboardItem)).toBe("series:v1:sonarr:4k:1234");
    expect(seriesIdFor({ ...episode(1, "S01E01"), seriesExternalId: null } as DashboardItem)).toBeNull();
    expect(seriesIdFor(film(1, "Dune"))).toBeNull();
  });

  it("shows the worst status of a group, or how many ask for attention", () => {
    const withLabel = (item: DashboardItem, label: string, stage = "analyzed") => ({ ...item, importPipeline: { stage, label, reason: "", evidenceAt: null, reportItemId: null, receipt: "unknown" } }) as DashboardItem;
    const same = groupRecentImports([withLabel(episode(1, "S01E01"), "Geanalyseerd"), withLabel(episode(2, "S01E02"), "Geanalyseerd")])[0]!;
    expect(getRecentGroupStatus(same)).toBe("Geanalyseerd");
    const mixed = groupRecentImports([withLabel(episode(1, "S01E01"), "Gecontroleerd", "checked"), withLabel(episode(2, "S01E02"), "Onbekend", "unknown")])[0]!;
    expect(getRecentGroupStatus(mixed)).toBe("Onbekend");
    const attention = groupRecentImports([withLabel(episode(1, "S01E01"), "Gecontroleerd", "checked"), withLabel(episode(2, "S01E02"), "Bronbeslissing nodig"), withLabel(episode(3, "S01E03"), "Aandacht nodig", "processed")])[0]!;
    expect(getRecentGroupStatus(attention)).toBe("2 vragen aandacht");
    expect(getRecentGroupStatus(groupRecentImports([episode(1, "S01E01")])[0]!)).toBe("Bewijs onbekend");
  });

  it("keeps films single, even with the same title", () => {
    expect(groupRecentImports([film(1, "Dune"), film(2, "Dune")])).toHaveLength(2);
  });
});

describe("short title from a file name", () => {
  it("turns a Sonarr file name into the series, the episode code and the episode title", () => {
    expect(parseMediaFileName("Black Lightning - S03E08 - The Book of Resistance - Chapter Three - The Battle of Franklin Terrace - Bluray-1080p Remux AVC DTS-HD MA 5.1.mkv")).toEqual({
      title: "Black Lightning · S03E08", episodeTitle: "The Book of Resistance - Chapter Three - The Battle of Franklin Terrace",
    });
    expect(parseMediaFileName("Andor.S01E09.Nobody's.Listening.WEBDL-2160p.mkv")).toEqual({ title: "Andor · S01E09", episodeTitle: "Nobody's Listening" });
  });

  it("turns a film file name into its title and year, and leaves an unknown name readable", () => {
    expect(parseMediaFileName("Dune (2021) Bluray-2160p Remux HEVC.mkv")).toEqual({ title: "Dune (2021)", episodeTitle: null });
    expect(parseMediaFileName("two.mkv")).toEqual({ title: "two", episodeTitle: null });
  });
});

describe("source sync without warnings", () => {
  const sync = (status: string, lastError: string | null = null) => shellWith({ syncState: { status, lastFullSyncAt: null, lastError } });

  it("is a blocking line when the sync is blocked and a warning when it is degraded, both opening Bronnen & events", () => {
    const blocked = getOverviewTodo(data, liveWith(), sync("error", "Radarr weigert de sleutel."), 0);
    expect(blocked).toEqual([expect.objectContaining({ key: "source-sync", severity: "danger", title: "Bronsynchronisatie geblokkeerd", detail: "Radarr weigert de sleutel.", target: { route: "settings", section: "source-monitoring" } })]);
    const degraded = getOverviewTodo(data, liveWith(), sync("degraded"), 0);
    expect(degraded).toEqual([expect.objectContaining({ key: "source-sync", severity: "warning", title: "Bronsynchronisatie vraagt aandacht" })]);
  });

  it("adds nothing when the sync is fine or when a warning already names it", () => {
    for (const status of ["idle", "running"]) expect(getOverviewTodo(data, liveWith(), sync(status), 0)).toEqual([]);
    const named = getOverviewTodo(data, liveWith(), shellWith({ warnings: ["Radarr onbereikbaar"], syncState: { status: "error", lastFullSyncAt: null, lastError: null } }), 0);
    expect(named.map((item) => item.key)).toEqual(["source-warnings"]);
  });

  it("is not the event of every route: a blocked sync does not halt admission", () => {
    const signal = getSystemSignal(data, liveWith(), sync("error"), 0);
    expect(signal.todo.map((item) => item.key)).toContain("source-sync");
    expect(signal.event).toBeNull();
  });
});

describe("the detail of a failed conversion", () => {
  it("names every file once, without the name of the category", () => {
    const items = getOverviewTodo(data, liveWith({ queue: [failedQueueItem(1, "encoder"), { ...failedQueueItem(2, "webhook-timeout"), title: "Bestand 1" }] }), shellWith(), 0);
    expect(items.find((item) => item.key === "failed-conversions")?.detail).toBe("Bestand 1");
    // Four files with one cause are one problem: their names are said, not the category of the problem.
    const many = getOverviewTodo(data, liveWith({ queue: [1, 2, 3, 4, 5].map((id) => failedQueueItem(id, "encoder")) }), shellWith(), 0);
    expect(many.find((item) => item.key === "failed-conversions")).toMatchObject({ count: 5, detail: "Bestand 1, Bestand 2, Bestand 3 en 2 andere titels" });
  });
});
