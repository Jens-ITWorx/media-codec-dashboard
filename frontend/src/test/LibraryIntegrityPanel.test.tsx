import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import LibraryIntegrityPanel from "../components/LibraryIntegrityPanel";
import { setCsrfToken } from "../lib/auth";

const scan = { id: 7, total: 38, checked: 27, issues: 26, status: "running", startedAt: "2026-11-26T08:00:00Z", updatedAt: "2026-11-26T08:10:00Z", completedAt: null };
const issue = { id: 4, title: "Fragment A", path: "/media/example/a.mkv", expectedBytes: 2000000, actualBytes: 2000000, bytesRead: 2000000, firstZeroOffset: 0, longestZeroRun: 1048576, status: "suspect", reason: "zero-run" };
const initial = { scan: null, items: [], offset: 0, limit: 25 };
const running = { ...initial, scan, items: [issue], currentFile: { title: "Fragment C", path: "/media/example/c.mkv", expectedBytes: null, bytesRead: 12000000 } };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); setCsrfToken(null); });

describe("Bibliotheekbestandscontrole", () => {
  it("loads read-only, starts on explicit intent and renders confirmed pause/resume with byte evidence", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json(initial))
      .mockResolvedValueOnce(Response.json(running))
      .mockResolvedValueOnce(Response.json({ ...running, scan: { ...scan, status: "paused" } }))
      .mockResolvedValueOnce(Response.json(running));
    vi.stubGlobal("fetch", fetcher);
    setCsrfToken("mock-csrf");
    render(<LibraryIntegrityPanel />);
    expect(screen.getByRole("status")).toHaveTextContent("Bestandscontrole laden");
    const start = await screen.findByRole("button", { name: "Volledige controle starten" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    fireEvent.click(start);
    fireEvent.click(start);
    expect(await screen.findByText("Aaneengesloten nulbytes gevonden")).toBeVisible();
    expect(screen.getByText(issue.title)).toBeVisible();
    expect(screen.getByText(issue.path)).toBeVisible();
    expect(screen.getByText("Byte 0")).toBeVisible();
    expect(screen.getByText("Nu aan het lezen · Fragment C")).toBeVisible();
    expect(screen.getByText("12 MB gelezen")).toBeVisible();
    expect(screen.getByRole("progressbar")).toHaveAttribute("value", "27");
    fireEvent.click(screen.getByRole("button", { name: "Pauzeren" }));
    expect(await screen.findByText("Gepauzeerd")).toBeVisible();
    expect(screen.queryByText("Nu aan het lezen · Fragment C")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hervatten" }));
    expect(await screen.findByText("Bezig")).toBeVisible();
    expect(fetcher.mock.calls.map(([path, options]) => [path, options.method])).toEqual([
      ["/api/library-integrity?offset=0&limit=25", "GET"],
      ["/api/library-integrity/start", "POST"], ["/api/library-integrity/pause", "POST"], ["/api/library-integrity/resume", "POST"],
    ]);
    for (const [, options] of fetcher.mock.calls.slice(1)) expect(options.headers.get("x-csrf-token")).toBe("mock-csrf");
  });

  it("pages through findings, keeps the latest evidence on failure and retries a read without starting work", async () => {
    const second = { ...issue, id: 5, title: "Fragment B", reason: "read-error", actualBytes: null, firstZeroOffset: null, longestZeroRun: 0 };
    const next = { ...running, offset: 25, items: [second] };
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(running)).mockResolvedValueOnce(Response.json(next))
      .mockResolvedValueOnce(Response.json({ error: "Stand tijdelijk onbereikbaar" }, { status: 503 }))
      .mockResolvedValueOnce(Response.json(running));
    vi.stubGlobal("fetch", fetcher);
    render(<LibraryIntegrityPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Volgende pagina" }));
    expect(await screen.findByText(second.title)).toBeVisible();
    expect(screen.getByText("Onbekend")).toBeVisible();
    expect(screen.queryByText("Eerste verdacht nulblok")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Vorige pagina" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Stand tijdelijk onbereikbaar");
    expect(screen.getByText(second.title)).toBeVisible();
    expect(screen.getByRole("button", { name: "Pauzeren" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Stand opnieuw ophalen" }));
    expect(await screen.findByText(issue.title)).toBeVisible();
    expect(fetcher.mock.calls.map(([path, options]) => [path, options.method])).toEqual([
      ["/api/library-integrity?offset=0&limit=25", "GET"], ["/api/library-integrity?offset=25&limit=25", "GET"],
      ["/api/library-integrity?offset=0&limit=25", "GET"], ["/api/library-integrity?offset=0&limit=25", "GET"],
    ]);
  });

  it("distinguishes a completed empty inventory from a completed scan with no findings", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
      ...initial, scan: { ...scan, status: "completed", checked: 0, total: 0, issues: 0 },
    })));
    render(<LibraryIntegrityPanel />);
    expect(await screen.findByText("Er stonden geen bestanden in deze controle.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Nieuwe volledige controle starten" })).toBeEnabled();
  });

  it("starts recent imports explicitly and always labels the returned scan scope", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(initial)).mockResolvedValueOnce(Response.json({
      ...running, scan: { ...scan, importedSince: "2026-11-19T08:00:00Z" },
    }));
    vi.stubGlobal("fetch", fetcher);
    render(<LibraryIntegrityPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Laatste 7 importdagen controleren" }));
    expect(await screen.findByText(/^Imports sinds /)).toBeVisible();
    expect(fetcher.mock.calls[1][0]).toBe("/api/library-integrity/start?scope=recent");
    expect(screen.queryByRole("button", { name: "Laatste 7 importdagen controleren" })).not.toBeInTheDocument();
  });
});
