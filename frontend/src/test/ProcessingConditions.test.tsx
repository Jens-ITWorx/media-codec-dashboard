import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ProcessingConditions } from "../components/ProcessingConditions";
import type { TdarrWorkspace } from "../lib/types";

function workspace(overrides: Partial<TdarrWorkspace> = {}): TdarrWorkspace {
  return {
    configured: true,
    reachable: true,
    checkedAt: "2026-09-21T12:00:00.000Z",
    globalPause: { paused: false, reason: null, checkedAt: new Date().toISOString(), stale: false, error: null },
    version: "2.89.01",
    nodes: [{
      id: "node-1",
      name: "RTX 4080 Super",
      paused: false,
      workers: 1,
      activeWorkers: 0,
      gpuWorkers: 1,
      cpuWorkers: 0,
      healthCheckWorkers: 0,
      active: [],
    }],
    qualityReporting: {
      ready: true,
      configuredFlows: 2,
      requiredFlows: 2,
      missingLibraries: [],
      error: null,
    },
    queue: [],
    automation: {
      enabled: true,
      status: "idle",
      intervalMs: 60_000,
      batchSize: 1,
      maxActive: 1,
      active: 0,
      pendingReady: 5,
      blockedItems: 0,
      lastRunAt: "2026-09-21T12:00:00.000Z",
      lastSubmitted: 0,
      lastBatchId: null,
      lastError: null,
      maintenanceActive: true,
      storage: {
        availableBytes: 600_000_000_000,
        totalBytes: 4_000_000_000_000,
        minimumFreeBytes: 536_870_912_000,
        reservedForBatchBytes: 20_000_000_000,
        safe: true,
      },
    },
    error: null,
    ...overrides,
  };
}

afterEach(cleanup);

describe("Unraid array in the conditions", () => {
  const down = { known: true, dataHealthy: false, problems: [{ slot: 7, disk: "disk7", status: "DISK_DSBL" }] };

  it("blocks new work while a data disk is down, with an icon, the disk and the reason", () => {
    render(<ProcessingConditions tdarr={workspace({ arrayState: down })} />);
    const line = screen.getByRole("list", { name: "Voorwaarden" });
    const item = within(line).getByText("Array niet volledig: disk7 uitgeschakeld; nieuwe taken wachten tot alle dataschijven in orde zijn").closest("li")!;
    expect(item).toHaveClass("ds-health__item--danger");
    expect(item.querySelector(".ds-icon, svg")).not.toBeNull();
    expect(screen.queryByText(/Nieuwe taken kunnen starten/)).not.toBeInTheDocument();
    // A real admission gate (user decision 2026-11-20), counted like the other gates.
    const heading = screen.getByRole("heading", { name: "1 voorwaarde blokkeert nieuwe taken" });
    expect(heading.parentElement).toHaveTextContent("Geblokkeerd");
    // The one open condition already says it; no "Eerst oplossen" line repeating it.
    expect(screen.queryByText("Eerst oplossen:")).not.toBeInTheDocument();
    expect(screen.queryByText(/maar de array is niet volledig/)).not.toBeInTheDocument();
  });

  it("does not repeat the automation's array refusal (by its code) next to the array condition", () => {
    const base = workspace();
    render(<ProcessingConditions tdarr={workspace({ arrayState: down, automation: { ...base.automation!, status: "attention",
      lastError: "Een andere tekst van de backend", lastErrorCode: "array" } })} />);
    const line = screen.getByRole("list", { name: "Voorwaarden" });
    expect(within(line).getAllByText(/Array niet volledig/)).toHaveLength(1);
    expect(within(line).queryByText(/Automatisering meldt/)).not.toBeInTheDocument();
  });

  it("does not repeat the no-worker refusal (by its paused code) next to the paused worker condition", () => {
    const base = workspace();
    const node = { id: "node-1", name: "RTX 4080 Super", paused: true, workers: 1, activeWorkers: 0, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0, active: [] };
    render(<ProcessingConditions tdarr={workspace({ nodes: [node], automation: { ...base.automation!, status: "attention",
      lastError: "Tdarr heeft geen actieve verwerkingsworker", lastErrorCode: "paused" } })} />);
    const line = screen.getByRole("list", { name: "Voorwaarden" });
    expect(within(line).getByText(/Tdarr-node is gepauzeerd/)).toBeInTheDocument();
    expect(within(line).queryByText(/Automatisering meldt/)).not.toBeInTheDocument();
    // One open condition: no "Eerst oplossen" line saying it again.
    expect(screen.queryByText("Eerst oplossen:")).not.toBeInTheDocument();
  });

  it("shows why the storage gate refuses once, at that condition", () => {
    const base = workspace();
    const blocker = "De ssd-pool is vol: een origineel dat daarop staat kan niet worden vervangen. Maak daar ruimte vrij.";
    const { rerender } = render(<ProcessingConditions tdarr={workspace({ automation: { ...base.automation!, status: "attention",
      storage: { availableBytes: 12e9, totalBytes: 40e12, minimumFreeBytes: 32 * 1024 ** 3, reservedForBatchBytes: 0, safe: false, filesystemFreeBytes: 200e9, blocker },
      lastError: `Automatische overdracht gepauzeerd: ${blocker}`, lastErrorCode: "storage" } })} />);
    const line = screen.getByRole("list", { name: "Voorwaarden" });
    expect(within(line).getByText(`Opslag: ${blocker}`)).toBeInTheDocument();
    expect(within(line).queryByText(/Automatisering meldt/)).not.toBeInTheDocument();

    rerender(<ProcessingConditions tdarr={workspace({ automation: { ...base.automation!, status: "attention",
      storage: { availableBytes: 12e9, totalBytes: 40e12, minimumFreeBytes: 32 * 1024 ** 3, reservedForBatchBytes: 0, safe: false, filesystemFreeBytes: 200e9, blocker: null },
      lastError: "Automatische overdracht gepauzeerd", lastErrorCode: "storage" } })} />);
    expect(within(screen.getByRole("list", { name: "Voorwaarden" })).getByText(/12(?:,0)? GB bruikbaar van 200(?:,0)? GB vrij/)).toBeInTheDocument();
  });

  it("hides a stale array refusal once every data disk is in order again", () => {
    const base = workspace();
    render(<ProcessingConditions tdarr={workspace({ arrayState: { known: true, dataHealthy: true, problems: [] }, automation: { ...base.automation!, status: "attention",
      lastError: "Array niet volledig: disk7 uitgeschakeld; nieuwe omzettingen wachten tot alle dataschijven in orde zijn.", lastErrorCode: "array" } })} />);
    expect(screen.getByText("Nieuwe taken kunnen starten · 7 van 7 voorwaarden in orde")).toBeInTheDocument();
    expect(screen.queryByText(/Automatisering meldt/)).not.toBeInTheDocument();
  });

  it("still shows an automation error without the array code, whatever its text", () => {
    const base = workspace();
    render(<ProcessingConditions tdarr={workspace({ arrayState: down, automation: { ...base.automation!, status: "attention",
      lastError: "Array niet volledig, maar anders gemeld", lastErrorCode: null } })} />);
    expect(screen.getByText("Automatisering meldt: Array niet volledig, maar anders gemeld")).toBeInTheDocument();
  });

  it("says in plain words that new work waits for the graphics card", () => {
    const base = workspace();
    const reason = "Nieuwe omzettingen wachten: andere programma's houden het geheugen van de grafische kaart bezet.";
    render(<ProcessingConditions tdarr={workspace({ automation: { ...base.automation!, status: "attention", lastError: reason, lastErrorCode: "gpu" } })} />);
    expect(screen.getByText(reason)).toBeInTheDocument();
    expect(screen.queryByText(/Automatisering meldt/)).not.toBeInTheDocument();
  });

  it("names a stopped array as the blocker", () => {
    render(<ProcessingConditions tdarr={workspace({ arrayState: { known: true, dataHealthy: false, problems: [] } })} />);
    expect(screen.getByText("Array niet gestart: nieuwe taken wachten tot alle dataschijven in orde zijn")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "1 voorwaarde blokkeert nieuwe taken" })).toBeInTheDocument();
  });

  it("counts a healthy array as a met condition", () => {
    render(<ProcessingConditions tdarr={workspace({ arrayState: { known: true, dataHealthy: true, problems: [] } })} />);
    expect(screen.getByText("Nieuwe taken kunnen starten · 7 van 7 voorwaarden in orde")).toBeInTheDocument();
    expect(screen.getByText("Alle dataschijven in orde")).toBeInTheDocument();
  });

  it("adds no array condition when the array state is unknown (not on Unraid)", () => {
    for (const arrayState of [{ known: false, dataHealthy: true, problems: [] }, undefined]) {
      render(<ProcessingConditions tdarr={workspace({ arrayState })} />);
      expect(screen.getByText("Nieuwe taken kunnen starten · 6 van 6 voorwaarden in orde")).toBeInTheDocument();
      expect(screen.queryByText(/Array|dataschijven/)).not.toBeInTheDocument();
      cleanup();
    }
  });
});

it("does not label an unknown automation snapshot as switched off", () => {
  render(<ProcessingConditions tdarr={null} />);
  expect(screen.getByText("Controleren")).toBeVisible();
  expect(screen.queryByText("Uit")).not.toBeInTheDocument();
});

describe("ProcessingConditions", () => {
  it("shows the five human-readable gates when automatic processing is ready", () => {
    render(<ProcessingConditions tdarr={workspace()} />);

    const strip = screen.getByRole("region", { name: "Voorwaarden voor automatische verwerking" });
    // Every gate is ready: one summary line under "Voorwaarden & toelating", and every gate listed with its state
    // (Hybride v3: nothing folded away, a quiet line per gate).
    expect(within(strip).getByRole("heading", { name: "Voorwaarden & toelating" })).toBeVisible();
    expect(within(strip).getByText("Nieuwe taken kunnen starten · 6 van 6 voorwaarden in orde")).toBeVisible();
    expect(strip.querySelector("details")).toBeNull();
    expect(strip.querySelectorAll(".pw-cond__gate--ready")).toHaveLength(6);
    expect(within(strip).queryByRole("list", { name: "Voorwaarden" })).not.toBeInTheDocument();
    expect(within(strip).getByText("Automatisering")).toBeInTheDocument();
    expect(within(strip).getByText("Algemene Tdarr-pauze")).toBeInTheDocument();
    expect(within(strip).getByText("Opslag")).toBeInTheDocument();
    expect(within(strip).getByText("Worker")).toBeInTheDocument();
    expect(within(strip).getByText("Kwaliteitspoort")).toBeInTheDocument();
    expect(within(strip).getByText("Tijdvenster")).toBeInTheDocument();
    const storageGate = within(strip).getByText("Opslag").closest("li");
    expect(storageGate).not.toBeNull();
    expect(storageGate).toHaveTextContent("600 GB vrij");
    expect(storageGate).toHaveTextContent("500 GiB vloer (536,9 GB)");
    expect(storageGate).toHaveTextContent("20 GB batchreserve");
    expect(storageGate).toHaveTextContent("43,1 GB marge");
  });

  it("calls out a paused node instead of presenting storage as the only blocker", () => {
    const paused = workspace({
      nodes: [{
        id: "node-1",
        name: "RTX 4080 Super",
        paused: true,
        workers: 1,
        activeWorkers: 0,
        gpuWorkers: 1,
        cpuWorkers: 0,
        healthCheckWorkers: 0,
        active: [],
      }],
    });
    render(<ProcessingConditions tdarr={paused} />);

    expect(screen.getByRole("heading", { name: "1 voorwaarde blokkeert nieuwe taken" })).toBeInTheDocument();
    expect(screen.getByText(/Tdarr-node is gepauzeerd/)).toBeInTheDocument();
    expect(screen.queryByText("Eerst oplossen:")).not.toBeInTheDocument();
  });

  it("shows the exact storage shortage when headroom is insufficient", () => {
    const blocked = workspace({
      automation: {
        ...workspace().automation!,
        status: "attention",
        lastError: "Automatische overdracht gepauzeerd",
        storage: {
          availableBytes: 500_000_000_000,
          totalBytes: 4_000_000_000_000,
          minimumFreeBytes: 536_870_912_000,
          reservedForBatchBytes: 20_000_000_000,
          safe: false,
        },
      },
    });
    render(<ProcessingConditions tdarr={blocked} />);

    expect(screen.getByRole("heading", { name: "1 voorwaarde blokkeert nieuwe taken" })).toBeInTheDocument();
    expect(screen.getAllByText(/56,9 GB tekort/).length).toBeGreaterThanOrEqual(1);
  });

  it("blocks readiness on a fresh global pause even if the worker node is available", () => {
    const globallyPaused = workspace({
      globalPause: { paused: true, reason: "manual", checkedAt: new Date().toISOString(), stale: false, error: null },
    });
    render(<ProcessingConditions tdarr={globallyPaused} />);

    expect(screen.getByRole("heading", { name: "1 voorwaarde blokkeert nieuwe taken" })).toBeInTheDocument();
    expect(screen.queryByText("Gereed")).not.toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Voorwaarden" })).toHaveTextContent("Hervat ‘Pause all nodes’ in Tdarr");
    expect(screen.queryByText("Eerst oplossen:")).not.toBeInTheDocument();
    expect(screen.getByText("Worker").closest("li")).toHaveTextContent("1 verwerkingsworker ingeschakeld");
  });

  it("treats a cache-triggered Tdarr-wide pause as a blocker until the latest preflight clears it", () => {
    const paused = workspace({ globalPause: { paused: true, reason: "cache", checkedAt: new Date().toISOString(), stale: false, error: null } });
    const resumed = workspace();
    const blocked = render(<ProcessingConditions tdarr={paused} />);
    // The blocked gate is named in the open list, with its reason (De plank: the full gate list is gone).
    expect(screen.getByText(/^Tdarr-transcodecache:/).closest("li")).toHaveTextContent("herstel de cacheblokkade in Tdarr");
    blocked.rerender(<ProcessingConditions tdarr={resumed} />);
    expect(screen.getByText("Nieuwe taken kunnen starten · 6 van 6 voorwaarden in orde")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /blokkeert nieuwe taken/ })).not.toBeInTheDocument();
  });

  it.each([
    ["missing", undefined],
    ["fetch failed", { paused: null, reason: null, checkedAt: new Date().toISOString(), stale: false, error: "De algemene Tdarr-pauze kon niet worden uitgelezen" }],
    ["stale", { paused: false, reason: null, checkedAt: new Date(Date.now() - 60_000).toISOString(), stale: true, error: "Verbinding mislukt" }],
  ])("never reports ready when the global pause read is %s", (_label, globalPause) => {
    render(<ProcessingConditions tdarr={workspace({ globalPause })} />);

    expect(screen.getByText("Controleren")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Verwerkingsvoorwaarden worden gecontroleerd" })).toBeInTheDocument();
    expect(screen.queryByText("Gereed")).not.toBeInTheDocument();
  });
});

describe("ProcessingConditions safety contract (spec 6.4)", () => {
  const expanded = () => {
    const line = screen.getByRole("list", { name: "Voorwaarden" });
    // Shown without interaction: not inside a disclosure.
    expect(line.closest("details")).toBeNull();
    expect(screen.queryByText(/van \d+ voorwaarden in orde/)).not.toBeInTheDocument();
    return line;
  };
  const pausedNode = { id: "node-1", name: "RTX 4080 Super", paused: true, workers: 1, activeWorkers: 0, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0, active: [] };

  it("keeps the blocker and its reason visible and puts the passing gates behind \"5 voorwaarden in orde\"", () => {
    render(<ProcessingConditions tdarr={workspace({ nodes: [pausedNode] })} />);
    const items = within(expanded()).getAllByRole("listitem");
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent("Worker: Tdarr-node is gepauzeerd");
    expect(items[0]).toHaveClass("ds-health__item--danger");
    // De plank: what is in order may fold away; what blocks never does.
    const passed = screen.getByText("5 voorwaarden in orde");
    expect(passed.closest("summary")).not.toBeNull();
    const more = passed.closest("details")!;
    expect(more).not.toHaveAttribute("open");
    expect(within(more).getAllByRole("listitem").map((item) => item.querySelector("strong")?.textContent)).toEqual(["Automatisering", "Algemene Tdarr-pauze", "Opslag", "Kwaliteitspoort", "Tijdvenster"]);
    expect(within(more).queryByText("Worker")).toBeNull();
  });

  it("opens what blocks, is unknown or waits, the blocker first, and folds only what is in order", () => {
    render(<ProcessingConditions tdarr={workspace({
      globalPause: { paused: null, reason: null, checkedAt: new Date().toISOString(), stale: false, error: "De algemene Tdarr-pauze kon niet worden uitgelezen" },
      nodes: [pausedNode],
      automation: { ...workspace().automation!, maintenanceActive: false },
    })} />);
    const items = within(expanded()).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("Worker: Tdarr-node is gepauzeerd");
    expect(items[0]).toHaveClass("ds-health__item--danger");
    for (const item of items) expect(item.closest("details")).toBeNull();
    expect(items.map((item) => item.textContent)).toEqual(expect.arrayContaining([expect.stringMatching(/^Algemene Tdarr-pauze:/), expect.stringMatching(/^Tijdvenster:/)]));
    const passed = screen.getByText(/^\d voorwaarden? in orde$/);
    expect(passed.closest("details")).not.toBeNull();
    expect(within(passed.closest("details")!).queryAllByText(/^(?:Worker|Tijdvenster|Algemene Tdarr-pauze)$/)).toHaveLength(0);
  });

  it("shows every condition in full when the live state is unknown", () => {
    render(<ProcessingConditions tdarr={null} />);
    const line = expanded();
    expect(within(line).getByText("Automatisering: Status nog niet bevestigd")).toBeVisible();
    expect(within(line).getByText("Worker: Workerstatus nog niet bevestigd")).toBeVisible();
    for (const item of within(line).getAllByRole("listitem")) expect(item).not.toHaveClass("ds-health__item--ok");
  });

  it("shows every condition in full when Tdarr is unreachable", () => {
    render(<ProcessingConditions tdarr={workspace({ reachable: false })} />);
    expect(within(expanded()).getByText("Automatisering: Status nog niet bevestigd")).toBeVisible();
  });

  it("shows every condition in full when automation is off", () => {
    render(<ProcessingConditions tdarr={workspace({ automation: { ...workspace().automation!, enabled: false } })} />);
    const line = expanded();
    expect(within(line).getByText("Automatisering: Nieuwe taken worden niet automatisch gestart")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Automatische verwerking staat uit" })).toBeVisible();
    expect(screen.getByText("Uit")).toBeVisible();
  });

  it("keeps the paused worker, storage, quality flow, global pause and time window separately named", () => {
    render(<ProcessingConditions tdarr={workspace({
      globalPause: { paused: true, reason: "manual", checkedAt: new Date().toISOString(), stale: false, error: null },
      nodes: [pausedNode],
      qualityReporting: { ready: false, configuredFlows: 1, requiredFlows: 2, missingLibraries: ["Films"], error: null },
      automation: { ...workspace().automation!, maintenanceActive: false, storage: { availableBytes: 500_000_000_000, totalBytes: 4_000_000_000_000, minimumFreeBytes: 536_870_912_000, reservedForBatchBytes: 20_000_000_000, safe: false } },
    })} />);
    const line = expanded();
    expect(screen.getByRole("heading", { name: "5 voorwaarden blokkeren nieuwe taken" })).toBeVisible();
    expect(within(line).getByText(/^Algemene Tdarr-pauze: Hervat/)).toBeVisible();
    expect(within(line).getByText(/^Opslag: .*56,9 GB tekort/)).toBeVisible();
    expect(within(line).getByText("Worker: Tdarr-node is gepauzeerd")).toBeVisible();
    expect(within(line).getByText("Kwaliteitspoort: Niet elke vereiste Flow kan veilig rapporteren")).toBeVisible();
    expect(within(line).getByText("Tijdvenster: Wacht op het ingestelde verwerkingstijdvenster")).toBeVisible();
    expect(within(line).getAllByRole("listitem").filter((item) => item.classList.contains("ds-health__item--danger"))).toHaveLength(5);
  });

  it("shows the last automation error even when every gate is ready", () => {
    render(<ProcessingConditions tdarr={workspace({ automation: { ...workspace().automation!, lastError: "Tdarr weigerde de overdracht" } })} />);
    expect(within(expanded()).getByText("Automatisering meldt: Tdarr weigerde de overdracht")).toBeVisible();
  });

  it("does not call the conditions ready while the automation reports an error", () => {
    render(<ProcessingConditions tdarr={workspace({ automation: { ...workspace().automation!, lastError: "Tdarr weigerde de overdracht" } })} />);
    expect(screen.queryByText("Gereed")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Verwerkingsvoorwaarden in orde" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Voorwaarden in orde, maar de automatisering meldt een fout" })).toBeInTheDocument();
    expect(screen.getByText("Controleren")).toBeInTheDocument();
  });
});
