import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverviewWorkspace } from "../components/OverviewWorkspace";
import type { DashboardShellSnapshot, LiveOperations, QualityControlWorkspace, TdarrWorkspace } from "../lib/types";

const states: QualityControlWorkspace["summary"]["states"] = {
  "assessment-pending": 0,
  "source-review": 0,
  "ready-to-encode": 0,
  processing: 0,
  "av1-existing": 0,
  "qc-pending": 0,
  verified: 0,
  preserved: 0,
  "qc-failed": 0,
  exception: 0,
};

const data: QualityControlWorkspace = {
  generatedAt: "2026-09-12T10:00:00.000Z",
  summary: { total: 0, needsAttention: 0, unlinkedEvidence: 0, assessedPercent: 100, verifiedPercent: 0, states },
  review: [],
  ready: [],
  processing: [],
};

const tdarr = {
  configured: true,
  reachable: true,
  queue: [],
  error: null,
  qualityReporting: { ready: false, configuredFlows: 0, requiredFlows: 2, missingLibraries: ["quality-report"], error: "Een vereiste reporter ontbreekt" },
  automation: {
    enabled: true,
    status: "attention" as const,
    intervalMs: 15_000,
    batchSize: 3,
    maxActive: 3,
    active: 0,
    pendingReady: 0,
    blockedItems: 0,
    lastRunAt: null,
    lastSubmitted: 0,
    lastBatchId: null,
    lastError: null,
    storage: { availableBytes: null, totalBytes: null, reservedForBatchBytes: 0, safe: false },
  },
} satisfies Pick<TdarrWorkspace, "configured" | "reachable" | "queue" | "error" | "qualityReporting" | "automation" | "globalPause">;

const freshPause = () => ({ paused: false, reason: null, checkedAt: new Date().toISOString(), stale: false, error: null });

const live = { tdarr: { ...tdarr, globalPause: freshPause() } } as unknown as LiveOperations;

const healthyTdarr = {
  ...tdarr,
  globalPause: freshPause(),
  qualityReporting: { ready: true, configuredFlows: 2, requiredFlows: 2, missingLibraries: [], error: null },
  automation: {
    ...tdarr.automation,
    status: "idle" as const,
    maintenanceActive: true,
    storage: { ...tdarr.automation.storage, availableBytes: 1_000_000_000, safe: true },
  },
} satisfies Pick<TdarrWorkspace, "configured" | "reachable" | "queue" | "error" | "qualityReporting" | "automation" | "globalPause">;

const gpuNode = (active: unknown[]) => ({ id: "node", name: "GPU node", paused: false, workers: 1, activeWorkers: active.length, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0, active });

// Every gate met and an identified, idle worker: the calm default.
const readyLive = { tdarr: { ...healthyTdarr, nodes: [gpuNode([])] } } as unknown as LiveOperations;

function queueItem(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id, mediaId: id, externalRunId: `run-${id}`, title: `Wachtende film ${id}`, batchId: "batch", tdarrLibraryId: "lib", tdarrLibraryName: "Films",
    artwork: { mediaId: id, path: `/source/${id}.mkv`, posterUrl: `/poster-${id}.jpg` }, tdarrPath: `/media/${id}.mkv`, sourcePath: `/source/${id}.mkv`,
    sourceCodec: "h264", status: "queued", tdarrStatus: null, submittedAt: new Date(Date.now() - 5 * 60_000).toISOString(), lastCheckedAt: null, error: null,
    ...overrides,
  };
}

function shellWith(overrides: Record<string, unknown> = {}): DashboardShellSnapshot {
  return { warnings: [], recentImports: [], conversionInsights: { topCandidate: null }, operations: { webhooks: { recent: [] } }, ...overrides } as unknown as DashboardShellSnapshot;
}

type Callbacks = { onOpenHistory: () => void; onOpenItem: (id: string) => void; onOpenLibrary: () => void; onOpenPriority: () => void; onOpenProcessing: (tab?: string) => void; onOpenReview: () => void; onOpenSeries: (seriesId: string, title: string) => void; onOpenSettings: (section?: string) => void };

function renderOverview(options: { data?: QualityControlWorkspace | null; live?: LiveOperations | null; shell?: DashboardShellSnapshot; sourceProblemCount?: number | null } & Partial<Callbacks> = {}) {
  const callbacks: Callbacks = {
    onOpenHistory: options.onOpenHistory ?? vi.fn(),
    onOpenItem: options.onOpenItem ?? vi.fn(),
    onOpenLibrary: options.onOpenLibrary ?? vi.fn(),
    onOpenPriority: options.onOpenPriority ?? vi.fn(),
    onOpenProcessing: options.onOpenProcessing ?? vi.fn(),
    onOpenReview: options.onOpenReview ?? vi.fn(),
    onOpenSeries: options.onOpenSeries ?? vi.fn(),
    onOpenSettings: options.onOpenSettings ?? vi.fn(),
  };
  render(<OverviewWorkspace data={options.data === undefined ? data : options.data} live={options.live === undefined ? readyLive : options.live} shell={options.shell} sourceProblemCount={options.sourceProblemCount} {...callbacks} />);
  return callbacks;
}

const sentence = () => document.querySelector<HTMLElement>(".ov-say")!;
const conditions = () => screen.getByRole("list", { name: "Voorwaarden" });
const pipeline = () => screen.getByRole("navigation", { name: "Pijplijn" });
const todo = () => screen.getByRole("region", { name: "Te doen" });
const todoItems = () => within(within(todo()).getByRole("list")).getAllByRole("listitem");
const nowPlaying = () => screen.getByRole("region", { name: "Lopende taak" });

afterEach(cleanup);

describe("overview status sentence", () => {
  it("keeps the operating status separate from a large quality backlog, which is one line in Te doen", () => {
    renderOverview({ data: { ...data, summary: { ...data.summary, needsAttention: 6787 } } });
    // The lead is operating status: a backlog of source decisions does not make it "Aandacht nodig".
    expect(screen.getByText("Automatische verwerking actief.")).toBeInTheDocument();
    // The attention part counts the lines of Te doen: one line, however large the backlog.
    expect(sentence()).toHaveTextContent("Automatische verwerking actief. 0 bezig, 0 in wachtrij, 1 vraagt je aandacht.");
    expect(todoItems()).toHaveLength(1);
    expect(todoItems()[0]).toHaveTextContent("Bronbeslissingen in Kwaliteit6.787Bekijken");
    fireEvent.click(within(sentence()).getByRole("button", { name: /1 vraagt je aandacht/ }));
    expect(todo()).toHaveFocus();
  });

  it("says what runs and what waits, and ends there when nothing needs attention", () => {
    const busyLive = { tdarr: { ...healthyTdarr, queue: [queueItem(1), queueItem(2)], nodes: [gpuNode([{ id: "w", file: "/elsewhere/x.mkv", type: "transcodegpu", stage: "Execute", progress: 10, startedAt: null }])] } } as unknown as LiveOperations;
    renderOverview({ live: busyLive });
    expect(sentence()).toHaveTextContent("Verwerking loopt. 1 bezig, 2 in wachtrij.");
    expect(sentence().querySelector(".ov-say__attention")).toBeNull();
  });

  it("does not present a zero queue as known when live Tdarr state is absent", () => {
    renderOverview({ live: null });
    expect(sentence()).toHaveTextContent("Verwerkingsstatus nog niet bevestigd.");
    expect(sentence()).not.toHaveTextContent(/in wachtrij|bezig/);
    expect(within(pipeline()).queryByRole("link", { name: /In wachtrij/ })).toBeNull();
    expect(within(pipeline()).queryByRole("link", { name: /Bezig/ })).toBeNull();
    expect(within(nowPlaying()).getByRole("heading", { name: "Lopende taak nog niet bevestigd" })).toBeInTheDocument();
    expect(screen.queryByText("Er loopt nu niets")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Straks" })).getByText("Wachtrij onbekend")).toBeInTheDocument();
    expect(within(todo()).getByText("Tdarr-status onbekend")).toBeInTheDocument();
    const imports = screen.getByRole("region", { name: "Net binnen" });
    expect(within(imports).getByText("Recente imports nog niet bevestigd")).toBeInTheDocument();
    expect(within(imports).queryByText("Geen recente imports in deze momentopname")).not.toBeInTheDocument();
  });

  it("does not present an unreachable Tdarr queue as empty", () => {
    const unreachableLive = { tdarr: { ...tdarr, reachable: false, error: "Connector time-out" } } as unknown as LiveOperations;
    renderOverview({ live: unreachableLive });
    expect(sentence()).toHaveTextContent("Tdarr niet bereikbaar.");
    expect(sentence()).not.toHaveTextContent(/in wachtrij|bezig/);
    expect(within(pipeline()).queryByRole("link", { name: /In wachtrij/ })).toBeNull();
    expect(within(todo()).getByText("Tdarr niet bereikbaar")).toBeInTheDocument();
    // A blocking line says its message on a visible second line.
    expect(within(todo()).getByText("Connector time-out")).toHaveClass("ov-todo__detail");
    expect(within(screen.getByRole("region", { name: "Straks" })).queryByText("Wachtrij is leeg")).toBeNull();
  });

  it("names a switched-off automation and gives it as the reason nothing runs", () => {
    const offLive = { tdarr: { ...healthyTdarr, nodes: [gpuNode([])], automation: { ...healthyTdarr.automation, enabled: false } } } as unknown as LiveOperations;
    renderOverview({ live: offLive });
    expect(sentence()).toHaveTextContent("Automatische verwerking uit. 0 bezig, 0 in wachtrij.");
    expect(within(nowPlaying()).getByRole("heading", { name: "Er loopt nu niets" })).toBeInTheDocument();
    expect(within(nowPlaying()).getByText("Automatische verwerking uit")).toBeInTheDocument();
    expect(within(conditions()).getByText("Automatisering: Nieuwe taken worden niet automatisch gestart").closest("li")).toHaveClass("ds-health__item--warning");
  });
});

describe("overview conditions", () => {
  it("shows every gate in order when all are met", () => {
    renderOverview();
    const items = within(conditions()).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Automatisering aan", "Geen algemene Tdarr-pauze", "Opslag veilig", "1 verwerkingsworker ingeschakeld", "Kwaliteitspoort 2/2 flows gereed", "Tijdvenster open",
    ]);
    expect(items.every((item) => item.classList.contains("ds-health__item--ok"))).toBe(true);
  });

  it("puts a blocked gate first, in full, and opens Verwerking from it", () => {
    const callbacks = renderOverview({ live });
    const items = within(conditions()).getAllByRole("listitem");
    expect(items[0]).toHaveClass("ds-health__item--danger");
    expect(items[0]).toHaveTextContent("Kwaliteitspoort: Een vereiste reporter ontbreekt");
    const link = within(conditions()).getByRole("link", { name: "Kwaliteitspoort: Een vereiste reporter ontbreekt" });
    expect(link).toHaveAttribute("href", "/processing");
    fireEvent.click(link);
    expect(callbacks.onOpenProcessing).toHaveBeenCalledOnce();
    // An unmeasured store is unknown, not safe.
    expect(within(conditions()).getByText("Opslag: Vrije ruimte nog niet gemeten").closest("li")).toHaveClass("ds-health__item--warning");
  });

  it("adds source warnings and the last automation error as warnings", () => {
    const erroredLive = { tdarr: { ...healthyTdarr, automation: { ...healthyTdarr.automation, lastError: "Onvoldoende vrije opslag." } } } as unknown as LiveOperations;
    const callbacks = renderOverview({ live: erroredLive, shell: shellWith({ warnings: ["Radarr is temporarily unavailable."] }) });
    const source = within(conditions()).getByRole("link", { name: "Bronnen: Radarr is temporarily unavailable." });
    // Sonarr/Radarr warnings live under Bronnen & events.
    expect(source).toHaveAttribute("href", "/settings#source-monitoring");
    expect(source.closest("li")).toHaveClass("ds-health__item--warning");
    fireEvent.click(source);
    expect(callbacks.onOpenSettings).toHaveBeenLastCalledWith("source-monitoring");
    expect(within(conditions()).getByText("Automatisering meldt: Onvoldoende vrije opslag.").closest("li")).toHaveClass("ds-health__item--warning");
    // The same source warning is one line in Te doen, opening its section in Instellingen, and counts as attention.
    fireEvent.click(within(todo()).getByRole("button", { name: "Bekijken: Bronnen vragen aandacht (1)" }));
    expect(callbacks.onOpenSettings).toHaveBeenLastCalledWith("source-monitoring");
    expect(screen.getByText("1 vraagt je aandacht.")).toHaveClass("ov-say__attention");
  });
});

describe("overview pipeline", () => {
  it("makes the library stage a direct navigation action", () => {
    const callbacks = renderOverview({ data: { ...data, summary: { ...data.summary, total: 37108 } } });
    const link = within(pipeline()).getByRole("link", { name: /Bibliotheek\s*37.108\s*bestanden/ });
    fireEvent.click(link);
    expect(callbacks.onOpenLibrary).toHaveBeenCalledTimes(1);
  });

  it("shows only stages with a known count and opens Verwerking from them", () => {
    const callbacks = renderOverview({ data: { ...data, summary: { ...data.summary, states: { ...states, "ready-to-encode": 3, "qc-pending": 2 } } }, live: { tdarr: { ...healthyTdarr, queue: [queueItem(1)], nodes: [gpuNode([])] } } as unknown as LiveOperations });
    expect(within(pipeline()).getAllByRole("link").map((link) => link.querySelector(".ds-pipeline__label")!.textContent)).toEqual(["Bibliotheek", "Klaar", "In wachtrij", "Bezig", "Verifiëren"]);
    expect(within(pipeline()).getByRole("link", { name: /Klaar\s*3\s*Veilig voor automatische toelating/ })).toBeInTheDocument();
    expect(within(pipeline()).getByRole("link", { name: /Verifiëren\s*2/ })).toBeInTheDocument();
    expect(within(pipeline()).getByRole("link", { name: /Bezig\s*0\s*0 van 3 toegelaten/ })).not.toHaveAttribute("aria-current");
    fireEvent.click(within(pipeline()).getByRole("link", { name: /In wachtrij\s*1/ }));
    expect(callbacks.onOpenProcessing).toHaveBeenCalledOnce();
  });

  it("shows a running Tdarr healthcheck separately from actual conversions", () => {
    const healthcheckLive = { tdarr: { ...healthyTdarr, nodes: [{ ...gpuNode([{ id: "check", type: "healthcheckgpu" }]), healthCheckWorkers: 1 }] } } as unknown as LiveOperations;
    renderOverview({ live: healthcheckLive });
    expect(within(pipeline()).getByRole("link", { name: /Bezig\s*0.*1 healthcheck actief/ })).toBeInTheDocument();
    expect(within(nowPlaying()).getByRole("heading", { name: "Geen actieve omzetting" })).toBeInTheDocument();
    expect(within(nowPlaying()).queryByRole("list", { name: "Voortgang" })).toBeNull();
  });

  it.each([
    { label: "manual", pause: { paused: true, reason: "manual" as const, checkedAt: new Date().toISOString(), stale: false, error: null }, expected: /Hervat ‘Pause all nodes’/, short: "Algemene Tdarr-pauze blokkeert", tone: "danger" },
    { label: "cache", pause: { paused: true, reason: "cache" as const, checkedAt: new Date().toISOString(), stale: false, error: null }, expected: /cacheblokkade/, short: "Tdarr-transcodecache blokkeert", tone: "danger" },
    { label: "unknown", pause: { paused: null, reason: null, checkedAt: new Date().toISOString(), stale: false, error: "Pauzestatus niet bevestigd" }, expected: /Pauzestatus niet bevestigd/, short: "Algemene Tdarr-pauze onbekend", tone: "warning" },
    { label: "stale", pause: { paused: false, reason: null, checkedAt: new Date(Date.now() - 60_000).toISOString(), stale: false, error: null }, expected: /verouderd/, short: "Algemene Tdarr-pauze onbekend", tone: "warning" },
  ])("keeps ready files out of green processing readiness when the global pause is $label", ({ pause, expected, short, tone }) => {
    const pausedLive = { tdarr: { ...healthyTdarr, globalPause: pause } } as unknown as LiveOperations;
    renderOverview({ data: { ...data, summary: { ...data.summary, states: { ...states, "ready-to-encode": 4 } } }, live: pausedLive });

    const readyStage = within(pipeline()).getByRole("link", { name: /Klaar\s*4/ });
    // The stage carries a short reason that fits a phone row; the full instruction is in the conditions line.
    expect(readyStage).toHaveTextContent(short);
    expect(readyStage).not.toHaveTextContent(expected);
    expect(readyStage).not.toHaveTextContent("Veilig voor automatische toelating");
    const first = within(conditions()).getAllByRole("listitem")[0]!;
    expect(first).toHaveClass(`ds-health__item--${tone}`);
    expect(first).toHaveTextContent(expected);
    expect(within(todo()).getAllByText(/Tdarr-pauze|transcodecache/).length).toBeGreaterThan(0);
  });
});

describe("overview running task", () => {
  function taskLive(type = "transcodegpu", file = "/media/one.mkv", progress: number | null = 42): LiveOperations {
    return { tdarr: {
      ...healthyTdarr,
      nodes: [gpuNode([{ id: "worker", file, type, stage: "Execute", progress, startedAt: null, eta: "0:12:00" }])],
      queue: [queueItem(1, { title: "Confirmed film", tdarrPath: "/media/one.mkv", sourcePath: "/source/one.mkv", artwork: { mediaId: 1, path: "/source/one.mkv", posterUrl: "/poster.jpg" }, status: "processing" })],
    } } as unknown as LiveOperations;
  }

  it("uses the unambiguous queue association for title and artwork, like Verwerking", () => {
    const callbacks = renderOverview({ live: taskLive() });
    expect(within(nowPlaying()).getByRole("heading", { name: "Confirmed film" })).toBeInTheDocument();
    expect(within(nowPlaying()).getByRole("img", { name: "Confirmed film" })).toHaveAttribute("src", expect.stringContaining("/api/artwork?"));
    expect(within(nowPlaying()).getByText("one.mkv")).toHaveAttribute("title", "/media/one.mkv");
    expect(screen.queryByText(/Taakkoppeling nog niet bevestigd/)).not.toBeInTheDocument();
    const step = within(within(nowPlaying()).getByRole("list", { name: "Voortgang" })).getByRole("listitem");
    expect(step).toHaveTextContent(/Definitieve encode · 42\s% bezig/);
    expect(within(nowPlaying()).getByText("Nu bezig · GPU node")).toBeInTheDocument();
    // Remaining time is known to be unstable (spec 8) and is not shown here.
    expect(nowPlaying()).not.toHaveTextContent(/Resterend/);
    fireEvent.click(within(nowPlaying()).getByRole("button", { name: "Bekijk verwerking" }));
    expect(callbacks.onOpenProcessing).toHaveBeenCalledOnce();
  });

  it("shows the node id instead of Tdarr's default placeholder name", () => {
    const placeholder = taskLive();
    renderOverview({ live: { tdarr: { ...placeholder.tdarr!, nodes: placeholder.tdarr!.nodes!.map((node) => ({ ...node, id: "tower-gpu", name: "Node Name" })) } } as unknown as LiveOperations });
    expect(within(nowPlaying()).getByText("Nu bezig · Tdarr-node tower-gpu")).toBeInTheDocument();
    expect(screen.queryByText(/Node Name/)).not.toBeInTheDocument();
  });

  it("keeps an unlinked worker separate from an unrelated queue title", () => {
    renderOverview({ live: taskLive("transcodegpu", "/other/two.mkv") });
    // No linked title: the short name from the file, the file itself small beside it.
    expect(within(nowPlaying()).getByRole("heading", { name: "two" })).toBeInTheDocument();
    expect(within(nowPlaying()).getByText("two.mkv")).toHaveAttribute("title", "/other/two.mkv");
    expect(within(nowPlaying()).queryByText("Confirmed film")).not.toBeInTheDocument();
    expect(within(nowPlaying()).queryByRole("img")).not.toBeInTheDocument();
    expect(within(nowPlaying()).getByText("Taakkoppeling nog niet bevestigd")).toBeInTheDocument();
  });

  it("does not say that nothing runs while a task is reported as processing without worker telemetry", () => {
    renderOverview({ live: { tdarr: { ...healthyTdarr, queue: [queueItem(1, { status: "processing" })], nodes: [gpuNode([])] } } as unknown as LiveOperations });
    expect(within(nowPlaying()).queryByText("Er loopt nu niets")).toBeNull();
    expect(within(nowPlaying()).getByRole("heading", { name: "Verwerking gemeld zonder workertelemetrie" })).toBeInTheDocument();
  });

  it("names the phase without a percentage when the worker reports no valid progress", () => {
    renderOverview({ live: taskLive("transcodegpu", "/media/one.mkv", 140) });
    const step = within(within(nowPlaying()).getByRole("list", { name: "Voortgang" })).getByRole("listitem");
    expect(step).toHaveTextContent("Definitieve encode bezig Deze fase meldt nog geen betrouwbaar percentage.");
    expect(step).not.toHaveTextContent("%");
  });

  it("does not advertise a healthcheck or untyped job as a conversion", () => {
    renderOverview({ live: taskLive("healthcheckgpu") });
    expect(within(nowPlaying()).queryByRole("list", { name: "Voortgang" })).toBeNull();
    expect(within(nowPlaying()).getByRole("heading", { name: "Geen actieve omzetting" })).toBeInTheDocument();
    cleanup();
    renderOverview({ live: taskLive("") });
    expect(within(nowPlaying()).queryByRole("list", { name: "Voortgang" })).toBeNull();
    expect(within(nowPlaying()).getByRole("heading", { name: "Lopende taak nog niet bevestigd" })).toBeInTheDocument();
    expect(within(nowPlaying()).getByText("Actieve jobtypes nog niet bevestigd")).toBeInTheDocument();
  });
});

describe("overview Te doen", () => {
  const failedQueueItem = (id: number, reasonCode: string) => queueItem(id, { status: "failed", error: "Mislukt", failureCause: { reasonCode, summary: `Oorzaak ${reasonCode}`, detail: null, action: `Actie ${reasonCode}` } });
  const problem = (id: string, reasonCode = "encoder") => ({ jobId: id, file: `/media/${id}.mkv`, title: id, libraryId: null, nodeName: null, status: "error", startedAt: null, completedAt: null, durationSeconds: null, reasonCode, summary: `Fout ${reasonCode}`, technicalDetail: null, action: "Controleer", reportAvailable: true });

  it("is the one action list: every source, most severe first, each line with a count and one button", () => {
    const busyLive = { tdarr: { ...healthyTdarr, problems: [problem("a"), problem("b")], queue: [failedQueueItem(1, "source-damaged")], nodes: [{ ...gpuNode([]), paused: true }] } } as unknown as LiveOperations;
    const shell = shellWith({ warnings: ["Radarr is temporarily unavailable."], operations: { webhooks: { recent: [], pending: 2, failed: 0 } } });
    const callbacks = renderOverview({ data: { ...data, summary: { ...data.summary, needsAttention: 12 } }, live: busyLive, shell, sourceProblemCount: 4 });
    expect(screen.getByRole("heading", { level: 2, name: "Te doen" })).toBeInTheDocument();
    const items = todoItems();
    expect(items.map((item) => item.querySelector(".ov-todo__title")!.textContent)).toEqual([
      "Blokkeert: Tdarr-node staat gepauzeerd",
      "Blokkeert: Verwerking mislukt",
      "Aandacht: Nieuwe bron nodig",
      "Aandacht: Bronbeslissingen in Kwaliteit",
      "Aandacht: Bronnen vragen aandacht",
    ]);
    // Severity is an icon and a label, not colour alone.
    expect(items[0]!.querySelector(".ds-icon")).not.toBeNull();
    expect(items[0]).toHaveClass("ov-todo__item--danger");
    // The status sentence counts every line, also the one behind "Alles bekijken".
    expect(screen.getByText("6 vragen je aandacht.")).toHaveClass("ov-say__attention");
    // One button per line, a verb, named with the title and the count; every target is a navigation.
    for (const item of items) expect(within(item).getAllByRole("button")).toHaveLength(1);
    fireEvent.click(within(todo()).getByRole("button", { name: "Bekijken: Tdarr-node staat gepauzeerd" }));
    expect(callbacks.onOpenProcessing).toHaveBeenLastCalledWith("beheer");
    fireEvent.click(within(todo()).getByRole("button", { name: "Bekijken: Verwerking mislukt (2)" }));
    expect(callbacks.onOpenProcessing).toHaveBeenLastCalledWith("problemen");
    fireEvent.click(within(todo()).getByRole("button", { name: "Bekijken: Nieuwe bron nodig (4)" }));
    expect(callbacks.onOpenProcessing).toHaveBeenLastCalledWith("problemen");
    fireEvent.click(within(todo()).getByRole("button", { name: "Bekijken: Bronbeslissingen in Kwaliteit (12)" }));
    expect(callbacks.onOpenReview).toHaveBeenCalledOnce();
    // Six lines: five are shown, the rest behind "Alles bekijken".
    const more = within(todo()).getByRole("button", { name: "Alles bekijken (6)" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(more);
    expect(todoItems()).toHaveLength(6);
    fireEvent.click(within(todo()).getByRole("button", { name: "Bekijken: Bronevents wachten op verwerking (2)" }));
    expect(callbacks.onOpenSettings).toHaveBeenLastCalledWith("source-monitoring");
    expect(within(todo()).getByRole("button", { name: "Minder tonen" })).toHaveAttribute("aria-expanded", "true");
  });

  it("names a blocker once, even when the conditions line shows it too", () => {
    const pausedLive = { tdarr: { ...healthyTdarr, nodes: [{ ...gpuNode([]), name: "RTX 4080 Super", paused: true }] } } as unknown as LiveOperations;
    renderOverview({ data: { ...data, summary: { ...data.summary, states: { ...states, "ready-to-encode": 4 } } }, live: pausedLive });
    expect(todoItems().filter((item) => /gepauzeerd/.test(item.textContent ?? ""))).toHaveLength(1);
    expect(within(conditions()).getByText("Worker: Tdarr-node is gepauzeerd").closest("li")).toHaveClass("ds-health__item--danger");
    expect(within(pipeline()).getByRole("link", { name: /Klaar\s*4\s*Tdarr-node is gepauzeerd/ })).toBeInTheDocument();
  });

  it("counts a failed job with a source cause only as a file that needs a new source", () => {
    const sourceLive = { tdarr: { ...healthyTdarr, queue: [failedQueueItem(1, "source-damaged"), failedQueueItem(2, "source-irregular")] } } as unknown as LiveOperations;
    renderOverview({ live: sourceLive, sourceProblemCount: 2 });
    expect(todoItems()).toHaveLength(1);
    expect(todoItems()[0]).toHaveTextContent("Nieuwe bron nodig2Bekijken");
  });

  it("says onbekend, never 0, when the list of source problems could not be read", () => {
    renderOverview({ sourceProblemCount: null });
    expect(todoItems()[0]).toHaveTextContent("Bronproblemen niet bevestigdonbekend");
    expect(within(todo()).getByRole("button", { name: "Bekijken: Bronproblemen niet bevestigd (onbekend)" })).toBeInTheDocument();
    expect(within(todo()).queryByText("0")).toBeNull();
  });

  it("surfaces reporting and storage blockers as lines and in the attention count", () => {
    const callbacks = renderOverview({ live });
    expect(within(todo()).getByText("Kwaliteitsrapportage niet gereed")).toBeInTheDocument();
    expect(within(todo()).getByText("Veilige opslagbuffer ontbreekt")).toBeInTheDocument();
    expect(screen.getByText("2 vragen je aandacht.")).toHaveClass("ov-say__attention");
    fireEvent.click(within(todoItems()[0]!).getByRole("button"));
    expect(callbacks.onOpenProcessing).toHaveBeenCalledWith("problemen");
  });

  it("says once and calmly that nothing asks for attention, never an empty box", () => {
    renderOverview({ sourceProblemCount: 0 });
    expect(within(todo()).getByText("Niets vraagt je aandacht.")).toBeInTheDocument();
    expect(within(todo()).queryByRole("list")).toBeNull();
    expect(sentence()).not.toHaveTextContent(/je aandacht/);
  });

  it("adds no action that changes anything: every button in Te doen only navigates", () => {
    renderOverview({ live, data: { ...data, summary: { ...data.summary, needsAttention: 3 } } });
    const labels = within(todo()).getAllByRole("button").map((button) => button.textContent);
    expect(new Set(labels)).toEqual(new Set(["Bekijken"]));
    expect(screen.queryByRole("button", { name: /Hervat|Start|Pauzeer|Verwijder|Opnieuw aanbieden|Vervang/ })).toBeNull();
  });

  it("opens a pipeline stage in place on a plain click but leaves modified clicks to the browser", () => {
    const callbacks = renderOverview({ live: { tdarr: { ...healthyTdarr, nodes: [gpuNode([])] } } as unknown as LiveOperations });
    const link = within(pipeline()).getAllByRole("link")[0]!;
    fireEvent.click(link, { ctrlKey: true });
    expect(callbacks.onOpenLibrary).not.toHaveBeenCalled();
    fireEvent.click(link);
    expect(callbacks.onOpenLibrary).toHaveBeenCalledOnce();
  });
});

describe("overview recent imports and queue", () => {
  const imports = Array.from({ length: 9 }, (_, index) => ({
    id: index, title: `Import ${index}`, secondaryTitle: index === 0 ? "S01E06" : undefined, source: "radarr", mediaType: "movie", status: "non-av1", posterUrl: null,
    lastImportedAt: "2026-10-11T00:00:00Z",
    importPipeline: index === 1 ? undefined : { stage: "admitted", label: "Aangeboden", reason: "Start op een worker is nog niet bewezen.", receipt: "unknown", evidenceAt: "2026-10-11T01:00:00Z", reportItemId: index === 2 ? null : `report-${index}` },
  }));

  it("shows the seven most recent imports as posters with their second line and proven step", () => {
    const callbacks = renderOverview({ shell: shellWith({ recentImports: imports }) });
    const shelf = screen.getByRole("region", { name: "Net binnen" });
    const buttons = within(within(shelf).getByRole("list")).getAllByRole("button");
    expect(buttons).toHaveLength(7);
    expect(buttons[0]!.querySelector(".ov-shelf__name")).toHaveTextContent(/^Import 0$/);
    expect(buttons[0]!.querySelector(".ov-shelf__name + .ov-shelf__state")).toHaveTextContent(/^S01E06 · Aangeboden$/);
    // The title line is the one place for the title: the poster next to it is decoration, with or without artwork.
    for (const button of buttons.slice(0, 2)) {
      expect(button.querySelector(".ds-poster")).not.toHaveTextContent(/Import/);
      expect(button.querySelector(".ds-poster img")?.getAttribute("alt") ?? "").toBe("");
    }
    expect(buttons[0]).toHaveAccessibleName(/^Import 0 ?S01E06 · Aangeboden ?Start op een worker is nog niet bewezen\.$/);
    // The reason that was under "Meer details" is a visible line; the tooltip repeats it in full.
    expect(buttons[0]!.querySelector(".ov-shelf__note")).toHaveTextContent("Start op een worker is nog niet bewezen.");
    expect(buttons[0]).toHaveAttribute("title", "Import 0 · S01E06 · Aangeboden · Start op een worker is nog niet bewezen.");
    // No lifecycle evidence: the existing unknown wording, never an invented step.
    expect(buttons[1]!.querySelector(".ov-shelf__state")).toHaveTextContent(/^Bewijs onbekend$/);
    expect(buttons[1]).toHaveAttribute("title", "Import 1 · Bewijs onbekend");
    fireEvent.click(buttons[0]!);
    expect(callbacks.onOpenItem).toHaveBeenCalledWith("report-0");
    fireEvent.click(buttons[2]!);
    expect(callbacks.onOpenHistory).toHaveBeenCalledOnce();
    // The older imports stay on this screen (they were under "Meer details"), behind one button.
    fireEvent.click(within(shelf).getByRole("button", { name: "Alle 9 tonen" }));
    expect(within(within(shelf).getByRole("list")).getAllByRole("button")).toHaveLength(9);
  });

  it("groups the episodes of one series into one poster with the range, the worst status, and opens the series", () => {
    const episode = (id: number, code: string, label: string, stage = "analyzed") => ({
      id, title: "The Walking Dead", secondaryTitle: code, seriesExternalId: "1234", source: "sonarr", mediaType: "episode", status: "non-av1", posterUrl: "/twd.jpg",
      lastImportedAt: "2026-11-19T00:00:00Z",
      importPipeline: { stage, label, reason: "Bron geschikt.", receipt: "unknown", evidenceAt: null, reportItemId: `twd-${id}` },
    });
    const film = { ...imports[3]!, id: 99, title: "Dune", secondaryTitle: "2024" };
    // The newest episode is checked; an older one needs a source decision: the group must not look done.
    const series = [20, 19, 18, 17, 16, 15].map((number) => episode(number, `S03E${number}`, number === 20 ? "Gecontroleerd" : number === 17 ? "Bronbeslissing nodig" : "Geanalyseerd", number === 20 ? "checked" : "analyzed"));
    const callbacks = renderOverview({ shell: shellWith({ recentImports: [series[0], series[1], film, ...series.slice(2)] }) });
    const shelf = screen.getByRole("region", { name: "Net binnen" });
    const buttons = within(within(shelf).getByRole("list")).getAllByRole("button");
    expect(buttons).toHaveLength(2);
    // One poster for the series, at the place of its latest import; the film stays single.
    expect(buttons[0]!.querySelectorAll(".ds-poster")).toHaveLength(1);
    expect(buttons[0]!.querySelector(".ov-shelf__state")).toHaveTextContent(/^S03E15–E20 · 1 vraagt aandacht$/);
    // The latest episode is a visible second line, not only a tooltip.
    expect(buttons[0]!.querySelector(".ov-shelf__note")).toHaveTextContent(/^laatste S03E20$/);
    expect(buttons[1]!.querySelector(".ov-shelf__state")).toHaveTextContent(/^2024 · Aangeboden$/);
    expect(buttons[1]!.querySelector(".ov-shelf__note")).toHaveTextContent("Start op een worker is nog niet bewezen.");
    // A group opens the series in Bibliotheek, a single import its dossier.
    fireEvent.click(buttons[0]!);
    expect(callbacks.onOpenSeries).toHaveBeenCalledWith("series:v1:sonarr:default:1234", "The Walking Dead");
    expect(callbacks.onOpenItem).not.toHaveBeenCalled();
    fireEvent.click(buttons[1]!);
    expect(callbacks.onOpenItem).toHaveBeenCalledWith("report-3");
    expect(within(shelf).getByRole("button", { name: "Geschiedenis" })).toBeInTheDocument();
  });

  it("explains an empty import snapshot and points at the receipts in Instellingen", () => {
    const receipt = { id: 77, source: "radarr", eventType: "Download", externalId: "123", mediaTitle: "Just received", mediaPath: "/incoming/new.mkv", status: "pending", receivedAt: "2026-10-18T00:00:00Z", processedAt: null, processingDurationMs: null };
    const callbacks = renderOverview({ shell: shellWith({ operations: { webhooks: { recent: [receipt, { ...receipt, id: 78, eventType: "Test" }] } } }) });
    const shelf = screen.getByRole("region", { name: "Net binnen" });
    expect(within(shelf).getByText("Geen recente imports in deze momentopname")).toBeInTheDocument();
    fireEvent.click(within(shelf).getByRole("button", { name: "1 ontvangstbewijs in Instellingen" }));
    expect(callbacks.onOpenSettings).toHaveBeenCalledWith("source-monitoring");
  });

  it("lists the first three waiting tasks without inventing a position", () => {
    const queue = [queueItem(1, { status: "processing" }), queueItem(2), queueItem(3, { sourceCodec: "hevc" }), queueItem(4), queueItem(5)];
    const callbacks = renderOverview({ live: { tdarr: { ...healthyTdarr, queue, nodes: [gpuNode([])] } } as unknown as LiveOperations });
    const next = screen.getByRole("region", { name: "Straks" });
    const rows = within(next).getAllByRole("row").slice(1);
    expect(rows.map((row) => row.querySelector(".ov-next__name")!.textContent)).toEqual(["Wachtende film 2", "Wachtende film 3", "Wachtende film 4"]);
    expect(rows[0]).toHaveTextContent("H.264/AVC-prioriteit");
    expect(rows[1]).toHaveTextContent("HEVC-besparingskans");
    expect(rows[0]).toHaveTextContent("5 min");
    expect(within(next).getByText("Volgorde zoals gemeld; Tdarr bevestigt geen startpositie.")).toBeInTheDocument();
    fireEvent.click(within(next).getByRole("button", { name: "Wachtrij (4)" }));
    expect(callbacks.onOpenProcessing).toHaveBeenCalledOnce();
  });

  it("does not call the queue empty while items are being handed over or have an unknown state", () => {
    const { unmount } = render(<OverviewWorkspace {...({ data, live: { tdarr: { ...healthyTdarr, queue: [queueItem(1, { status: "unknown" })], nodes: [gpuNode([])] } }, onOpenHistory: vi.fn(), onOpenPriority: vi.fn(), onOpenProcessing: vi.fn(), onOpenReview: vi.fn() } as unknown as Parameters<typeof OverviewWorkspace>[0])} />);
    let next = screen.getByRole("region", { name: "Straks" });
    expect(within(next).queryByText("Wachtrij is leeg")).toBeNull();
    expect(within(next).getByText("Wachtrij niet volledig bevestigd")).toBeInTheDocument();
    unmount();

    render(<OverviewWorkspace {...({ data, live: { tdarr: { ...healthyTdarr, queue: [queueItem(1, { status: "submitted" })], nodes: [gpuNode([])] } }, onOpenHistory: vi.fn(), onOpenPriority: vi.fn(), onOpenProcessing: vi.fn(), onOpenReview: vi.fn() } as unknown as Parameters<typeof OverviewWorkspace>[0])} />);
    next = screen.getByRole("region", { name: "Straks" });
    expect(within(next).queryByText("Wachtrij is leeg")).toBeNull();
    expect(within(next).getByText("Overdracht naar Tdarr bezig")).toBeInTheDocument();
    expect(within(next).getByText("1 taak is aangeboden en wacht op bevestiging; er wacht nog geen taak op een worker.")).toBeInTheDocument();
  });

  it("distinguishes an empty queue from an unknown one", () => {
    renderOverview({ live: { tdarr: { ...healthyTdarr, nodes: [gpuNode([])] } } as unknown as LiveOperations });
    const next = screen.getByRole("region", { name: "Straks" });
    expect(within(next).getByText("Wachtrij is leeg")).toBeInTheDocument();
    expect(within(next).queryByText("Wachtrij onbekend")).toBeNull();
    expect(within(next).queryByRole("table")).toBeNull();
  });
});

describe("overview without Meer details", () => {
  it("has no Meer details: savings, lifecycle, buffer and receipts live on their own screens", () => {
    const savingsLive = { tdarr: { ...healthyTdarr, nodes: [gpuNode([])], automation: { ...healthyTdarr.automation, active: 1, forecast: {
      averageEncodeSeconds: 1200, completed24h: 143, retained: 4, completed: 20, verifiedConversions: 5,
      sourceBytes: 4_000_000_000, outputBytes: 1_000_000_000, savedBytes: 3_000_000_000, savingPercent: 75, estimatedDrainSeconds: 2400,
    } } } } as unknown as LiveOperations;
    const callbacks = renderOverview({ live: savingsLive, shell: shellWith({ conversionInsights: { topCandidate: { id: 1, title: "Grote film" } } }) });
    expect(screen.queryByText("Meer details")).toBeNull();
    expect(document.querySelector("details.ov-more")).toBeNull();
    for (const gone of ["Geverifieerde totale besparing", "Van import naar bewijs", "Grootste codeckans", "Verwerkingsbuffer", "Recente imports"]) {
      expect(screen.queryByRole("heading", { name: gone })).toBeNull();
    }
    expect(screen.queryByText("3 GB")).toBeNull();
    // The largest codec chance is the first row of Bibliotheek "Grootste besparing" (/priorities).
    fireEvent.click(within(screen.getByRole("region", { name: "Straks" })).getByRole("button", { name: "Grootste besparing" }));
    expect(callbacks.onOpenPriority).toHaveBeenCalledOnce();
    // The buffer occupancy stays on the pipeline stage.
    expect(within(pipeline()).getByRole("link", { name: /Bezig\s*0\s*1 van 3 toegelaten/ })).toBeInTheDocument();
  });

  it("collapses the running task to one line when nothing runs, so Te doen leads", () => {
    renderOverview();
    const idle = nowPlaying();
    expect(idle).toHaveClass("ov-idle");
    expect(idle.querySelector(".ds-poster, [aria-label='Voortgang']")).toBeNull();
    // Te doen comes before Straks and Net binnen.
    const order = ["Te doen", "Straks", "Net binnen"].map((name) => screen.getByRole("region", { name }));
    expect(order[0]!.compareDocumentPosition(order[1]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(order[1]!.compareDocumentPosition(order[2]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Every section opens with the one section header primitive.
    for (const region of order) expect(region.querySelector(":scope > .ds-section-header")).not.toBeNull();
  });

  it("keeps a storage blocker visible in Te doen and in the conditions", () => {
    const constrainedLive = { tdarr: { ...healthyTdarr, automation: {
      ...healthyTdarr.automation, status: "attention" as const, lastError: "Onvoldoende vrije opslag.",
      storage: { availableBytes: 500_000_000_000, totalBytes: 4_000_000_000_000, minimumFreeBytes: 536_870_912_000, reservedForBatchBytes: 0, safe: false },
    } } } as unknown as LiveOperations;
    renderOverview({ live: constrainedLive });
    const line = todoItems().find((item) => item.textContent?.includes("Veilige opslagbuffer ontbreekt"))!;
    expect(line.querySelector(".ov-todo__detail")).toHaveTextContent(/500 GB vrij; vereist: 500 GiB vloer \(536,9 GB\)/);
    expect(within(conditions()).getByText("Opslag: Vrije ruimte of batchreserve is onvoldoende").closest("li")).toHaveClass("ds-health__item--danger");
  });
});

describe("overview loading", () => {
  it("shows skeletons in the final layout while the snapshot loads", () => {
    renderOverview({ data: null });
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("Status wordt geladen");
    expect(document.querySelector(".ov")).toHaveAttribute("aria-busy", "true");
    expect(document.querySelectorAll(".ov-duo")).toHaveLength(2);
    expect(screen.queryByRole("region")).toBeNull();
    expect(screen.queryByText("Meer details")).toBeNull();
  });

  it("creates no live region outside loading, so polling announces nothing", () => {
    renderOverview({ live });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.querySelector(".ov [aria-live]")).toBeNull();
  });
});

describe("overview load failure", () => {
  const noop = { onOpenHistory: vi.fn(), onOpenPriority: vi.fn(), onOpenProcessing: vi.fn(), onOpenReview: vi.fn() };

  it("replaces the endless skeleton with the error and a retry when nothing could be loaded", () => {
    const onRetry = vi.fn();
    render(<OverviewWorkspace {...noop} data={null} error="Server niet bereikbaar. Controleer je verbinding." onRetry={onRetry} />);
    expect(screen.queryByText("Status wordt geladen")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Server niet bereikbaar. Controleer je verbinding.");
    fireEvent.click(screen.getByRole("button", { name: "Opnieuw proberen" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("keeps the last good overview and says once that it may be outdated", () => {
    render(<OverviewWorkspace {...noop} data={data} error="Server niet bereikbaar." onRetry={vi.fn()} />);
    expect(document.querySelector(".ov-say")).not.toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Server niet bereikbaar. De laatst geladen gegevens blijven zichtbaar.");
    expect(screen.getByRole("button", { name: "Opnieuw proberen" })).toBeInTheDocument();
  });

  it("keeps the error view while a retry runs, with a busy button instead of a skeleton", () => {
    const { rerender } = render(<OverviewWorkspace {...noop} data={null} error="Server niet bereikbaar." onRetry={vi.fn()} retrying />);
    expect(screen.queryByText("Status wordt geladen")).not.toBeInTheDocument();
    const busy = screen.getByRole("button", { name: "Opnieuw proberen…" });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute("aria-busy", "true");
    // Even when the hook clears the error at the start of the retry, the last error stays until there is an answer.
    rerender(<OverviewWorkspace {...noop} data={null} error={null} onRetry={vi.fn()} retrying />);
    expect(screen.queryByText("Status wordt geladen")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Server niet bereikbaar.");
    rerender(<OverviewWorkspace {...noop} data={data} error={null} onRetry={vi.fn()} retrying={false} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("still shows the skeleton while the first load is pending without an error", () => {
    render(<OverviewWorkspace {...noop} data={null} />);
    expect(screen.getByText("Status wordt geladen")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("review of slice 5", () => {
  it("never hides a blocking line behind Alles bekijken", () => {
    const alerts = ["a", "b", "c"].map((id) => ({ id: `blocker-${id}`, severity: "critical", title: `Blokkade ${id}`, message: `Melding ${id}`, action: "Controleer" }));
    const problems = [{ jobId: "p", file: "/media/p.mkv", title: "p", libraryId: null, nodeName: null, status: "error", startedAt: null, completedAt: null, durationSeconds: null, reasonCode: "encoder", summary: "Encoder faalde", technicalDetail: null, action: "Controleer", reportAvailable: true }];
    renderOverview({ data: { ...data, summary: { ...data.summary, needsAttention: 2 } }, live: { tdarr: { ...tdarr, globalPause: freshPause(), alerts, problems } } as unknown as LiveOperations, sourceProblemCount: 0 });
    const items = todoItems();
    // Six blocking lines (reporting, storage, three backend alerts, failed conversions): all visible, the cap of five
    // applies to the rest only.
    expect(items.filter((item) => item.classList.contains("ov-todo__item--danger"))).toHaveLength(6);
    expect(items).toHaveLength(6);
    expect(within(todo()).getByRole("button", { name: "Alles bekijken (7)" })).toBeInTheDocument();
  });

  it("shows a downed Unraid data disk in the conditions and as a blocking line that is never capped", () => {
    const arrayState = { known: true, dataHealthy: false, problems: [{ slot: 7, disk: "disk7", status: "DISK_DSBL" }] };
    const alerts = ["a", "b", "c", "d", "e"].map((id) => ({ id: `blocker-${id}`, severity: "critical", title: `Blokkade ${id}`, message: `Melding ${id}`, action: "Controleer" }));
    const callbacks = renderOverview({ live: { tdarr: { ...healthyTdarr, nodes: [gpuNode([])], arrayState, alerts } } as unknown as LiveOperations, sourceProblemCount: 0, shell: shellWith({ warnings: ["Radarr onbereikbaar"] }) });
    const health = within(conditions()).getByText("Array niet volledig: disk7 uitgeschakeld; nieuwe taken wachten tot alle dataschijven in orde zijn").closest("li")!;
    expect(health).toHaveClass("ds-health__item--danger");
    const line = todoItems().find((item) => item.textContent?.includes("Array niet volledig"))!;
    expect(line).toHaveClass("ov-todo__item--danger");
    expect(line.querySelector(".ov-todo__detail")).toHaveTextContent("disk7 uitgeschakeld");
    expect(todoItems().filter((item) => item.classList.contains("ov-todo__item--danger"))).toHaveLength(6);
    fireEvent.click(within(line).getByRole("button", { name: "Bekijken: Array niet volledig (1)" }));
    expect(callbacks.onOpenProcessing).toHaveBeenLastCalledWith("problemen");
  });

  it("names the array as the blocker in the Klaar stage while a data disk is down", () => {
    const arrayState = { known: true, dataHealthy: false, problems: [{ slot: 7, disk: "disk7", status: "DISK_DSBL" }] };
    renderOverview({ live: { tdarr: { ...healthyTdarr, nodes: [gpuNode([])], arrayState } } as unknown as LiveOperations, sourceProblemCount: 0 });
    expect(within(pipeline()).getByRole("link", { name: /Klaar[\s\S]*Wacht op een volledige array/ })).toBeInTheDocument();
  });

  it("shows a healthy array as a met condition and nothing when the array is unknown", () => {
    renderOverview({ live: { tdarr: { ...healthyTdarr, nodes: [gpuNode([])], arrayState: { known: true, dataHealthy: true, problems: [] } } } as unknown as LiveOperations, sourceProblemCount: 0 });
    expect(screen.queryByText(/Array niet/)).not.toBeInTheDocument();
    cleanup();
    renderOverview({ live: { tdarr: { ...healthyTdarr, nodes: [gpuNode([])], arrayState: { known: false, dataHealthy: true, problems: [] } } } as unknown as LiveOperations, sourceProblemCount: 0 });
    expect(screen.queryByText(/Array|dataschijven/)).not.toBeInTheDocument();
  });

  it("shows the message of a blocking line as a visible second line", () => {
    const unreachableLive = { tdarr: { ...tdarr, reachable: false, error: "Connector time-out" } } as unknown as LiveOperations;
    renderOverview({ live: unreachableLive });
    const item = todoItems().find((line) => line.textContent?.includes("Tdarr niet bereikbaar"))!;
    expect(item.querySelector(".ov-todo__detail")).toHaveTextContent("Connector time-out");
  });

  it("names an unlinked running task by its short title, never the raw file name, and keeps the file small", () => {
    const file = "/media/Black Lightning - S03E08 - The Book of Resistance - Chapter Three - Bluray-1080p Remux AVC DTS-HD MA 5.1.mkv";
    renderOverview({ live: { tdarr: { ...healthyTdarr, nodes: [gpuNode([{ id: "w", file, type: "transcodegpu", stage: "Execute", progress: 10, startedAt: null }])] } } as unknown as LiveOperations });
    expect(within(nowPlaying()).getByRole("heading", { name: "Black Lightning · S03E08" })).toBeInTheDocument();
    expect(within(nowPlaying()).getByText("The Book of Resistance - Chapter Three")).toBeInTheDocument();
    const fileLine = within(nowPlaying()).getByText(file.split("/").pop()!);
    expect(fileLine).toHaveClass("ov-now__file");
    expect(fileLine).toHaveAttribute("title", file);
    // The empty poster is a quiet glyph, not the file name again.
    expect(nowPlaying().querySelector(".ds-poster")).not.toHaveTextContent(/Black Lightning/);
  });
});
