import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ProcessingRecovery } from "../components/ProcessingRecovery";
import { ProcessingWorkspace } from "../components/ProcessingWorkspace";
import { apiFetch } from "../lib/auth";
vi.mock("../lib/auth", async (load) => ({ ...await load<typeof import("../lib/auth")>(), apiFetch: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); window.history.replaceState({}, "", "/"); });
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const item = (i: number, status = "eligible") => ({ mediaId: i + 1, failedRunId: `failed-${i}`, title: `Film ${i}`, tdarrPath: `/mnt/Film ${i}.mkv`, sourcePath: `/Films/${i}.mkv`, status, reason: "Beoordeling", recoveryStatus: null });
const retryState = { recoveries: [{ status: "pending" }], paused: false };

it("keeps recovery discoverable while the operational list shows activity instead of the queue tab", () => {
  vi.mocked(apiFetch).mockResolvedValue(response(retryState));
  render(<ProcessingWorkspace data={null} error={null} loading={false} />);
  expect(screen.getByRole("tab", { name: /Actief/ })).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: /Wachtrij/ })).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: /Verifiëren/ })).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: /^Problemen/ })).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: /Recent/ })).toBeInTheDocument();
  expect(screen.getByRole("tablist", { name: "Verwerkingsoverzicht" }).parentElement).toHaveClass("processing-workspace-tabs");
  fireEvent.click(screen.getByRole("button", { name: /Fouten en herstel/ }));
  expect(screen.getByRole("tab", { name: /^Problemen/ })).toHaveAttribute("aria-selected", "true");
  expect(document.querySelector(".processing-attention-grid")!.compareDocumentPosition(document.querySelector("#processing-recovery")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByRole("button", { name: "Fouten opnieuw beoordelen" })).toBeVisible();
});

it("polls the recovery queue once for the counts under Problemen and the history under Beheer", async () => {
  const recoveryProgress = { total: 5, counts: { pending: 1, completed: 4 }, checkedAt: "2026-11-18T12:00:00Z", items: [] };
  vi.mocked(apiFetch).mockImplementation(async (url) => String(url).endsWith("quality-retries") ? response({ ...retryState, recoveryProgress }) : response({ items: [] }));
  render(<ProcessingWorkspace data={null} error={null} loading={false} />);
  fireEvent.click(screen.getByRole("tab", { name: /^Beheer/ }));
  expect(await screen.findByText(/Herstelgeschiedenis: 5 opgeslagen aanvragen/)).toBeVisible();
  fireEvent.click(screen.getByRole("tab", { name: /^Problemen/ }));
  expect(screen.getByText(/1 wachten op toelating/)).toBeVisible();
  expect(vi.mocked(apiFetch).mock.calls.filter(([url]) => String(url).endsWith("quality-retries"))).toHaveLength(1);
});

it("keeps the all-time recovery cohort closed by default and labels its snapshot scope", async () => {
  const recoveryProgress = { total: 396, counts: { pending: 100, submitted: 80, processing: 1, verifying: 10, completed: 150, retained: 30, failed: 20, indeterminate: 2, superseded: 2, unknown: 1 },
    checkedAt: "2026-10-11T12:00:00Z", items: [{ requestId: "recovery:1", title: "Herstelde film", sourcePath: "/Films/film.mkv", outcome: "completed" }] };
  vi.mocked(apiFetch).mockImplementation(async () => response({ ...retryState, recoveryProgress }));
  const view = render(<ProcessingRecovery />);
  const cohort = await screen.findByText(/Herstelgeschiedenis: 396 opgeslagen aanvragen/);
  expect(cohort.closest("details")).not.toHaveAttribute("open");
  expect(screen.getByText(/Actuele herstelwachtrij ontvangen .*: 1 wachten op toelating/)).toBeInTheDocument();
  fireEvent.click(cohort);
  expect(screen.getByText("Actie nodig").nextElementSibling).toHaveTextContent("20");
  expect(screen.getByText("Geverifieerd", { selector: "dt" }).nextElementSibling).toHaveTextContent("150");
  expect(screen.getByText("Behouden", { selector: "dt" }).nextElementSibling).toHaveTextContent("30");
  expect(screen.getByText(/In wachtrij betekent nog niet gestart/)).toBeInTheDocument();
  view.unmount();
  render(<ProcessingRecovery />);
  const remountedCohort = await screen.findByText(/Herstelgeschiedenis: 396 opgeslagen aanvragen/);
  fireEvent.click(remountedCohort);
  fireEvent.click(screen.getByText("Bekijk de 1 recentste aanvragen"));
  expect(screen.getByText("Herstelde film")).toBeVisible();
});

it("previews all 396 files before confirmation and schedules only eligible items in bounded batches", async () => {
  const items = Array.from({ length: 396 }, (_, i) => item(i, i < 250 ? "eligible" : i < 300 ? "requested" : i < 350 ? "retained" : "blocked"));
  vi.mocked(apiFetch).mockImplementation(async (url, options) => {
    if (String(url).endsWith("quality-retries")) return response(retryState);
    if (String(url).endsWith("recovery-review")) return response({ items, total: 396, checkedAt: "2026-10-03T20:00:00Z" });
    const body = JSON.parse(String(options?.body));
    expect(body.confirm).toBe("RETRY");
    expect(body.items.length).toBeLessThanOrEqual(100);
    return response({ requests: body.items }, 202);
  });
  const onMutated = vi.fn();
  render(<ProcessingRecovery onMutated={onMutated} />);
  await screen.findByText(/1 wachten op toelating/);
  fireEvent.click(screen.getByRole("button", { name: "Fouten opnieuw beoordelen" }));
  await screen.findByText("396 bestanden", { selector: "strong" });
  expect(vi.mocked(apiFetch).mock.calls.some(([, opts]) => opts?.method === "POST")).toBe(false);
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "250 bestanden opnieuw inplannen" }));
  await screen.findByText(/250 bestanden opnieuw ingepland/);
  const posts = vi.mocked(apiFetch).mock.calls.filter(([, opts]) => opts?.method === "POST");
  expect(posts.map(([, opts]) => JSON.parse(String(opts?.body)).items.length)).toEqual([100, 100, 50]);
  expect(posts.flatMap(([, opts]) => JSON.parse(String(opts?.body)).items).map(x => x.mediaId)).toEqual(Array.from({ length: 250 }, (_, i) => i + 1));
  // The strip, the sentence and Te doen are read again right away, once for the whole schedule.
  await waitFor(() => expect(onMutated).toHaveBeenCalledTimes(1));
});

it("stops after a failed batch, keeps confirmed progress and requires a fresh review before another attempt", async () => {
  let posts = 0;
  vi.mocked(apiFetch).mockImplementation(async (url, opts) => {
    if (String(url).endsWith("quality-retries")) return response(retryState);
    if (String(url).endsWith("recovery-review")) return response({ items: Array.from({ length: 250 }, (_, i) => item(i)), total: 250 });
    if (String(url).endsWith("recovery-review/last")) return response({ review: null });
    return ++posts === 1 ? response({ requests: Array.from({ length: 100 }) }, 202) : response({ error: "Bron gewijzigd" }, 409);
  });
  const onMutated = vi.fn();
  render(<ProcessingRecovery onMutated={onMutated} />);
  fireEvent.click(screen.getByRole("button", { name: "Fouten opnieuw beoordelen" }));
  await screen.findByRole("button", { name: "250 bestanden opnieuw inplannen" });
  fireEvent.click(screen.getByRole("button", { name: "250 bestanden opnieuw inplannen" }));
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/100.*Bron gewijzigd/));
  expect(posts).toBe(2);
  expect(screen.queryByRole("button", { name: "250 bestanden opnieuw inplannen" })).not.toBeInTheDocument();
  // 100 requests were confirmed before the failure: that changed the system, so the signal is read again.
  expect(onMutated).toHaveBeenCalledTimes(1);
});

it("shows unavailable and empty states without claiming unknown queues are empty", async () => {
  vi.mocked(apiFetch).mockImplementation(async url => String(url).endsWith("quality-retries") ? response(retryState) : response({ error: "Tdarr niet bereikbaar" }, 502));
  render(<ProcessingRecovery />);
  fireEvent.click(screen.getByRole("button", { name: "Fouten opnieuw beoordelen" }));
  await screen.findByRole("alert");
  expect(screen.queryByText(/Geen bestanden op error/)).not.toBeInTheDocument();
  vi.mocked(apiFetch).mockImplementation(async url => String(url).endsWith("quality-retries") ? response(retryState) : response({ items: [], total: 0 }));
  fireEvent.click(screen.getByRole("button", { name: "Opnieuw beoordelen" }));
  await screen.findByText(/Geen bestanden op error/);
  expect(screen.queryByRole("button", { name: /bestanden opnieuw inplannen/ })).not.toBeInTheDocument();
});

it("keeps pending counts scoped, explains when retries wait and allows filtering and Escape without submitting", async () => {
  vi.mocked(apiFetch).mockImplementation(async url => String(url).endsWith("quality-retries")
    ? response({ ...retryState, recoverySummary: { pending: 650, submitted: 1, indeterminate: 2 }, paused: true })
    : response({ items: [item(0, "blocked"), item(1, "retained")], total: 2 }));
  render(<ProcessingRecovery />);
  await screen.findByText(/Actuele herstelwachtrij ontvangen .*: 650 wachten op toelating.*platformoverdrachten 1.*onzekere overdrachten 2/);
  expect(screen.getByText(/Nieuwe herstelpogingen wachten op ingeschakelde verwerking/)).toBeInTheDocument();
  const trigger = screen.getByRole("button", { name: "Fouten opnieuw beoordelen" });
  trigger.focus(); fireEvent.click(trigger);
  await screen.findByText("2 bestanden", { selector: "strong" });
  fireEvent.change(screen.getByRole("combobox", { name: "Beoordeling" }), { target: { value: "retained" } });
  expect(screen.queryByText("Film 0")).not.toBeInTheDocument();
  expect(screen.getByText("Film 1")).toBeInTheDocument();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
  expect(vi.mocked(apiFetch).mock.calls.some(([, opts]) => opts?.method === "POST")).toBe(false);
});

it("closes only entries with a final verdict in Tdarr and sends paths, never actions", async () => {
  const items = [item(0, "converted"), item(1, "retained"), item(2, "missing"), item(3, "eligible"), item(4, "blocked")];
  const posts: Array<{ url: string; body: { confirm: string; items: Array<Record<string, unknown>> } }> = [];
  vi.mocked(apiFetch).mockImplementation(async (url, options) => {
    if (String(url).endsWith("quality-retries")) return response(retryState);
    if (String(url).endsWith("recovery-review")) return response({ items, total: items.length, checkedAt: "2026-10-24T02:00:00Z" });
    posts.push({ url: String(url), body: JSON.parse(String(options?.body)) });
    return response({ settled: 3, results: [] });
  });
  const onMutated = vi.fn();
  render(<ProcessingRecovery onMutated={onMutated} />);
  await screen.findByText(/1 wachten op toelating/);
  fireEvent.click(screen.getByRole("button", { name: "Fouten opnieuw beoordelen" }));
  fireEvent.click(await screen.findByRole("button", { name: "3 meldingen in Tdarr afsluiten" }));
  await screen.findByText(/3 van 3 meldingen in Tdarr afgesloten/);
  expect(posts).toHaveLength(1);
  expect(posts[0]!.url).toMatch(/\/tdarr\/settle-errors$/);
  expect(posts[0]!.body).toEqual({ confirm: "SETTLE", items: [{ tdarrPath: "/mnt/Film 0.mkv" }, { tdarrPath: "/mnt/Film 1.mkv" }, { tdarrPath: "/mnt/Film 2.mkv" }] });
  expect(screen.queryByRole("button", { name: "3 meldingen in Tdarr afsluiten" })).not.toBeInTheDocument();
  expect(onMutated).toHaveBeenCalledTimes(1);
});

it("shows the previous review with its age while the fresh review runs, and offers actions only on the fresh one", async () => {
  let finish!: (value: Response) => void;
  const checkedAt = new Date(Date.now() - 7 * 60_000).toISOString();
  vi.mocked(apiFetch).mockImplementation(async (url) => {
    if (String(url).endsWith("quality-retries")) return response(retryState);
    if (String(url).endsWith("recovery-review/last")) return response({ review: { items: [item(0), item(1, "converted")], total: 2, checkedAt } });
    if (String(url).endsWith("recovery-review")) return new Promise<Response>(resolve => { finish = resolve; });
    throw new Error(`unexpected ${String(url)}`);
  });
  render(<ProcessingRecovery />);
  fireEvent.click(screen.getByRole("button", { name: "Fouten opnieuw beoordelen" }));
  const previous = await screen.findByRole("region", { name: "Vorige beoordeling" });
  expect(previous).toHaveTextContent(/7 min geleden/);
  expect(previous).toHaveTextContent(/2 bestanden/);
  expect(screen.getByRole("status")).toHaveTextContent(/Volledige Tdarr-foutwachtrij beoordelen/);
  // Nothing can be scheduled or settled from the old review.
  expect(screen.queryByRole("button", { name: /opnieuw inplannen/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /in Tdarr afsluiten/ })).not.toBeInTheDocument();
  finish(response({ items: [item(0), item(1), item(2)], total: 3, checkedAt: new Date().toISOString() }));
  expect(await screen.findByRole("button", { name: "3 bestanden opnieuw inplannen" })).toBeVisible();
  expect(screen.queryByRole("region", { name: "Vorige beoordeling" })).not.toBeInTheDocument();
});

it("still reviews when the previous review cannot be read", async () => {
  vi.mocked(apiFetch).mockImplementation(async (url) => {
    if (String(url).endsWith("quality-retries")) return response(retryState);
    if (String(url).endsWith("recovery-review/last")) return response({ error: "Niet beschikbaar" }, 500);
    return response({ items: [item(0)], total: 1, checkedAt: new Date().toISOString() });
  });
  render(<ProcessingRecovery />);
  fireEvent.click(screen.getByRole("button", { name: "Fouten opnieuw beoordelen" }));
  expect(await screen.findByRole("button", { name: "1 bestanden opnieuw inplannen" })).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("warns in one line when a data disk is down, and stays quiet while every disk is fine", async () => {
  let arrayGuard: unknown = { active: true, problems: [{ slot: 7, disk: "disk7", status: "DISK_DSBL" }] };
  vi.mocked(apiFetch).mockImplementation(async (url) => {
    if (String(url).endsWith("quality-retries")) return response(retryState);
    if (String(url).endsWith("recovery-review")) return response({ items: [item(0, "blocked")], total: 1, checkedAt: "2026-11-20T02:00:00Z", arrayGuard });
    return response({ review: null });
  });
  render(<ProcessingRecovery />);
  await screen.findByText(/1 wachten op toelating/);
  fireEvent.click(screen.getByRole("button", { name: "Fouten opnieuw beoordelen" }));
  const warning = await screen.findByText(/disk7 is uitgeschakeld/);
  expect(warning.closest("p")).toHaveTextContent("Array niet volledig disk7 is uitgeschakeld. Ontbrekende bestanden worden niet als ontbrekend gemeld tot alle schijven weer in orde zijn.");
  expect(warning.closest("p")!.querySelector(".ds-status--warning")).not.toBeNull();

  arrayGuard = { active: false, problems: [] };
  fireEvent.click(screen.getByRole("button", { name: "Opnieuw beoordelen" }));
  await screen.findByText("1 bestanden");
  expect(screen.queryByText(/Array niet volledig/)).not.toBeInTheDocument();
});
