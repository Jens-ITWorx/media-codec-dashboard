import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LedgerWorkspace } from "../components/LedgerWorkspace";
import { useLedgerAttempts } from "../hooks/useLedgerAttempts";
import type { LedgerFilters } from "../lib/types";
import { apiFetch } from "../lib/auth";

const polling = vi.hoisted(() => ({ tick: (() => undefined) as () => unknown }));
vi.mock("../lib/auth", async load => ({ ...await load<typeof import("../lib/auth")>(), apiFetch: vi.fn() }));
vi.mock("../hooks/useVisiblePolling", () => ({ useVisiblePolling: (tick: () => unknown) => { polling.tick = tick; } }));
const page = (offset = 0, id = `attempt-${offset}`) => ({ items: [{ id, title: "Historische poging", sourcePath: "/old/movie.mkv", outcome: "failed", activityAt: "2026-10-11T12:00:00Z", completedAt: "2026-10-11T12:00:00Z", failureCode: "encode-command-failed", detail: "Encoder kon niet starten" }], failureCodes: ["encode-command-failed"], page: { offset, limit: 50, total: 51, hasMore: offset === 0 } });
const response = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("opens the separate attempts dataset with UTC filters and never labels historical attempts as current savings", async () => {
  vi.mocked(apiFetch).mockResolvedValue(response(page()));
  const change = vi.fn();
  render(<LedgerWorkspace data={null} error={null} loading={false} filters={{ view: "attempts", completedFrom: "2026-10-11T00:00:00.000Z", attemptOutcome: "failed" }} onFiltersChange={change} onNextPage={() => undefined} />);
  await screen.findByText("Historische poging");
  expect(screen.getByRole("button", { name: "Alle pogingen" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByLabelText("Vanaf (UTC)")).toHaveValue("2026-10-11");
  expect(screen.getByLabelText("Status poging")).toHaveValue("failed");
  expect(screen.queryByText(/bewezen ruimtewinst/)).not.toBeInTheDocument();
  // The tab is called Inzichten; the note names it as the operator sees it.
  expect(screen.getByText(/dezelfde UTC-daggrenzen en pogingen als in Inzichten\./)).toBeInTheDocument();
  expect(screen.queryByText(/Statistieken/)).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Foutcategorie"), { target: { value: "encode-command-failed" } });
  expect(change).toHaveBeenCalledWith(expect.objectContaining({ view: "attempts", failureCode: "encode-command-failed" }));
  fireEvent.click(screen.getByRole("button", { name: "Huidige resultaten" }));
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ view: undefined, attemptOutcome: undefined, failureCode: undefined }));
});

it("loads and polls one bounded page, then resets page for a changed period", async () => {
  vi.mocked(apiFetch).mockImplementation(async url => response(page(Number(new URL(String(url), "http://test").searchParams.get("offset")))));
  const { result, rerender } = renderHook(({ filters }) => useLedgerAttempts(filters), { initialProps: { filters: { view: "attempts" } as LedgerFilters } });
  await waitFor(() => expect(result.current.data?.page.offset).toBe(0));
  act(() => result.current.next());
  await waitFor(() => expect(result.current.data?.page.offset).toBe(50));
  expect(result.current.data?.items).toHaveLength(1);
  act(() => { polling.tick(); });
  await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(3));
  expect(String(vi.mocked(apiFetch).mock.calls[2][0])).toContain("offset=50");
  rerender({ filters: { view: "attempts", completedFrom: "2026-10-11T00:00:00Z" } });
  await waitFor(() => expect(result.current.data?.page.offset).toBe(0));
  expect(result.current.offset).toBe(0);
});

it("hides the old page immediately and ignores an older request resolving after a filter change", async () => {
  let resolveOld!: (response: Response) => void;
  vi.mocked(apiFetch).mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }))
    .mockImplementation(async () => response(page(0, "new-query")));
  const { result, rerender } = renderHook(({ filters }) => useLedgerAttempts(filters), { initialProps: { filters: {} as LedgerFilters } });
  rerender({ filters: { attemptOutcome: "retained" } });
  await waitFor(() => expect(result.current.data?.items[0].id).toBe("new-query"));
  await act(async () => { resolveOld(response(page(0, "old-query"))); });
  expect(result.current.data?.items[0].id).toBe("new-query");
});

it("shows the reason of a failed attempt in the row itself, not only behind the disclosure", async () => {
  const kept = { ...page().items[0]!, id: "attempt-kept", title: "Behouden poging", outcome: "retained", failureCode: null, detail: "Resultaat was groter dan de bron" };
  vi.mocked(apiFetch).mockResolvedValue(response({ ...page(), items: [page().items[0], kept] }));
  render(<LedgerWorkspace data={null} error={null} loading={false} filters={{ view: "attempts" }} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
  const failedRow = (await screen.findByText("Historische poging")).closest("[role='listitem']") as HTMLElement;
  const visible = within(failedRow).getAllByText("Encoder kon niet starten").filter((element) => !element.closest("details"));
  expect(visible).toHaveLength(1);
  // The disclosure keeps the reason, the category and the attempt id as before.
  expect(failedRow.querySelector("details")).toHaveTextContent("Encoder kon niet starten");
  expect(failedRow.querySelector("details")).toHaveTextContent("encode-command-failed");
  expect(failedRow.querySelector("details code")).toHaveTextContent("attempt-0");
  // An attempt that kept the source is not a failure and gets no failure line.
  const keptRow = screen.getByText("Behouden poging").closest("[role='listitem']") as HTMLElement;
  expect(within(keptRow).getAllByText("Resultaat was groter dan de bron").filter((element) => !element.closest("details"))).toHaveLength(0);
  expect(within(keptRow).getByText("Bewust behouden")).toBeInTheDocument();
});
