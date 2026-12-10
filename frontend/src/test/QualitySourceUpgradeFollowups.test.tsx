import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QualitySourceUpgradeFollowups } from "../components/QualitySourceUpgradeFollowups";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
type FollowupFixture = { id: number; title: string; requestedAt: string; baselinePath: string; followup: { state: string; label: string; reason: string; checkedAt: string | null; reportItemId: string | null } };
const item: FollowupFixture = { id: 1, title: "Vervangen film", requestedAt: "2026-10-11T00:00:00Z", baselinePath: "/media/original.mkv", followup: { state: "resolved", label: "Opgelost voor HDR10-apparaten", reason: "Nieuwe bronidentiteit en fysieke fingerprint bevestigd.", checkedAt: "2026-10-11T01:00:00Z", reportItemId: "current-audit" } };
const response = (items: FollowupFixture[], offset = 0, total = items.length, hasMore = false) => new Response(JSON.stringify({ items, page: { offset, limit: 25, total, hasMore } }), { headers: { "Content-Type": "application/json" } });

describe("QualitySourceUpgradeFollowups", () => {
  it("shows API and malformed-response errors without rendering an invalid list",async()=>{
    vi.spyOn(globalThis,"fetch").mockResolvedValueOnce(new Response(JSON.stringify({error:"Analyse niet beschikbaar"}),{status:503})).mockResolvedValueOnce(new Response(JSON.stringify({items:null})));
    render(<QualitySourceUpgradeFollowups onSelect={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Analyse niet beschikbaar");
    fireEvent.click(screen.getByRole("button",{name:"Opvolging vernieuwen"}));
    expect(await screen.findByRole("alert")).toHaveTextContent("Bronopvolging bevat geen geldige resultatenpagina.");
  });
  it("keeps completed requests visible and opens their current audit independently of replacement filters", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(response([item]));
    const onSelect = vi.fn();
    render(<QualitySourceUpgradeFollowups onSelect={onSelect} />);
    expect(await screen.findByText("Opgelost voor HDR10-apparaten")).toBeInTheDocument();
    expect(screen.getByText(/Aanvraag .* dagen geleden · hercontrole .* dagen geleden/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open hercontrole" }));
    expect(onSelect).toHaveBeenCalledWith("current-audit");
    expect(fetch).toHaveBeenCalledWith("/api/platform/quality/source-upgrades?limit=25&offset=0", expect.anything());
  });

  it("shows unknown evidence age when a follow-up has no check timestamp", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(response([{ ...item, followup: { ...item.followup, state: "pending", checkedAt: null, reportItemId: null, label: "Nog niet hercontroleerd", reason: "Er is nog geen nieuwe bronidentiteit gevonden." } }]));
    render(<QualitySourceUpgradeFollowups onSelect={vi.fn()} />);
    expect(await screen.findByText("Nog niet hercontroleerd")).toBeInTheDocument();
    expect(screen.getByText(/hercontrole Onbekend · onbekend/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open hercontrole" })).not.toBeInTheDocument();
  });

  it("hides previous-page results while loading or failing and permits a read-only retry", async () => {
    const first = Array.from({ length: 25 }, (_, index) => ({ ...item, id: index + 1, title: `Film ${index + 1}` }));
    let rejectNext!: (error: Error) => void;
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(response(first, 0, 26, true))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectNext = reject; }))
      .mockResolvedValueOnce(response([{ ...item, id: 26, title: "Laatste film" }], 25, 26));
    render(<QualitySourceUpgradeFollowups onSelect={vi.fn()} />);
    expect(await screen.findByText("Film 1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Volgende opvolgpagina" }));
    expect(screen.queryByText("Film 1")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Volgende opvolgpagina" })).toBeDisabled();
    rejectNext(new Error("Geen verbinding"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Geen verbinding");
    expect(screen.queryByText("Film 1")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Opvolging vernieuwen" }));
    expect(await screen.findByText("Laatste film")).toBeInTheDocument();
    expect(fetch).toHaveBeenLastCalledWith("/api/platform/quality/source-upgrades?limit=25&offset=25", expect.anything());
  });
});
