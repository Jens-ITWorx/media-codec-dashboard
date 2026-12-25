import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SettingsWorkspace } from "../components/SettingsWorkspace";
import type { PlatformHealth } from "../components/AppShell";
import type { DashboardOperations, DashboardSyncState, DashboardWebhookEvent } from "../lib/types";

vi.mock("../components/OperationsConsole", () => ({
  OperationsConsole: () => <p>Lazy operations console content</p>,
}));
vi.mock("../components/AutomationAdministration", () => ({
  AutomationAdministration: () => <p>Lazy automation content</p>,
}));
vi.mock("../components/IntegrationDiagnostics", () => ({
  IntegrationDiagnostics: () => <p>Lazy diagnostics content</p>,
}));
vi.mock("../components/ReleaseIdentity", () => ({
  ReleaseIdentity: () => <p>Live applicatieversie</p>,
}));

// jsdom follows a click on an anchor link in a later task and then queues the `hashchange`; a browser sets the
// hash during the click. Tests wait for both, so a late event never lands in the next step or the next test.
async function settle(): Promise<void> {
  for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** A group link is named by its label and its status: "Imports (3 wachtend)". */
const group = (label: string): RegExp => new RegExp(`^${label}(?: [(].+[)])?$`);

async function follow(name: string): Promise<void> {
  fireEvent.click(screen.getByRole("link", { name: group(name) }));
  await act(settle);
}

afterEach(async () => {
  await settle();
  cleanup();
  window.history.replaceState({}, "", "/settings");
  await settle();
});

const sourceStatus = {
  trackedFiles: 0,
  webhookTotal: 0,
  webhookPending: 0,
  webhookProcessed: 0,
  webhookFailed: 0,
  latestNaturalWebhookAt: null,
  latestNaturalWebhookEventType: null,
  latestNaturalWebhookStatus: null,
  naturalWebhookProcessed: 0,
  testWebhookProcessed: 0,
  latestWebhookAt: null,
  latestWebhookEventType: null,
  latestWebhookStatus: null,
};

const operations: DashboardOperations = {
  runtime: {
    frontendPollMs: 15_000,
    fullResyncIntervalMs: 300_000,
    webhookPaths: { radarr: "/api/webhooks/radarr", sonarr: "/api/webhooks/sonarr" },
  },
  sources: { radarr: sourceStatus, sonarr: sourceStatus },
  webhooks: { total: 0, pending: 0, processed: 0, failed: 0, natural: 0, test: 0, recent: [] },
};

const syncState: DashboardSyncState = {
  status: "idle",
  lastFullSyncAt: null,
  lastSuccessfulUpdateAt: null,
  lastError: null,
};

function event(id: number, overrides: Partial<DashboardWebhookEvent> = {}): DashboardWebhookEvent {
  return {
    eventKind: "natural",
    eventType: "Download",
    externalId: `episode:${id}`,
    id,
    mediaPath: `/tv/Show/Show - ${id}.mkv`,
    mediaTitle: `Show · aflevering ${id}`,
    processedAt: "2026-11-12T01:14:02.000Z",
    processingDurationMs: 2000,
    receivedAt: "2026-11-12T01:14:00.000Z",
    source: "sonarr",
    status: "processed",
    ...overrides,
  } as DashboardWebhookEvent;
}

function renderSettings(overrides: { onRefresh?: () => void; operations?: DashboardOperations; platformHealth?: PlatformHealth; refreshing?: boolean } = {}) {
  return render(
    <SettingsWorkspace
      fetchedAt={null}
      onRefresh={overrides.onRefresh ?? (() => undefined)}
      operations={overrides.operations ?? operations}
      platformHealth={overrides.platformHealth ?? "ready"}
      priorityCount={0}
      refreshing={overrides.refreshing ?? false}
      syncState={syncState}
    />,
  );
}

describe("SettingsWorkspace hash navigation", () => {
  it.each([
    ["runtime", "Runtimeprofiel"],
    ["sources", "Bronnen"],
    ["webhook-endpoints", "Webhook-endpoints"],
    ["webhook-activity", "Webhookactiviteit"],
  ])("maps the legacy #%s anchor to Imports", async (legacyHash, heading) => {
    window.history.replaceState({}, "", `/settings#${legacyHash}`);

    renderSettings();

    expect(screen.getByRole("link", { name: group("Imports") })).toHaveAttribute("aria-current", "page");
    expect(await screen.findByRole("heading", { name: heading })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Apparaten" })).not.toBeInTheDocument();
    // The old anchor still exists as an id on its part of the group.
    expect(document.getElementById(legacyHash)).toContainElement(screen.getByRole("heading", { name: heading }));
  });

  it.each(["operations", "notifications"]) ("opens lazy operations when the hash changes to #%s", async (section) => {
    window.history.replaceState({}, "", "/settings#devices");
    renderSettings();

    expect(screen.queryByText("Lazy operations console content")).not.toBeInTheDocument();
    window.history.replaceState({}, "", `/settings#${section}`);
    window.dispatchEvent(new HashChangeEvent("hashchange"));

    expect(await screen.findByText("Lazy operations console content")).toBeVisible();
    expect(screen.getByRole("link", { name: group(section === "operations" ? "Beheer en herstel" : "Meldingen") })).toHaveAttribute("aria-current", "page");
  });

  it.each([
    ["devices", "Apparaten", "Apparaten"],
    ["automation", "Automatisering", "Automatisering"],
    ["preferences", "Weergave", "Weergave"],
    ["integrations", "Verbindingen", "Verbindingen"],
    ["source-monitoring", "Imports", "Imports"],
    ["notifications", "Meldingen", "Meldingen"],
    ["operations", "Beheer en herstel", "Beheer en herstel"],
  ])("opens the group of #%s and no other", (hash, link, heading) => {
    window.history.replaceState({}, "", `/settings#${hash}`);

    renderSettings();

    expect(screen.getByRole("link", { name: group(link) })).toHaveAttribute("aria-current", "page");
    expect(screen.getAllByRole("link", { current: "page" })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 2, name: heading })).toBeVisible();
    // Exactly one group is shown; the others are hidden, not removed from the anchors.
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(1);
    expect(document.getElementById(hash === "notifications" ? "operations" : hash)).not.toBeNull();
  });

  it("falls back to Apparaten for an unknown anchor", () => {
    window.history.replaceState({}, "", "/settings#does-not-exist");

    renderSettings();

    expect(screen.getByRole("link", { name: group("Apparaten") })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Afspeelcompatibiliteit bekijken" })).toHaveAttribute("href", "/quality?view=playback");
  });
});

describe("SettingsWorkspace screen", () => {
  it("names the page once and states source health, waiting events and the last sync under it", () => {
    renderSettings({ operations: { ...operations, webhooks: { ...operations.webhooks, pending: 3 } } });

    const heading = screen.getByRole("heading", { level: 1, name: "Instellingen" });
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    const header = heading.closest("header")!;
    expect(header).toHaveTextContent("Bronstatus: gezond");
    expect(header).toHaveTextContent("3 wachtende events");
    // No sync is known: the word, never a made-up moment.
    expect(header).toHaveTextContent("laatste sync: Onbekend");
  });

  it.each([
    ["attention", "Bronstatus: aandacht"],
    ["syncing", "Bronstatus: bezig"],
    ["unknown", "Bronstatus: onbekend"],
  ] as const)("says the %s source health in words", (platformHealth, text) => {
    renderSettings({ platformHealth });

    expect(screen.getByRole("heading", { level: 1, name: "Instellingen" }).closest("header")).toHaveTextContent(text);
  });

  it("refreshes on request and blocks a second request while one runs", () => {
    const onRefresh = vi.fn();
    const view = renderSettings({ onRefresh });

    fireEvent.click(screen.getByRole("button", { name: "Vernieuwen" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    view.unmount();
    renderSettings({ onRefresh, refreshing: true });
    expect(screen.getByRole("button", { name: "Vernieuwen…" })).toBeDisabled();
  });

  it("lists the seven groups as links, with a status only where there is something to look at", () => {
    renderSettings({ operations: { ...operations, webhooks: { ...operations.webhooks, pending: 3 } }, platformHealth: "attention" });

    const nav = screen.getByRole("navigation", { name: "Instellingensecties" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["#devices", "#automation", "#preferences", "#integrations", "#source-monitoring", "#notifications", "#operations"]);
    // The status is part of the accessible name: a screen reader hears "3 wachtend" with the group, not only the label.
    expect(links.map((link) => link.getAttribute("aria-label") ?? link.textContent)).toEqual(["Apparaten", "Automatisering", "Weergave", "Verbindingen (Aandacht nodig)", "Imports (3 wachtend)", "Meldingen", "Beheer en herstel"]);
    expect(within(nav).getByText("3 wachtend")).toBeInTheDocument();
    expect(within(nav).getByText("Aandacht nodig")).toBeInTheDocument();
  });

  it("leaves the list quiet when everything is in order", () => {
    renderSettings({ operations: { ...operations, webhooks: { ...operations.webhooks, pending: 0 } }, platformHealth: "ready" });

    const nav = screen.getByRole("navigation", { name: "Instellingensecties" });
    expect(within(nav).getAllByRole("link").map((link) => link.textContent)).toEqual(["Apparaten", "Automatisering", "Weergave", "Verbindingen", "Imports", "Meldingen", "Beheer en herstel"]);
    expect(nav.querySelector(".ins-nav__status")).toBeNull();
  });

  it("has the seven parts of De plank, on the anchors they always had, with waiting events and attention in view", () => {
    renderSettings({ operations: { ...operations, webhooks: { ...operations.webhooks, pending: 3 } }, platformHealth: "attention" });

    const nav = screen.getByRole("navigation", { name: "Instellingensecties" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((link) => link.querySelector(".ins-nav__name")?.textContent)).toEqual(["Apparaten", "Automatisering", "Weergave", "Verbindingen", "Imports", "Meldingen", "Beheer en herstel"]);
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["#devices", "#automation", "#preferences", "#integrations", "#source-monitoring", "#notifications", "#operations"]);
    // What asks for a look stays in the list itself, as words, not only inside the chosen part.
    expect(within(links[4]!).getByText("3 wachtend")).toBeVisible();
    expect(within(links[3]!).getByText("Aandacht nodig")).toBeVisible();
    // Each part says in one line what it is for, under its name.
    expect(screen.getByRole("heading", { level: 2, name: "Apparaten" }).closest(".ins-group__head")).toHaveTextContent("Dolby Vision");
  });

  it("switches the group when a link in the list is chosen", async () => {
    renderSettings();

    expect(screen.getByRole("heading", { name: "Apparaten" })).toBeVisible();
    await follow("Imports");

    expect(screen.getByRole("link", { name: group("Imports") })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("heading", { name: "Runtimeprofiel" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Apparaten" })).not.toBeInTheDocument();

    await follow("Weergave");
    // The list is made of real anchor links: the address follows, so back, forward and a shared link keep working.
    expect(window.location.hash).toBe("#preferences");
    expect(screen.getByRole("heading", { level: 2, name: "Weergave" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Standaard herstellen" })).toBeVisible();
  });

  it("loads automation and diagnostics only for their own group", async () => {
    renderSettings();

    expect(screen.queryByText("Lazy automation content")).not.toBeInTheDocument();
    expect(screen.queryByText("Lazy diagnostics content")).not.toBeInTheDocument();

    await follow("Automatisering");
    expect(await screen.findByText("Lazy automation content")).toBeVisible();
    expect(screen.queryByText("Lazy diagnostics content")).not.toBeInTheDocument();

    await follow("Verbindingen");
    expect(await screen.findByText("Lazy diagnostics content")).toBeVisible();
    expect(screen.queryByText("Lazy automation content")).not.toBeInTheDocument();
  });

  it("mounts the operations console only after its group is chosen and drops it when the operator closes it", async () => {
    renderSettings();

    expect(screen.queryByText("Lazy operations console content")).not.toBeInTheDocument();
    await follow("Imports");
    expect(screen.queryByText("Lazy operations console content")).not.toBeInTheDocument();

    await follow("Beheer en herstel");
    expect(await screen.findByText("Lazy operations console content")).toBeVisible();
    const gate = document.getElementById("operations") as HTMLDetailsElement;
    expect(gate.tagName).toBe("DETAILS");
    expect(gate).toHaveAttribute("open");
    expect(within(gate).getByText("Geopend")).toBeInTheDocument();

    gate.open = false;
    fireEvent(gate, new Event("toggle"));
    expect(screen.queryByText("Lazy operations console content")).not.toBeInTheDocument();
    expect(within(gate).getByText("Op aanvraag")).toBeInTheDocument();
  });

  it("keeps the platform version reachable under the list", () => {
    renderSettings();

    expect(screen.getByText("Over dit platform").closest("details")).toContainElement(screen.getByText("Live applicatieversie"));
  });
});

describe("SettingsWorkspace sources and events", () => {
  function open(custom: DashboardOperations) {
    window.history.replaceState({}, "", "/settings#source-monitoring");
    return renderSettings({ operations: custom });
  }

  it("shows the runtime profile, both sources and the webhook addresses", () => {
    open({
      ...operations,
      sources: {
        radarr: sourceStatus,
        sonarr: { ...sourceStatus, latestNaturalWebhookEventType: "Download", latestWebhookEventType: "Test", latestWebhookStatus: "processed", naturalWebhookProcessed: 412, testWebhookProcessed: 3, trackedFiles: 31_204 },
      },
    });

    expect(screen.getByRole("heading", { level: 2, name: "Imports" })).toBeVisible();
    // The parts stand in the order the screen always showed them; the markup now carries that order itself.
    expect(screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual(["Bronnen", "Runtimeprofiel", "Webhook-endpoints", "Webhookactiviteit"]);
    expect(screen.getByText("15 sec fallback-poll")).toBeInTheDocument();
    expect(screen.getByText("5 min geplande controle")).toBeInTheDocument();
    const sonarr = screen.getByRole("heading", { name: "Sonarr" }).closest("article")!;
    expect(within(sonarr).getByText("Verwerkt")).toBeInTheDocument();
    // The latest event types are named in Dutch; a source without events keeps its own wording.
    expect(within(sonarr).getByText("Testbericht")).toBeInTheDocument();
    expect(within(sonarr).getByText("Bestand geïmporteerd")).toBeInTheDocument();
    expect(within(sonarr).getByText("31.204")).toBeInTheDocument();
    expect(within(sonarr).getByText("412 / 3")).toBeInTheDocument();
    const radarr = screen.getByRole("heading", { name: "Radarr" }).closest("article")!;
    expect(within(radarr).getByText("Nog geen activiteit")).toBeInTheDocument();
    expect(within(radarr).getByText("Nog geen events")).toBeInTheDocument();
    expect(within(radarr).getByText("Nog geen natuurlijke events")).toBeInTheDocument();
    expect(screen.getByText(/\/api\/webhooks\/sonarr$/)).toBeInTheDocument();
    expect(screen.getByText(/\/api\/webhooks\/radarr$/)).toBeInTheDocument();
    expect(screen.getByText("Alleen-lezen connectoren blijven server-side; API-sleutels komen nooit in de frontend.")).toBeInTheDocument();
  });

  it("shows a dash, never 0, for counts the payload does not carry", () => {
    const { naturalWebhookProcessed: _natural, testWebhookProcessed: _test, ...withoutSplit } = sourceStatus;
    const { natural: _n, test: _t, ...webhooks } = operations.webhooks;
    open({ ...operations, sources: { radarr: withoutSplit, sonarr: withoutSplit }, webhooks });

    expect(screen.getAllByText("— / —")).toHaveLength(2);
    expect(screen.getByText("— natuurlijk")).toBeInTheDocument();
    expect(screen.getByText("— test")).toBeInTheDocument();
    expect(screen.getByText("0 totaal")).toBeInTheDocument();
  });

  it("shows a real 0 from the payload as 0, not as a dash", () => {
    open(operations);

    expect(screen.getAllByText("0 / 0")).toHaveLength(2);
    expect(screen.getByText("0 natuurlijk")).toBeInTheDocument();
    expect(screen.getByText("0 test")).toBeInTheDocument();
    expect(screen.queryByText("— / —")).not.toBeInTheDocument();
  });

  it("explains an empty activity list", () => {
    open(operations);

    expect(screen.getByText("Nog geen webhookactiviteit ontvangen")).toBeInTheDocument();
    expect(screen.getByText("De geplande synchronisatie houdt de cache intussen actueel.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /recente events tonen/ })).not.toBeInTheDocument();
  });

  it("lists recent events with their outcome in words and shows the rest on request", () => {
    const recent = [
      event(1, { eventKind: "test", mediaPath: undefined, mediaTitle: undefined, eventType: "Test", status: "failed", processedAt: null, processingDurationMs: null }),
      event(2), event(3, { status: "pending" }), event(4), event(5), event(6), event(7),
    ];
    open({ ...operations, webhooks: { total: 7, pending: 1, processed: 5, failed: 1, natural: 6, test: 1, recent } });

    const activity = document.getElementById("webhook-activity")!;
    expect(within(activity).getByText("7 totaal")).toBeInTheDocument();
    expect(within(activity).getByText("5 verwerkt")).toBeInTheDocument();
    expect(within(activity).getByText("1 mislukt")).toBeInTheDocument();
    expect(within(activity).getByText("1 wachtend")).toBeInTheDocument();
    expect(within(activity).getByText("6 natuurlijk")).toBeInTheDocument();
    expect(within(activity).getByText("1 test")).toBeInTheDocument();

    expect(within(activity).getAllByRole("article")).toHaveLength(5);
    const failed = within(activity).getAllByRole("article")[0]!;
    expect(within(failed).getByText("Mislukt")).toBeInTheDocument();
    expect(within(failed).getByText("Testevent")).toBeInTheDocument();
    expect(within(failed).getByText("Ouder event zonder bestandscontext")).toBeInTheDocument();
    // The event type is named in Dutch; without a media title that name is the heading of the event.
    expect(failed).toHaveTextContent("Sonarr · Testbericht");
    expect(failed.querySelector("strong")).toHaveTextContent(/^Testbericht$/);
    expect(activity).not.toHaveTextContent(/\bDownload\b/);
    expect(failed).not.toHaveTextContent("Verwerkt ");
    const processed = within(activity).getAllByRole("article")[1]!;
    expect(within(processed).getByText("Show · aflevering 2")).toBeInTheDocument();
    expect(within(processed).getByText("/tv/Show/Show - 2.mkv")).toBeInTheDocument();
    expect(within(processed).getByText("Natuurlijk event")).toBeInTheDocument();
    expect(within(processed).getByText("Verwerkt")).toBeInTheDocument();
    expect(processed).toHaveTextContent("2000 ms");
    expect(within(within(activity).getAllByRole("article")[2]!).getByText("Wachtend")).toBeInTheDocument();

    const toggle = within(activity).getByRole("button", { name: "Alle 7 recente events tonen" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(within(activity).getAllByRole("article")).toHaveLength(7);
    expect(within(activity).getByRole("button", { name: "Minder events tonen" })).toHaveAttribute("aria-expanded", "true");
  });
});
