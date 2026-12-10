import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MediaTimeline } from "../components/MediaTimeline";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("media timeline", () => {
  it("shows the newest step first with its stage, so the current state leads", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ mediaId: 7, truncated: false, events: [
      { at: "2026-10-01T08:00:00Z", stage: "import", title: "Geïmporteerd in de bibliotheek", detail: null, tone: "neutral" },
      { at: "2026-10-05T11:00:00Z", stage: "queue", title: "Tdarr: overdracht mislukt", detail: "De encoder of mediaverwerking is technisch mislukt.", tone: "attention" },
      { at: "2026-10-06T12:00:00Z", stage: "final", title: "Omgezet naar AV1", detail: "75% kleiner dan de bron.", tone: "good" },
    ] }));
    render(<MediaTimeline mediaId={7} />);
    const items = await screen.findAllByRole("listitem");
    expect(items.map((item) => within(item).getByRole("strong", { hidden: true }).textContent)).toEqual(["Omgezet naar AV1", "Tdarr: overdracht mislukt", "Geïmporteerd in de bibliotheek"]);
    expect(within(items[0]!).getByText("Eindstatus")).toBeInTheDocument();
    expect(within(items[1]!).getByText("De encoder of mediaverwerking is technisch mislukt.")).toBeInTheDocument();
    expect(String(vi.mocked(fetch).mock.calls[0]![0])).toBe("/api/platform/ledger/7/timeline");
  });

  it("says so when nothing was recorded and shows server errors", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(json({ mediaId: 8, truncated: false, events: [] }));
    render(<MediaTimeline mediaId={8} />);
    expect(await screen.findByText("Nog geen vastgelegde stappen voor dit bestand.")).toBeInTheDocument();
    cleanup();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(json({ error: "Dit bestand bestaat niet meer in de huidige bibliotheek." }, 404));
    render(<MediaTimeline mediaId={9} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Dit bestand bestaat niet meer");
  });
});
