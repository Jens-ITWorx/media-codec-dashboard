import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OperationsConsole, type OperationsPayload } from "../components/OperationsConsole";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function operationsPayload(backlogCountThreshold: number, running: boolean): OperationsPayload {
  return {
    backups: [],
    notifications: [],
    notificationRules: { backlogCountThreshold, syncFailureEnabled: true, updatedAt: null },
    security: {
      accessTokenConfigured: true,
      webhookSecretConfigured: true,
      publicBaseUrlConfigured: true,
      tlsConfigured: true,
      reverseProxyConfigured: true,
    },
    sync: {
      running,
      runs: [{
        id: 1,
        trigger: "manual",
        status: running ? "running" : "completed",
        startedAt: "2026-08-23T12:00:00.000Z",
        completedAt: running ? null : "2026-08-23T12:01:00.000Z",
        importedCount: running ? null : 12,
        warningCount: 0,
      }],
    },
    trends: [],
    integrations: { conversion: { configured: false }, audit: [] },
    sourceInstances: [],
  };
}

describe("OperationsConsole", () => {
  it("polls lightweight sync status without overwriting an unsaved notification draft", async () => {
    let runPoll: (() => void) | null = null;
    const nativeSetTimeout = window.setTimeout.bind(window);
    vi.spyOn(window, "setTimeout").mockImplementation(((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      if (timeout === 10_000 && typeof handler === "function") {
        runPoll = handler as () => void;
        return 77;
      }
      return nativeSetTimeout(handler, timeout, ...args);
    }) as typeof window.setTimeout);

    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: true, json: async () => operationsPayload(10, true) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ sync: operationsPayload(10, false).sync }) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => operationsPayload(99, false) } as Response);

    render(<OperationsConsole />);
    const thresholdInput = await screen.findByRole("spinbutton", { name: /Meld wanneer de niet-AV1-inventaris/i });
    expect(thresholdInput).toHaveValue(10);
    await waitFor(() => expect(runPoll).not.toBeNull());

    fireEvent.change(thresholdInput, { target: { value: "25" } });
    expect(thresholdInput).toHaveValue(25);

    await act(async () => {
      runPoll?.();
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

    expect(fetchMock.mock.calls.map(([input]) => input)).toEqual([
      "/api/operations",
      "/api/operations/status",
      "/api/operations",
    ]);
    expect(thresholdInput).toHaveValue(25);
    expect(screen.getByRole("button", { name: "Regels opslaan" })).toBeEnabled();
  });
  it("says the status of a sync run and the severity of an alert in words, not only with a dot", async () => {
    // Slice 9: the dot differs in shape and colour per status; a screen reader got nothing. The word is visually
    // hidden, the dot and everything else in the two lists stay as they were.
    const payload = operationsPayload(10, false);
    const run = payload.sync.runs[0]!;
    payload.sync.runs = [
      { ...run, id: 1, status: "succeeded", trigger: "nachtelijk" },
      { ...run, id: 2, status: "degraded", trigger: "handmatig" },
      { ...run, id: 3, status: "failed", trigger: "webhook" },
      { ...run, id: 4, status: "running", trigger: "opstart", importedCount: null },
      { ...run, id: 5, status: "paused-by-future-version", trigger: "onbekend" },
    ];
    payload.notifications = [
      { id: 1, severity: "critical", title: "Sync mislukt", message: "Radarr is onbereikbaar.", createdAt: "2026-08-23T12:00:00.000Z", acknowledgedAt: null },
      { id: 2, severity: "warning", title: "Inventaris groeit", message: "Meer dan 10 bestanden.", createdAt: "2026-08-23T12:00:00.000Z", acknowledgedAt: null },
      { id: 3, severity: "info", title: "Backup gemaakt", message: "Herstelpunt opgeslagen.", createdAt: "2026-08-23T12:00:00.000Z", acknowledgedAt: null },
      { id: 4, severity: "new-level", title: "Onbekend niveau", message: "Nog niet benoemd.", createdAt: "2026-08-23T12:00:00.000Z", acknowledgedAt: null },
    ];
    vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, json: async () => payload } as Response);

    render(<OperationsConsole />);
    const runs = (await screen.findByRole("heading", { name: "Recente synchronisaties" })).closest("article")!;
    const word = (text: string, scope: HTMLElement) => within(scope).getByText(text, { selector: ".sr-only" });
    expect(word("Geslaagd", within(runs).getByText("nachtelijk").closest("div")!)).toBeInTheDocument();
    expect(word("Geslaagd met waarschuwingen", within(runs).getByText("handmatig").closest("div")!)).toBeInTheDocument();
    expect(word("Mislukt", within(runs).getByText("Webhook").closest("div")!)).toBeInTheDocument();
    expect(word("Bezig", within(runs).getByText("opstart").closest("div")!)).toBeInTheDocument();
    // An unknown status is said to be unknown, never guessed.
    expect(word("Status onbekend", within(runs).getByText("onbekend").closest("div")!)).toBeInTheDocument();
    // The dot itself is still there, with its class per status.
    expect(runs.querySelectorAll(".ins-dot")).toHaveLength(5);
    expect(runs.querySelector(".ins-dot--failed")).not.toBeNull();

    // Afwerking slice 6: the separate "Aandacht" list repeated the notifications; they are only in the one list now,
    // open ones with their severity word, informational ones under "Recente gebeurtenissen".
    expect(screen.queryByRole("heading", { name: "Aandacht" })).toBeNull();
    const alerts = screen.getByRole("list", { name: "Open meldingen" });
    expect(word("Kritiek", within(alerts).getByText("Sync mislukt").closest("li")!)).toBeInTheDocument();
    expect(word("Aandacht", within(alerts).getByText("Inventaris groeit").closest("li")!)).toBeInTheDocument();
    // An unknown severity is said to be unknown and stays open, never guessed to be informational.
    expect(word("Ernst onbekend", within(alerts).getByText("Onbekend niveau").closest("li")!)).toBeInTheDocument();
    expect(alerts.querySelectorAll(".ins-dot")).toHaveLength(3);
    expect(within(screen.getByText(/Recente gebeurtenissen/).closest("details")!).getByText("Backup gemaakt")).toBeInTheDocument();
    // Without a count the visible value is the Dutch word too, never the raw status; a counted run keeps its count.
    const value = (trigger: string) => within(runs).getByText(trigger).closest("div")!.querySelector("b")!;
    expect(value("opstart")).toHaveTextContent(/^Bezig$/);
    expect(value("nachtelijk")).toHaveTextContent(/^12 ingelezen$/);
    expect(runs).not.toHaveTextContent(/running|succeeded|degraded|failed/);
    // The newest run is the "Laatste sync" tile: a word, not "succeeded".
    const latest = screen.getByText("Laatste sync").closest("article")!;
    expect(within(latest).getByText("Geslaagd")).toBeInTheDocument();
    expect(latest).not.toHaveTextContent("succeeded");
  });
  it("shows a stored English notification title in Dutch by its kind in the open list", async () => {
    const payload = operationsPayload(10, false);
    payload.notifications = [
      { id: 1, kind: "backlog-threshold", severity: "warning", title: "Conversion backlog threshold reached", message: "12 files need conversion; threshold is 10.", createdAt: "2026-08-23T12:00:00.000Z", acknowledgedAt: null } as OperationsPayload["notifications"][number],
    ];
    vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, json: async () => payload } as Response);

    render(<OperationsConsole />);
    const alerts = await screen.findByRole("list", { name: "Open meldingen" });
    expect(within(alerts).getByText("Inventarisdrempel bereikt")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("Conversion backlog threshold reached");
  });
  it("says a running sync once to a screen reader and keeps the visible word", async () => {
    // The status word is in the visually hidden span; without a count the visible value repeats it.
    const payload = operationsPayload(10, false);
    const run = payload.sync.runs[0]!;
    payload.sync.runs = [
      { ...run, id: 1, status: "running", trigger: "startup", importedCount: null },
      { ...run, id: 2, status: "succeeded", trigger: "scheduled", importedCount: 12 },
    ];
    vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, json: async () => payload } as Response);

    render(<OperationsConsole />);
    const runs = (await screen.findByRole("heading", { name: "Recente synchronisaties" })).closest("article")!;
    const row = (trigger: string) => within(runs).getByText(trigger).closest("div")!;
    const heard = (scope: HTMLElement, text: string) => within(scope).getAllByText(text).filter((node) => !node.closest('[aria-hidden="true"]'));
    expect(within(row("Bij opstart")).getAllByText("Bezig")).toHaveLength(2);
    expect(heard(row("Bij opstart"), "Bezig")).toHaveLength(1);
    expect(row("Bij opstart").querySelector("b")).toHaveTextContent(/^Bezig$/);
    // A count is information of its own and stays announced.
    expect(row("Gepland").querySelector("b")).not.toHaveAttribute("aria-hidden");
    expect(heard(row("Gepland"), "12 ingelezen")).toHaveLength(1);
  });
  it("uses plain Dutch for the sync tile, the alert rule and the conversion integration", async () => {
    const tdarr = operationsPayload(10, false);
    tdarr.sync.runs = [];
    tdarr.integrations = { conversion: { configured: true, mode: "tdarr" }, audit: [] };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, json: async () => tdarr } as Response);

    const first = render(<OperationsConsole />);
    const integrations = () => screen.getByRole("heading", { name: "Integraties" }).closest("article")!;
    await screen.findByRole("heading", { name: "Integraties" });
    expect(within(screen.getByText("Laatste sync").closest("article")!).getByText("Nog geen sync")).toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "Meld wanneer de niet-AV1-inventaris dit aantal bereikt" })).toBeInTheDocument();
    expect(integrations()).toHaveTextContent("Rechtstreeks");
    expect(integrations()).toHaveTextContent("Rechtstreeks beheer");
    first.unmount();

    const webhook = operationsPayload(10, false);
    webhook.integrations = { conversion: { configured: true, mode: "webhook" }, audit: [] };
    fetchMock.mockResolvedValue({ ok: true, json: async () => webhook } as Response);
    const second = render(<OperationsConsole />);
    await screen.findByRole("heading", { name: "Integraties" });
    expect(integrations()).toHaveTextContent("Optioneel");
    expect(integrations()).toHaveTextContent("Overdracht via webhook (oude koppeling)");
    second.unmount();

    const none = operationsPayload(10, false);
    fetchMock.mockResolvedValue({ ok: true, json: async () => none } as Response);
    render(<OperationsConsole />);
    await screen.findByRole("heading", { name: "Integraties" });
    expect(integrations()).toHaveTextContent("Niet geconfigureerd");
    expect(document.body).not.toHaveTextContent(/non-AV1|Legacy handoff|Opt-in|Geen runs|\bitems\b|Direct/);
  });
  it("reports a refused threshold, a failed save and an incomplete answer in Dutch", async () => {
    const loaded = { ...operationsPayload(10, false), trends: [{ date: "2026-08-22", total: 10, av1: 4, backlogSizeBytes: 1 }, { date: "2026-08-23", total: 10, av1: 5, backlogSizeBytes: 1 }] };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: true, json: async () => loaded } as Response);
    const first = render(<OperationsConsole />);
    const threshold = await screen.findByRole("spinbutton", { name: /Meld wanneer/ });
    expect(screen.getByRole("img", { hidden: true, name: "AV1-verloop van de bibliotheek" })).toBeInTheDocument();
    fireEvent.change(threshold, { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Regels opslaan" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("De inventarisdrempel moet een positief geheel getal zijn.");
    // Nothing was sent for a refused value.
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.change(threshold, { target: { value: "25" } });
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) } as Response);
    fireEvent.click(screen.getByRole("button", { name: "Regels opslaan" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("De meldingsregels konden niet worden opgeslagen."));
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/operations/notification-rules");
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: "PUT", body: JSON.stringify({ backlogCountThreshold: 25, syncFailureEnabled: true }) });
    first.unmount();

    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ backups: [] }) } as Response);
    render(<OperationsConsole />);
    expect(await screen.findByRole("alert")).toHaveTextContent("De beheerinformatie is onvolledig");
  });
  it("names an unknown sync status as unknown and the known triggers in Dutch", async () => {
    const payload = operationsPayload(10, false);
    const run = payload.sync.runs[0]!;
    payload.sync.runs = [
      { ...run, id: 1, status: "paused-by-future-version", trigger: "manual", importedCount: null },
      { ...run, id: 2, status: "succeeded", trigger: "scheduled" },
      { ...run, id: 3, status: "succeeded", trigger: "startup" },
      { ...run, id: 4, status: "succeeded", trigger: "webhook" },
      { ...run, id: 5, status: "succeeded", trigger: "new-trigger" },
    ];
    vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, json: async () => payload } as Response);

    render(<OperationsConsole />);
    const runs = (await screen.findByRole("heading", { name: "Recente synchronisaties" })).closest("article")!;
    expect(within(runs).getByText("Handmatig").closest("div")!.querySelector("b")).toHaveTextContent(/^Status onbekend$/);
    expect(within(screen.getByText("Laatste sync").closest("article")!).getByText("Status onbekend")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("paused-by-future-version");
    for (const word of ["Gepland", "Bij opstart", "Webhook"]) expect(within(runs).getByText(word)).toBeInTheDocument();
    // A trigger this version does not know stays what the server said; nothing is invented for it.
    expect(within(runs).getByText("new-trigger")).toBeInTheDocument();
    expect(runs).not.toHaveTextContent(/manual|scheduled|startup/);
  });
});
