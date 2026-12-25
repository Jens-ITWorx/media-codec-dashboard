import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverviewWorkspace, type OverviewWorkspaceProps } from "../components/OverviewWorkspace";
import type { CandidatePreview } from "../hooks/useCandidates";
import { getOverviewIdle, type OverviewStatusKind } from "../lib/overviewPresentation";
import type { TodoItem } from "../lib/overviewTodo";
import { getSystemSignal, type Freshness, type SignalEvent } from "../lib/systemSignal";
import type { DashboardShellSnapshot, LedgerItem, LiveOperations, QualityControlWorkspace, TdarrWorkspace } from "../lib/types";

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

function ledgerItem(mediaId: number, overrides: Partial<LedgerItem> = {}): LedgerItem {
  return {
    mediaId, title: `Klaar ${mediaId}`, secondaryTitle: null, path: `/media/klaar-${mediaId}.mkv`, currentCodec: "av1", sizeBytes: 20e9,
    posterUrl: null, origin: "pipeline", outcome: "converted", sourceCodec: "h264", outputCodec: "av1",
    sourceSizeBytes: 40e9, outputSizeBytes: 20e9, savingPercent: 50, completedAt: "2026-12-14T10:00:00Z", reason: "Omgezet",
    ...overrides,
  } as LedgerItem;
}

const candidates: CandidatePreview = {
  checkedAt: "2026-12-14T10:00:00Z", totalEligible: 40, excludedUncertain: 0,
  items: [{ mediaId: 90, title: "Kandidaat", codec: "h264", sourceTier: "BluRay", sizeBytes: 25e9, rank: 1, reason: "Grootste verwachte winst." }],
};

type Callbacks = { onOpenDossier: (title: string) => void; onOpenHistory: () => void; onOpenItem: (id: string) => void; onOpenProcessing: (tab?: string) => void; onOpenReview: () => void; onOpenSeries: (seriesId: string, title: string) => void; onOpenSettings: (section?: string) => void; onRetryLedger: () => void };
type Options = Partial<Callbacks> & {
  candidates?: CandidatePreview | null; candidatesUnknown?: boolean; data?: QualityControlWorkspace | null; event?: SignalEvent | null; freshness?: Freshness; ledger?: LedgerItem[] | null; ledgerFailed?: boolean; ledgerSummary?: OverviewWorkspaceProps["ledgerSummary"]; libraryCoverage?: OverviewWorkspaceProps["libraryCoverage"];
  live?: LiveOperations | null; shell?: DashboardShellSnapshot; sourceProblemCount?: number | null; statusKind?: OverviewStatusKind; tdarrStale?: boolean; todo?: TodoItem[];
};

function props(options: Options = {}): OverviewWorkspaceProps & Callbacks {
  return {
    onOpenDossier: options.onOpenDossier ?? vi.fn(),
    onOpenHistory: options.onOpenHistory ?? vi.fn(),
    onOpenItem: options.onOpenItem ?? vi.fn(),
    onOpenProcessing: options.onOpenProcessing ?? vi.fn(),
    onOpenReview: options.onOpenReview ?? vi.fn(),
    onOpenSeries: options.onOpenSeries ?? vi.fn(),
    onOpenSettings: options.onOpenSettings ?? vi.fn(),
    onRetryLedger: options.onRetryLedger ?? vi.fn(),
    candidates: options.candidates, candidatesUnknown: options.candidatesUnknown, data: options.data === undefined ? data : options.data, event: options.event, freshness: options.freshness, ledger: options.ledger,
    ledgerFailed: options.ledgerFailed, ledgerSummary: options.ledgerSummary, libraryCoverage: options.libraryCoverage, live: options.live === undefined ? readyLive : options.live, shell: options.shell, sourceProblemCount: options.sourceProblemCount,
    statusKind: options.statusKind, tdarrStale: options.tdarrStale, todo: options.todo,
  };
}

function renderOverview(options: Options = {}) {
  const all = props(options);
  const view = render(<OverviewWorkspace {...all} />);
  return Object.assign(all, { rerender: (next: Options) => view.rerender(<OverviewWorkspace {...props({ ...options, ...next })} />) });
}

const sentence = () => document.querySelector<HTMLElement>(".ov-sentence")!;
const heading = () => screen.getByRole("heading", { level: 1 });
const lead = () => document.querySelector<HTMLElement>(".ov-lead__text")!;
const shelf = () => screen.getByRole("group", { name: "Klaar, nu bezig, hierna" });
const spines = () => within(shelf()).queryAllByRole("button", { pressed: false }).concat(within(shelf()).queryAllByRole("button", { pressed: true }));
const spine = (name: RegExp) => within(shelf()).getByRole("button", { name });
const caption = () => document.querySelector<HTMLElement>(".ov-caption")!;
const todo = () => screen.getByRole("region", { name: "Voor jou" });
const todoItems = () => within(within(todo()).getByRole("list", { name: "Wat je aandacht vraagt" })).getAllByRole("listitem");

afterEach(cleanup);

describe("overview status sentence", () => {
  it("keeps the operating status separate from a large quality backlog, which is one line in Voor jou", () => {
    renderOverview({ data: { ...data, summary: { ...data.summary, needsAttention: 6787, states: { ...states, "source-review": 6787 } } } });
    // The lead is operating status: a backlog of source decisions does not make it "Aandacht nodig".
    expect(screen.getByText("Automatische verwerking actief.")).toBeInTheDocument();
    // The attention part counts the lines of Voor jou: one line, however large the backlog.
    expect(sentence()).toHaveTextContent("Automatische verwerking actief. Wachtrij leeg. 1 vraagt je aandacht.");
    expect(todoItems()).toHaveLength(1);
    expect(todoItems()[0]).toHaveTextContent("Bronbeslissingen in Kwaliteit6.787");
    fireEvent.click(within(sentence()).getByRole("button", { name: /1 vraagt je aandacht/ }));
    expect(todo()).toHaveFocus();
  });

  it("says what runs and what waits, and ends there when nothing needs attention", () => {
    const busyLive = { tdarr: { ...healthyTdarr, queue: [queueItem(1), queueItem(2)], nodes: [gpuNode([{ id: "w", file: "/elsewhere/x.mkv", type: "transcodegpu", stage: "Execute", progress: 10, startedAt: null }])] } } as unknown as LiveOperations;
    renderOverview({ live: busyLive });
    expect(sentence()).toHaveTextContent("Verwerking loopt. 1 bezig, 2 in wachtrij.");
    expect(sentence().querySelector(".ov-sentence__attention")).toBeNull();
  });

  it("does not present a zero queue as known when live Tdarr state is absent", () => {
    renderOverview({ live: null, shell: undefined });
    expect(sentence()).toHaveTextContent("Verwerkingsstatus nog niet bevestigd.");
    expect(sentence()).not.toHaveTextContent(/in wachtrij|bezig/);
    expect(heading()).toHaveTextContent("Lopende taak nog niet bevestigd");
    expect(screen.queryByText("Er loopt nu niets")).toBeNull();
    expect(caption()).toHaveTextContent("Hierna: volgorde onbekend");
    expect(within(todo()).getByText("Tdarr-status onbekend")).toBeInTheDocument();
    // Recent imports are not confirmed either: unknown, never "none".
    expect(within(screen.getByRole("region", { name: "Net binnen" })).getByText("onbekend")).toBeInTheDocument();
    expect(screen.queryByText("Geen recente imports")).not.toBeInTheDocument();
  });

  it("does not present an unreachable Tdarr queue as empty", () => {
    const unreachableLive = { tdarr: { ...tdarr, reachable: false, error: "Connector time-out" } } as unknown as LiveOperations;
    renderOverview({ live: unreachableLive });
    expect(sentence()).toHaveTextContent("Actuele verwerking onbekend.");
    expect(sentence()).not.toHaveTextContent(/in wachtrij|bezig/);
    expect(heading()).toHaveTextContent("Tdarr antwoordt niet");
    expect(within(todo()).getByText("Tdarr niet bereikbaar")).toBeInTheDocument();
    // A blocking line says its message on a visible second line.
    expect(within(todo()).getByText("Connector time-out")).toHaveClass("ov-todo__detail");
    expect(caption()).not.toHaveTextContent(/^Hierna$/);
  });

  it("keeps the newest proven conversion in the idle hero, with the processing line of the last hour (Hybride v3)", () => {
    const onOpenDossier = vi.fn();
    const samples = Array.from({ length: 8 }, (_, index) => ({ at: new Date(Date.parse("2026-12-19T10:00:00Z") + index * 60_000).toISOString(), encoder: 20 + index * 5, gpu: 30, fps: null, active: 0 }));
    const idleLive = { tdarr: { ...healthyTdarr, nodes: [gpuNode([])], history: { windowMinutes: 60, samples } } } as unknown as LiveOperations;
    renderOverview({ live: idleLive, ledger: [ledgerItem(1, { title: "Ghosts (US)", secondaryTitle: "S06E04", sourceCodec: "hevc" }), ledgerItem(2)], onOpenDossier });
    expect(heading()).toHaveTextContent("Er loopt nu niets");
    const last = document.querySelector<HTMLElement>(".ov-last")!;
    expect(last).toHaveTextContent("Laatst omgezet: Ghosts (US) · S06E04");
    expect(last).toHaveTextContent("HEVC → AV1");
    expect(last).toHaveTextContent("−50%");
    expect(last.querySelector("svg.ds-spark title")).toHaveTextContent("GPU-encoder, afgelopen 7 min · nu 55 %");
    fireEvent.click(within(last).getByRole("button", { name: "Ghosts (US) · S06E04" }));
    expect(onOpenDossier).toHaveBeenCalledWith("Ghosts (US)");
  });

  it("names a switched-off automation and gives it as the reason nothing runs", () => {
    const offLive = { tdarr: { ...healthyTdarr, nodes: [gpuNode([])], automation: { ...healthyTdarr.automation, enabled: false } } } as unknown as LiveOperations;
    renderOverview({ live: offLive });
    expect(sentence()).toHaveTextContent("Automatische verwerking uit. Wachtrij leeg.");
    expect(heading()).toHaveTextContent("Er loopt nu niets");
    expect(lead()).toHaveTextContent("Automatische verwerking uit");
  });
});

describe("overview heading and refresh", () => {
  it("has exactly one h1 and keeps Vernieuwen as a quiet second action", () => {
    const onRefresh = vi.fn();
    const { rerender } = render(<OverviewWorkspace {...props()} onRefresh={onRefresh} />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Vernieuwen" }));
    expect(onRefresh).toHaveBeenCalledOnce();
    rerender(<OverviewWorkspace {...props()} onRefresh={onRefresh} refreshing />);
    expect(screen.getByRole("button", { name: "Vernieuwen…" })).toBeDisabled();
  });
});

describe("overview layout", () => {
  it("puts the heading and Voor jou first, then finished, now and next on one shelf with the caption under it", () => {
    renderOverview({ ledger: [ledgerItem(1)], candidates });
    const order = [heading(), todo(), shelf(), caption()];
    for (let index = 1; index < order.length; index += 1) expect(order[index - 1]!.compareDocumentPosition(order[index]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(caption()).toHaveTextContent(/^Klaar.*Hierna$/);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole("heading", { level: 2 }).map((node) => node.textContent)).toEqual(["Voor jou", "De plank", "Net binnen"]);
    expect(screen.queryByRole("navigation", { name: "Pijplijn" })).toBeNull();
  });

  it("has no conditions line of its own: the gates live on Verwerking and a blocker stays in Voor jou", () => {
    renderOverview({ live });
    expect(screen.queryByRole("list", { name: "Voorwaarden" })).toBeNull();
    expect(within(todo()).getByText("Kwaliteitsrapportage niet gereed")).toBeInTheDocument();
  });

  it("shows a running Tdarr healthcheck separately from actual conversions", () => {
    const healthcheckLive = { tdarr: { ...healthyTdarr, nodes: [{ ...gpuNode([{ id: "check", type: "healthcheckgpu" }]), healthCheckWorkers: 1 }] } } as unknown as LiveOperations;
    renderOverview({ live: healthcheckLive });
    expect(heading()).toHaveTextContent("Geen actieve omzetting");
    expect(screen.queryByRole("button", { name: /^Nu bezig:/ })).toBeNull();
    expect(caption()).not.toHaveTextContent("Nu bezig");
  });

  it.each([
    { label: "manual", pause: { paused: true, reason: "manual" as const, checkedAt: new Date().toISOString(), stale: false, error: null } },
    { label: "cache", pause: { paused: true, reason: "cache" as const, checkedAt: new Date().toISOString(), stale: false, error: null } },
    { label: "unknown", pause: { paused: null, reason: null, checkedAt: new Date().toISOString(), stale: false, error: "Pauzestatus niet bevestigd" } },
    { label: "stale", pause: { paused: false, reason: null, checkedAt: new Date(Date.now() - 60_000).toISOString(), stale: false, error: null } },
  ])("keeps ready files out of green processing readiness when the global pause is $label", ({ pause }) => {
    const pausedLive = { tdarr: { ...healthyTdarr, globalPause: pause } } as unknown as LiveOperations;
    renderOverview({ data: { ...data, summary: { ...data.summary, states: { ...states, "ready-to-encode": 4 } } }, live: pausedLive });
    expect(document.body).not.toHaveTextContent("Veilig voor automatische toelating");
    expect(within(todo()).getAllByText(/Tdarr-pauze|transcodecache/).length).toBeGreaterThan(0);
  });
});

describe("overview running task", () => {
  function taskLive(type = "transcodegpu", file = "/media/one.mkv", progress: number | null = 42, stage = "Execute"): LiveOperations {
    return { tdarr: {
      ...healthyTdarr,
      nodes: [gpuNode([{ id: "worker", file, type, stage, progress, startedAt: null, eta: "0:12:00", sourceSizeBytes: 40e9, outputSizeBytes: 8.4e9 }])],
      queue: [queueItem(1, { title: "Confirmed film", tdarrPath: "/media/one.mkv", sourcePath: "/source/one.mkv", artwork: { mediaId: 1, path: "/source/one.mkv", posterUrl: "/poster.jpg" }, status: "processing" })],
    } } as unknown as LiveOperations;
  }

  it("makes the title the heading, names phase and percentage, and stripes the estimate of the final encode", () => {
    const callbacks = renderOverview({ live: taskLive(), ledger: [ledgerItem(7)] });
    expect(heading()).toHaveTextContent("Confirmed film");
    expect(lead()).toHaveTextContent("Definitieve encode: 42% klaar. De gestreepte maat is een schatting tot de controle slaagt.");
    // No remaining time: Tdarr does not deliver one reliably.
    expect(document.body).not.toHaveTextContent(/Resterend|0:12:00/);
    // The running spine stands right after the finished ones, on the same scale, striped as an estimate.
    const running = spine(/^Confirmed film, 40 GB, geschat 20 GB/);
    expect(running).toHaveClass("ds-spine--estimated");
    const names = spines().map((button) => button.getAttribute("aria-label"));
    expect(names.indexOf(running.getAttribute("aria-label"))).toBe(names.findIndex((name) => name?.startsWith("Klaar 7")) + 1);
    expect(caption()).toHaveTextContent("Nu bezig");
    // The poster lives in the Hero above (no duplicate poster on the shelf); the emerald Nu marker opens Verwerking.
    expect(document.querySelector(".ov-lead__poster")).toHaveAttribute("src", expect.stringContaining("/api/artwork?"));
    const cover = within(shelf()).getByRole("button", { name: "Nu bezig: Confirmed film, 42%" });
    fireEvent.click(cover);
    expect(callbacks.onOpenProcessing).toHaveBeenCalledWith();
  });

  it("shows no estimate and no stripes outside the final encode", () => {
    renderOverview({ live: taskLive("transcodegpu", "/media/one.mkv", 42, "Quality probe sample encode") });
    expect(lead()).toHaveTextContent("Proefencodes en kwaliteitsvergelijking: 42% klaar.");
    expect(lead()).not.toHaveTextContent("gestreepte");
    const running = spine(/^Confirmed film, 40 GB/);
    expect(running).not.toHaveClass("ds-spine--estimated");
    expect(running.getAttribute("aria-label")).not.toMatch(/geschat/);
  });

  it("names the phase without a percentage when the worker reports no valid progress", () => {
    renderOverview({ live: taskLive("transcodegpu", "/media/one.mkv", 140) });
    expect(lead()).toHaveTextContent("Definitieve encode. Deze fase meldt nog geen betrouwbaar percentage.");
    expect(lead()).not.toHaveTextContent("%");
  });

  it("keeps an unlinked worker separate from an unrelated queue title", () => {
    renderOverview({ live: taskLive("transcodegpu", "/other/two.mkv") });
    expect(heading()).toHaveTextContent(/^two$/);
    expect(screen.queryByRole("button", { name: /Confirmed film, / })).toBeNull();
    expect(within(shelf()).getByRole("button", { name: /^Nu bezig: two/ }).querySelector("img")).toBeNull();
  });

  it("does not say that nothing runs while a task is reported as processing without worker telemetry", () => {
    renderOverview({ live: { tdarr: { ...healthyTdarr, queue: [queueItem(1, { status: "processing" })], nodes: [gpuNode([])] } } as unknown as LiveOperations });
    expect(screen.queryByText("Er loopt nu niets")).toBeNull();
    expect(heading()).toHaveTextContent("Verwerking gemeld zonder workertelemetrie");
  });

  it("does not advertise a healthcheck or untyped job as a conversion", () => {
    renderOverview({ live: taskLive("healthcheckgpu") });
    expect(heading()).toHaveTextContent("Geen actieve omzetting");
    cleanup();
    renderOverview({ live: taskLive("") });
    expect(heading()).toHaveTextContent("Lopende taak nog niet bevestigd");
    expect(lead()).toHaveTextContent("Actieve jobtypes nog niet bevestigd");
  });

  it("names an unlinked running task by its short title, never the raw file name", () => {
    const file = "/media/Black Lightning - S03E08 - The Book of Resistance - Chapter Three - Bluray-1080p Remux AVC DTS-HD MA 5.1.mkv";
    renderOverview({ live: { tdarr: { ...healthyTdarr, nodes: [gpuNode([{ id: "w", file, type: "transcodegpu", stage: "Execute", progress: 10, startedAt: null }])] } } as unknown as LiveOperations });
    expect(heading()).toHaveTextContent("Black Lightning · S03E08");
    expect(document.body).not.toHaveTextContent("Bluray-1080p");
  });
});

describe("overview shelf", () => {
  it("puts the queue and the candidates after the running task, each with its real size and without an estimate", () => {
    const queue = [queueItem(1, { status: "processing" }), queueItem(2, { sourceSizeBytes: 30e9 }), queueItem(3, { sourceSizeBytes: null })];
    renderOverview({ live: { tdarr: { ...healthyTdarr, queue, nodes: [gpuNode([])] } } as unknown as LiveOperations, candidates });
    expect(spines().map((button) => button.getAttribute("aria-label"))).toEqual([
      "Wachtende film 2, 30 GB, in de wachtrij",
      "Wachtende film 3, grootte onbekend, in de wachtrij",
      "Kandidaat, 25 GB, kandidaat",
    ]);
    expect(within(shelf()).queryByText(/geschat/)).toBeNull();
    expect(caption()).toHaveTextContent(/Hierna$/);
  });

  it("shows the chosen spine instead of the sentence, with its dossier, and lets Escape bring the sentence back", () => {
    const callbacks = renderOverview({ ledger: [ledgerItem(7, { title: "Dune", sourceCodec: "h264", savingPercent: 50 })] });
    expect(lead()).toBeInTheDocument();
    const dune = spine(/^Dune, 40 GB, nu 20 GB/);
    fireEvent.click(dune);
    expect(dune).toHaveAttribute("aria-pressed", "true");
    const pick = screen.getByRole("region", { name: "Dune" });
    expect(document.querySelector(".ov-lead__text")).toBeNull();
    expect(pick).toHaveTextContent("Bron40 GB · H.264");
    expect(pick).toHaveTextContent("Nu20 GB · AV1");
    expect(pick).toHaveTextContent("UitkomstOmgezet, 50% kleiner");
    // The status heading stays: a choice never hides what blocks.
    expect(heading()).toHaveTextContent("Er loopt nu niets");
    fireEvent.click(within(pick).getByRole("button", { name: "Dossier openen" }));
    expect(callbacks.onOpenDossier).toHaveBeenCalledWith("Dune");
    fireEvent.keyDown(dune, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Dune" })).toBeNull();
    expect(lead()).toBeInTheDocument();
  });

  it("leads the impact block with what the proven conversions saved, and keeps the AV1 share for screen readers (Hybride v3)", () => {
    const summary = { av1: 75, total: 100 } as unknown as DashboardShellSnapshot["summary"];
    const shell = shellWith({ summary, conversionInsights: { topCandidate: null, av1SizeBytes: 39_300_000_000_000 } } as unknown as Partial<DashboardShellSnapshot>);
    const { rerender } = renderOverview({ shell });
    // Until the ledger answered, the AV1 footprint stands in its place.
    const impact = () => screen.getByLabelText("Bibliotheek-impact");
    expect(impact()).toHaveTextContent("In AV1 (75 van 100)");
    rerender({ shell, ledgerSummary: { verifiedConversions: 4452, savedBytes: 9_801_568_220_559, sourceBytes: 17_106_492_949_477, savingPercent: 57.3 } });
    expect(impact()).toHaveTextContent("bespaard met 4.452 omzettingen · −57%");
    expect(impact()).not.toHaveTextContent("In AV1 (");
    expect(impact()).toHaveTextContent("75% van de bibliotheek in AV1 (75 van 100)");
  });

  it("counts the AV1 share per physical file, like Resultaten, once the library statistics are known", () => {
    const summary = { av1: 31171, total: 37263 } as unknown as DashboardShellSnapshot["summary"];
    const shell = shellWith({ summary, conversionInsights: { topCandidate: null, av1SizeBytes: 39_300_000_000_000 } } as unknown as Partial<DashboardShellSnapshot>);
    renderOverview({ shell, libraryCoverage: { av1Files: 30604, physicalFiles: 36507 } });
    expect(screen.getByLabelText("Bibliotheek-impact")).toHaveTextContent("In AV1 (30.604 van 36.507)");
  });

  it("describes the newest conversion under the cabinet until a spine is chosen (Hybride v3)", () => {
    renderOverview({ ledger: [ledgerItem(8, { title: "Arrival" }), ledgerItem(7, { title: "Dune", sourceCodec: "h264", savingPercent: 50 })] });
    // Nothing chosen: the line names the newest conversion, and no spine counts as pressed.
    const featured = screen.getByRole("region", { name: "Uitgelicht: Arrival" });
    expect(featured).toHaveTextContent("Dossier openen");
    expect(document.querySelectorAll('.ds-spine[aria-pressed="true"]')).toHaveLength(0);
    // Escape on the line does not take it away; a choice replaces it.
    fireEvent.keyDown(featured, { key: "Escape" });
    expect(screen.getByRole("region", { name: "Uitgelicht: Arrival" })).toBeInTheDocument();
    fireEvent.click(spine(/^Dune/));
    expect(screen.queryByRole("region", { name: "Uitgelicht: Arrival" })).toBeNull();
    expect(screen.getByRole("region", { name: "Dune" })).toBeInTheDocument();
  });

  it("returns focus to the chosen spine when Escape closes the block under the shelf", () => {
    renderOverview({ ledger: [ledgerItem(7, { title: "Dune" })] });
    const dune = spine(/^Dune/);
    fireEvent.click(dune);
    const action = within(screen.getByRole("region", { name: "Dune" })).getByRole("button", { name: "Dossier openen" });
    action.focus();
    expect(action).toHaveFocus();
    fireEvent.keyDown(action, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Dune" })).toBeNull();
    // Never dropped to the body: back on the spine that was chosen, which is let go.
    expect(document.activeElement).not.toBe(document.body);
    expect(spine(/^Dune/)).toHaveFocus();
    expect(spine(/^Dune/)).toHaveAttribute("aria-pressed", "false");
  });

  it("opens Verwerking from a waiting spine", () => {
    const callbacks = renderOverview({ live: { tdarr: { ...healthyTdarr, queue: [queueItem(2, { sourceSizeBytes: 30e9 })], nodes: [gpuNode([])] } } as unknown as LiveOperations });
    fireEvent.click(spine(/^Wachtende film 2/));
    const pick = screen.getByRole("region", { name: "Wachtende film 2" });
    expect(pick).toHaveTextContent("UitkomstWacht in de wachtrij");
    fireEvent.click(within(pick).getByRole("button", { name: "Wachtrij bekijken" }));
    expect(callbacks.onOpenProcessing).toHaveBeenCalledWith("queue");
  });

  it("keeps the shelf when nothing is on it, with the reason nothing runs", () => {
    renderOverview({ ledger: [] });
    expect(shelf()).toBeInTheDocument();
    expect(spines()).toHaveLength(0);
    expect(heading()).toHaveTextContent("Er loopt nu niets");
    // The reason from getOverviewIdle, the same as Verwerking gives.
    expect(lead()).toHaveTextContent(getOverviewIdle(readyLive.tdarr).reason);
    expect(within(shelf()).getByText("Er staat nog niets op de plank.")).toBeInTheDocument();
  });

  it("claims no emptiness while the finished conversions load or after they failed", () => {
    renderOverview({ ledger: null });
    expect(within(shelf()).getByText("Afgeronde omzettingen worden geladen.")).toBeInTheDocument();
    expect(screen.queryByText("Er staat nog niets op de plank.")).toBeNull();
    cleanup();
    renderOverview({ ledger: null, ledgerFailed: true });
    expect(within(shelf()).queryByText(/nog niets|geladen/)).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Afgeronde omzettingen konden niet worden geladen");
    cleanup();
    // Answered with nothing, but the queue is not confirmed: still no claim of emptiness.
    renderOverview({ ledger: [], live: null });
    expect(screen.queryByText("Er staat nog niets op de plank.")).toBeNull();
  });

  it("claims neither Hierna nor emptiness while the candidates are unknown", () => {
    renderOverview({ ledger: [], candidates: null, candidatesUnknown: true });
    expect(caption()).not.toHaveTextContent(/Hierna$/);
    expect(caption()).toHaveTextContent("Hierna: volgorde onbekend");
    expect(screen.queryByText("Er staat nog niets op de plank.")).toBeNull();
  });

  it("says that handed-over tasks start first, instead of a plain Hierna", () => {
    const queue = [queueItem(1, { status: "submitted" }), queueItem(2, { status: "submitted" })];
    renderOverview({ live: { tdarr: { ...healthyTdarr, queue, nodes: [gpuNode([])] } } as unknown as LiveOperations, candidates, ledger: [] });
    expect(caption()).toHaveTextContent("Overdracht naar Tdarr bezig, 2 taken wachten op bevestiging");
    expect(caption()).not.toHaveTextContent(/Hierna$/);
    expect(spine(/^Kandidaat/)).toBeInTheDocument();
    expect(screen.queryByText("Er staat nog niets op de plank.")).toBeNull();
  });

  it("says when the finished conversions could not be loaded, offers a retry, and keeps the rest working", () => {
    const callbacks = renderOverview({ ledgerFailed: true, ledger: null, candidates });
    const failure = screen.getByRole("alert");
    expect(failure).toHaveTextContent("Afgeronde omzettingen konden niet worden geladen");
    fireEvent.click(within(failure).getByRole("button", { name: "Opnieuw" }));
    expect(callbacks.onRetryLedger).toHaveBeenCalledOnce();
    expect(spine(/^Kandidaat/)).toBeInTheDocument();
    expect(todo()).toBeInTheDocument();
  });
});

describe("overview blocker", () => {
  const event: SignalEvent = { key: "platform:storage-safety", title: "Te weinig vrije ruimte", detail: "Er start niets tot er ruimte vrij is.", route: "processing" };
  const blockerTodo: TodoItem[] = [{ key: "platform:storage-safety", title: "Te weinig vrije ruimte", detail: "Er start niets tot er ruimte vrij is.", severity: "danger", target: { route: "processing", tab: "problemen" } } as TodoItem];

  it("makes the blocker the heading, names it once to a screen reader and opens it", () => {
    const callbacks = renderOverview({ event, statusKind: "attention", todo: blockerTodo, live: { tdarr: { ...healthyTdarr, nodes: [gpuNode([{ id: "w", file: "/media/x.mkv", type: "transcodegpu", stage: "Execute", progress: 50, startedAt: null }])] } } as unknown as LiveOperations });
    expect(heading()).toHaveTextContent("Te weinig vrije ruimte");
    expect(lead()).toHaveTextContent("Er start niets tot er ruimte vrij is.");
    expect(screen.getByRole("status")).toHaveTextContent("Te weinig vrije ruimte. Er start niets tot er ruimte vrij is.");
    fireEvent.click(screen.getByRole("button", { name: "Blokkade bekijken" }));
    expect(callbacks.onOpenProcessing).toHaveBeenCalledWith("problemen");
  });

  it("keeps the live region mounted and silent without a blocker", () => {
    const view = renderOverview();
    expect(screen.getByRole("status")).toHaveTextContent(/^$/);
    view.rerender({ event, statusKind: "attention", todo: blockerTodo });
    expect(screen.getByRole("status")).toHaveTextContent("Te weinig vrije ruimte.");
  });

  it("shows the last known shelf with its time when Tdarr no longer answers, and never a 0", () => {
    const lastSuccess = new Date(2026, 11, 14, 14, 1).getTime();
    const queue = [queueItem(2, { sourceSizeBytes: 30e9 })];
    const staleLive = { tdarr: { ...healthyTdarr, queue, nodes: [gpuNode([{ id: "w", file: "/media/elders.mkv", type: "transcodegpu", stage: "Execute", progress: 50, startedAt: null, sourceSizeBytes: 40e9, outputSizeBytes: 10e9 }])] } } as unknown as LiveOperations;
    const signal = getSystemSignal(data, staleLive, shellWith(), 0, { tdarr: true });
    renderOverview({ ledger: [ledgerItem(7)], live: staleLive, tdarrStale: true, freshness: { lastSuccessfulAt: lastSuccess, stale: true }, statusKind: signal.status, todo: signal.todo, shell: shellWith(), sourceProblemCount: 0 });
    expect(heading()).toHaveTextContent("Tdarr antwoordt niet");
    expect(screen.getByText("Laatst bijgewerkt om 14:01. Wat van Tdarr komt, is onbekend.")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Laatst bijgewerkt om 14:01");
    // The last known shelf stays, without a running spine.
    expect(spine(/^Klaar 7/)).toBeInTheDocument();
    expect(spine(/^Wachtende film 2/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Nu bezig:/ })).toBeNull();
    expect(caption()).toHaveTextContent("Laatst bekende volgorde van 14:01");
    expect(document.body).toHaveTextContent("onbekend");
    expect(document.body).not.toHaveTextContent(/(?<![\d,.:])0(?![\d,.:])/);
  });
});

describe("overview blocker before the data is there", () => {
  const event: SignalEvent = { key: "platform:storage-safety", title: "Te weinig vrije ruimte", detail: "Er start niets tot er ruimte vrij is.", route: "processing" };
  const freshness: Freshness = { lastSuccessfulAt: new Date(2026, 11, 14, 14, 1).getTime(), stale: true };
  const noop = { onOpenHistory: vi.fn(), onOpenProcessing: vi.fn(), onOpenReview: vi.fn() };

  // The shell leaves its blocker line out on Overzicht, so the screen says what blocks even before its data is there.
  it.each([
    ["while the snapshot loads", null],
    ["when nothing could be loaded", "Server niet bereikbaar."],
  ])("keeps the blocker heading, its stale time and its announcement %s", (_case, error) => {
    render(<OverviewWorkspace {...noop} data={null} error={error} event={event} freshness={freshness} statusKind="attention" />);
    const block = screen.getByRole("region", { name: "Blokkade" });
    expect(within(block).getByRole("heading", { level: 1, name: "Te weinig vrije ruimte" })).toBeVisible();
    expect(block).toHaveTextContent("Er start niets tot er ruimte vrij is.");
    expect(block).toHaveTextContent("Laatst bijgewerkt om 14:01. Wat van Tdarr komt, is onbekend.");
    const status = screen.getAllByRole("status").find((element) => element.textContent?.includes("Te weinig vrije ruimte"));
    // Outside the busy skeleton, so the announcement is not held back.
    expect(block.closest("[aria-busy='true']")).toBeNull();
    expect(status!.closest("[aria-busy='true']")).toBeNull();
    expect(status).toHaveTextContent("Te weinig vrije ruimte. Er start niets tot er ruimte vrij is. Laatst bijgewerkt om 14:01");
  });

  it("names an unreachable Tdarr as the heading while the snapshot loads", () => {
    render(<OverviewWorkspace {...noop} data={null} statusKind="unreachable" />);
    expect(within(screen.getByRole("region", { name: "Blokkade" })).getByRole("heading", { level: 1, name: "Tdarr antwoordt niet" })).toBeVisible();
  });
});

describe("overview Voor jou", () => {
  const failedQueueItem = (id: number, reasonCode: string) => queueItem(id, { status: "failed", error: "Mislukt", failureCause: { reasonCode, summary: `Oorzaak ${reasonCode}`, detail: null, action: `Actie ${reasonCode}` } });
  const problem = (id: string, reasonCode = "encoder") => ({ jobId: id, file: `/media/${id}.mkv`, title: id, libraryId: null, nodeName: null, status: "error", startedAt: null, completedAt: null, durationSeconds: null, reasonCode, summary: `Fout ${reasonCode}`, technicalDetail: null, action: "Controleer", reportAvailable: true });

  it("is the one action list: every line, most severe first, each with a count and one button", () => {
    const busyLive = { tdarr: { ...healthyTdarr, problems: [problem("a"), problem("b")], queue: [failedQueueItem(1, "source-damaged")], nodes: [{ ...gpuNode([]), paused: true }] } } as unknown as LiveOperations;
    const shell = shellWith({ warnings: ["Radarr is temporarily unavailable."], operations: { webhooks: { recent: [], pending: 2, failed: 0 } } });
    const callbacks = renderOverview({ data: { ...data, summary: { ...data.summary, needsAttention: 12, states: { ...states, "source-review": 12 } } }, live: busyLive, shell, sourceProblemCount: 4 });
    expect(screen.getByRole("heading", { level: 2, name: "Voor jou" })).toBeInTheDocument();
    const items = todoItems();
    // Every line of the list is shown: nothing hides behind "Alles bekijken".
    expect(items.map((item) => item.querySelector(".ov-todo__title")!.textContent)).toEqual([
      "Blokkeert: Tdarr-node staat gepauzeerd",
      "Blokkeert: Verwerking mislukt",
      "Aandacht: Nieuwe bron nodig",
      "Aandacht: Bronbeslissingen in Kwaliteit",
      "Aandacht: Bronnen vragen aandacht",
      "Ter info: Bronevents wachten op verwerking",
    ]);
    expect(within(todo()).queryByRole("button", { name: /Alles bekijken/ })).toBeNull();
    // Severity is an icon and a label, not colour alone.
    expect(items[0]!.querySelector(".ds-mark")).not.toBeNull();
    expect(items[0]).toHaveClass("ov-todo__item--danger");
    expect(screen.getByText("6 vragen je aandacht.")).toHaveClass("ov-sentence__attention");
    for (const item of items) expect(within(item).getAllByRole("button")).toHaveLength(1);
    fireEvent.click(within(todo()).getByRole("button", { name: "Bekijken: Tdarr-node staat gepauzeerd" }));
    expect(callbacks.onOpenProcessing).toHaveBeenLastCalledWith("beheer");
    fireEvent.click(within(todo()).getByRole("button", { name: "Bekijken: Verwerking mislukt (2)" }));
    expect(callbacks.onOpenProcessing).toHaveBeenLastCalledWith("problemen");
    fireEvent.click(within(todo()).getByRole("button", { name: "Bekijken: Nieuwe bron nodig (4)" }));
    expect(callbacks.onOpenProcessing).toHaveBeenLastCalledWith("problemen");
    fireEvent.click(within(todo()).getByRole("button", { name: "Bekijken: Bronbeslissingen in Kwaliteit (12)" }));
    expect(callbacks.onOpenReview).toHaveBeenCalledOnce();
    fireEvent.click(within(todo()).getByRole("button", { name: "Bekijken: Bronevents wachten op verwerking (2)" }));
    expect(callbacks.onOpenSettings).toHaveBeenLastCalledWith("source-monitoring");
  });

  it.each([
    { status: "error", title: "Bronsynchronisatie geblokkeerd", danger: true },
    { status: "degraded", title: "Bronsynchronisatie vraagt aandacht", danger: false },
  ])("names a $status source sync without warnings as a line, whatever the bar shows", ({ danger, status, title }) => {
    const shell = shellWith({ syncState: { status, lastFullSyncAt: null, lastError: "Sonarr gaf geen antwoord." } });
    const callbacks = renderOverview({ shell, sourceProblemCount: 0 });
    const line = todoItems().find((item) => item.textContent?.includes(title))!;
    expect(line.classList.contains("ov-todo__item--danger")).toBe(danger);
    if (danger) expect(line.querySelector(".ov-todo__detail")).toHaveTextContent("Sonarr gaf geen antwoord.");
    fireEvent.click(within(line).getByRole("button"));
    expect(callbacks.onOpenSettings).toHaveBeenCalledWith("source-monitoring");
  });

  it("shows every line of the system signal and never hides a blocking one", () => {
    const signalTodo: TodoItem[] = [
      ...["a", "b", "c", "d", "e", "f"].map((id) => ({ key: `blocker-${id}`, title: `Blokkade ${id}`, detail: `Melding ${id}`, severity: "danger" as const, target: { route: "processing" as const, tab: "problemen" as const } })),
      { key: "quality-decisions", title: "Bronbeslissingen in Kwaliteit", severity: "warning", count: null, target: { route: "quality" } },
    ] as TodoItem[];
    renderOverview({ todo: signalTodo, statusKind: "attention" });
    const items = todoItems();
    expect(items).toHaveLength(7);
    expect(items.filter((item) => item.classList.contains("ov-todo__item--danger"))).toHaveLength(6);
    for (const item of items.slice(0, 6)) expect(item.querySelector(".ov-todo__detail")).not.toBeNull();
    // A count that is not confirmed is "onbekend", never 0.
    expect(items[6]).toHaveTextContent("Bronbeslissingen in Kwaliteitonbekend");
    expect(within(items[6]!).getByRole("button", { name: "Bekijken: Bronbeslissingen in Kwaliteit (onbekend)" })).toBeInTheDocument();
  });

  it("names a blocker once in the list, even when it is also the heading", () => {
    const pausedLive = { tdarr: { ...healthyTdarr, nodes: [{ ...gpuNode([]), name: "RTX 4080 Super", paused: true }] } } as unknown as LiveOperations;
    renderOverview({ data: { ...data, summary: { ...data.summary, states: { ...states, "ready-to-encode": 4 } } }, live: pausedLive });
    expect(todoItems().filter((item) => /gepauzeerd/.test(item.textContent ?? ""))).toHaveLength(1);
  });

  it("counts a failed job with a source cause only as a file that needs a new source", () => {
    const sourceLive = { tdarr: { ...healthyTdarr, queue: [failedQueueItem(1, "source-damaged"), failedQueueItem(2, "source-irregular")] } } as unknown as LiveOperations;
    renderOverview({ live: sourceLive, sourceProblemCount: 2 });
    expect(todoItems()).toHaveLength(1);
    expect(todoItems()[0]).toHaveTextContent("Nieuwe bron nodig2");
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
    expect(screen.getByText("2 vragen je aandacht.")).toHaveClass("ov-sentence__attention");
    fireEvent.click(within(todoItems()[0]!).getByRole("button"));
    expect(callbacks.onOpenProcessing).toHaveBeenCalledWith("problemen");
  });

  it("says once and calmly that nothing asks for attention, never an empty box", () => {
    renderOverview({ sourceProblemCount: 0 });
    expect(within(todo()).getByText("Niets vraagt je aandacht.")).toBeInTheDocument();
    expect(within(todo()).queryByRole("list", { name: "Wat je aandacht vraagt" })).toBeNull();
    expect(sentence()).not.toHaveTextContent(/je aandacht/);
  });

  it("adds no action that changes anything: every button in Voor jou only navigates or opens a list", () => {
    renderOverview({ live, data: { ...data, summary: { ...data.summary, needsAttention: 3, states: { ...states, "source-review": 3 } } } });
    for (const button of within(within(todo()).getByRole("list", { name: "Wat je aandacht vraagt" })).getAllByRole("button")) expect(button).toHaveAccessibleName(/^Bekijken:/);
    expect(screen.queryByRole("button", { name: /Hervat|Start|Pauzeer|Verwijder|Opnieuw aanbieden|Vervang/ })).toBeNull();
  });

  it("keeps a storage blocker's measurement visible in Voor jou", () => {
    const constrainedLive = { tdarr: { ...healthyTdarr, automation: {
      ...healthyTdarr.automation, status: "attention" as const, lastError: "Onvoldoende vrije opslag.",
      storage: { availableBytes: 500_000_000_000, totalBytes: 4_000_000_000_000, minimumFreeBytes: 536_870_912_000, reservedForBatchBytes: 0, safe: false },
    } } } as unknown as LiveOperations;
    renderOverview({ live: constrainedLive });
    const line = todoItems().find((item) => item.textContent?.includes("Veilige opslagbuffer ontbreekt"))!;
    expect(line.querySelector(".ov-todo__detail")).toHaveTextContent(/500 GB vrij; vereist: 500 GiB vloer \(536,9 GB\)/);
  });

  it("shows a downed Unraid data disk as a blocking line", () => {
    const arrayState = { known: true, dataHealthy: false, problems: [{ slot: 7, disk: "disk7", status: "DISK_DSBL" }] };
    const callbacks = renderOverview({ live: { tdarr: { ...healthyTdarr, nodes: [gpuNode([])], arrayState } } as unknown as LiveOperations, sourceProblemCount: 0 });
    const line = todoItems().find((item) => item.textContent?.includes("Array niet volledig"))!;
    expect(line).toHaveClass("ov-todo__item--danger");
    expect(line.querySelector(".ov-todo__detail")).toHaveTextContent("disk7 uitgeschakeld");
    expect(document.body).not.toHaveTextContent("Veilig voor automatische toelating");
    fireEvent.click(within(line).getByRole("button", { name: "Bekijken: Array niet volledig (1)" }));
    expect(callbacks.onOpenProcessing).toHaveBeenLastCalledWith("problemen");
  });

  it("leads with Aandacht nodig when the system signal names a downed data disk", () => {
    const arrayState = { known: true, dataHealthy: false, problems: [{ slot: 7, disk: "disk7", status: "DISK_DSBL" }] };
    const arrayLive = { tdarr: { ...healthyTdarr, nodes: [gpuNode([])], arrayState } } as unknown as LiveOperations;
    const signal = getSystemSignal(data, arrayLive, undefined, 0);
    expect(signal.status).toBe("attention");
    renderOverview({ live: arrayLive, sourceProblemCount: 0, statusKind: signal.status, todo: signal.todo, event: signal.event });
    expect(document.querySelector(".ov-sentence__lead")).toHaveTextContent("Aandacht nodig.");
    expect(heading()).toHaveTextContent("Array niet volledig");
    expect(todo()).toHaveTextContent("disk7 uitgeschakeld");
  });
});

describe("overview recent imports", () => {
  const imports = Array.from({ length: 9 }, (_, index) => ({
    id: index, title: `Import ${index}`, secondaryTitle: index === 0 ? "S01E06" : undefined, source: "radarr", mediaType: "movie", status: "non-av1", posterUrl: null,
    lastImportedAt: "2026-10-11T00:00:00Z",
    importPipeline: index === 1 ? undefined : { stage: "admitted", label: "Aangeboden", reason: "Start op een worker is nog niet bewezen.", receipt: "unknown", evidenceAt: "2026-10-11T01:00:00Z", reportItemId: index === 2 ? null : `report-${index}` },
  }));

  it("shows the recent imports in an always-visible 6-column poster strip at the bottom", () => {
    const callbacks = renderOverview({ shell: shellWith({ recentImports: imports }) });
    const list = screen.getByRole("list", { name: "Net binnen" });
    const buttons = within(list).getAllByRole("button");
    expect(buttons).toHaveLength(6);
    expect(buttons[0]).toHaveTextContent("Import 0S01E06 · Aangeboden");
    // No lifecycle evidence: the existing unknown wording, never an invented step.
    expect(buttons[1]).toHaveTextContent("Import 1Bewijs onbekend");
    fireEvent.click(buttons[0]!);
    expect(callbacks.onOpenItem).toHaveBeenCalledWith("report-0");
    fireEvent.click(buttons[2]!);
    expect(callbacks.onOpenHistory).toHaveBeenCalledOnce();
  });

  it("groups the episodes of one series into one card with the range and the worst status, and opens the series", () => {
    const episode = (id: number, code: string, label: string, stage = "analyzed") => ({
      id, title: "The Walking Dead", secondaryTitle: code, seriesExternalId: "1234", source: "sonarr", mediaType: "episode", status: "non-av1", posterUrl: "/twd.jpg",
      lastImportedAt: "2026-11-19T00:00:00Z",
      importPipeline: { stage, label, reason: "Bron geschikt.", receipt: "unknown", evidenceAt: null, reportItemId: `twd-${id}` },
    });
    const series = [20, 19, 18, 17, 16, 15].map((number) => episode(number, `S03E${number}`, number === 20 ? "Gecontroleerd" : number === 17 ? "Bronbeslissing nodig" : "Geanalyseerd", number === 20 ? "checked" : "analyzed"));
    const callbacks = renderOverview({ shell: shellWith({ recentImports: series }) });
    const button = within(screen.getByRole("list", { name: "Net binnen" })).getByRole("button");
    expect(button).toHaveTextContent("S03E15–E20 · 1 vraagt aandacht");
    fireEvent.click(button);
    expect(callbacks.onOpenSeries).toHaveBeenCalledWith("series:v1:sonarr:default:1234", "The Walking Dead");
  });

  it("explains an empty import snapshot and points at the receipts in Instellingen", () => {
    const receipt = { id: 77, source: "radarr", eventType: "Download", externalId: "123", mediaTitle: "Just received", mediaPath: "/incoming/new.mkv", status: "pending", receivedAt: "2026-10-18T00:00:00Z", processedAt: null, processingDurationMs: null };
    const callbacks = renderOverview({ shell: shellWith({ operations: { webhooks: { recent: [receipt, { ...receipt, id: 78, eventType: "Test" }] } } }) });
    const recentRegion = screen.getByRole("region", { name: "Net binnen" });
    expect(within(recentRegion).getByText("Geen recente imports")).toBeInTheDocument();
    fireEvent.click(within(recentRegion).getByRole("button", { name: "1 ontvangstbewijs in Instellingen" }));
    expect(callbacks.onOpenSettings).toHaveBeenCalledWith("source-monitoring");
  });
});

describe("overview without Meer details", () => {
  it("has no Meer details: savings, lifecycle, buffer and receipts live on their own screens", () => {
    const savingsLive = { tdarr: { ...healthyTdarr, nodes: [gpuNode([])], automation: { ...healthyTdarr.automation, active: 1, forecast: {
      averageEncodeSeconds: 1200, completed24h: 143, retained: 4, completed: 20, verifiedConversions: 5,
      sourceBytes: 4_000_000_000, outputBytes: 1_000_000_000, savedBytes: 3_000_000_000, savingPercent: 75, estimatedDrainSeconds: 2400,
    } } } } as unknown as LiveOperations;
    renderOverview({ live: savingsLive, shell: shellWith({ conversionInsights: { topCandidate: { id: 1, title: "Grote film" } } }) });
    expect(screen.queryByText("Meer details")).toBeNull();
    expect(document.querySelector("details.ov-more")).toBeNull();
    for (const gone of ["Geverifieerde totale besparing", "Van import naar bewijs", "Grootste codeckans", "Verwerkingsbuffer", "Recente imports"]) {
      expect(screen.queryByRole("heading", { name: gone })).toBeNull();
    }
    expect(screen.queryByText("3 GB")).toBeNull();
  });
});

describe("overview loading", () => {
  it("shows skeletons in the final layout while the snapshot loads", () => {
    renderOverview({ data: null });
    // One status with text; the blocker's live region is mounted beside it and stays silent without a blocker.
    expect(screen.getAllByRole("status").filter((element) => element.textContent !== "")).toHaveLength(1);
    expect(screen.getByText("Status wordt geladen")).toHaveAttribute("role", "status");
    expect(document.querySelector(".ov--loading")).toHaveAttribute("aria-busy", "true");
    expect(document.querySelectorAll(".ov-under")).toHaveLength(1);
    expect(screen.queryByRole("region")).toBeNull();
    expect(screen.queryByText("Meer details")).toBeNull();
  });

  it("has one silent live region outside loading, so polling announces nothing", () => {
    renderOverview({ live });
    expect(screen.getByRole("status")).toHaveTextContent(/^$/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.querySelector(".ov [aria-live]:not([role='status'])")).toBeNull();
  });
});

describe("overview load failure", () => {
  const noop = { onOpenHistory: vi.fn(), onOpenProcessing: vi.fn(), onOpenReview: vi.fn() };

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
    expect(document.querySelector(".ov-sentence")).not.toBeNull();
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
