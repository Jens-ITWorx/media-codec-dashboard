import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ProcessingCandidatePreview } from "../components/ProcessingCandidatePreview";
import { apiFetch } from "../lib/auth";

vi.mock("../lib/auth", async (load) => ({ ...await load<typeof import("../lib/auth")>(), apiFetch: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const data = {
  checkedAt: "2026-10-11T10:00:00Z", totalEligible: 2961, excludedUncertain: 36,
  items: [
    { mediaId: 8, title: "Grote H264-bron", codec: "h264", sourceTier: "BluRay", sizeBytes: 12_000_000_000, rank: 1, reason: "Hoogste verwachte winst binnen codecprioriteit." },
    { mediaId: 2, title: "Andere bron", codec: "h265", sourceTier: "WEB-DL", sizeBytes: null, rank: 2, reason: "Daarna op bronklasse en omvang." },
  ],
};

it("shows backend order and evidence without implying queue admission or writing", async () => {
  vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify(data)));
  render(<ProcessingCandidatePreview />);
  // The shelf repeats the title on its spine; the list row is the evidence.
  await screen.findByText("Grote H264-bron", { selector: "strong" });
  expect(screen.getAllByRole("listitem").map(row => row.querySelector("strong")?.textContent)).toEqual(["Grote H264-bron", "Andere bron"]);
  expect(screen.getByText(/H\.264 · BluRay · 12 GB/)).toBeVisible();
  expect(screen.getByText(/Omvang onbekend/)).toBeVisible();
  expect(screen.getByText(/vóór de Tdarr-voorcontrole/)).toBeVisible();
  expect(screen.getByText(/36 tijdelijk uitgesloten/)).toBeVisible();
  fireEvent.click(screen.getAllByText("Waarom deze prioriteit?")[0]!);
  expect(screen.getByText("Hoogste verwachte winst binnen codecprioriteit.")).toBeVisible();
  expect(vi.mocked(apiFetch).mock.calls.every(([, options]) => options?.method == null || options.method === "GET")).toBe(true);
});

it("removes previous candidates after refresh fails and permits an explicit retry", async () => {
  vi.mocked(apiFetch).mockResolvedValueOnce(new Response(JSON.stringify(data))).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ...data, items: [], totalEligible: 0 })));
  render(<ProcessingCandidatePreview />);
  // The shelf repeats the title on its spine; the list row is the evidence.
  await screen.findByText("Grote H264-bron", { selector: "strong" });
  fireEvent.click(screen.getByRole("button", { name: "Opnieuw controleren" }));
  await screen.findByRole("alert");
  expect(screen.queryByText("Grote H264-bron")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Opnieuw controleren" }));
  await screen.findByText(/geen actuele kandidaten/);
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
});

it("does not call an unavailable response an empty candidate list", async () => {
  vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({}), { status: 503 }));
  render(<ProcessingCandidatePreview />);
  await screen.findByRole("alert");
  expect(screen.queryByText(/geen actuele kandidaten/)).not.toBeInTheDocument();
});

it("puts the candidates on a shelf by size, with the rank in each label and no estimated gain", async () => {
  vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify(data)));
  render(<ProcessingCandidatePreview />);
  const shelf = await screen.findByRole("group", { name: "Volgende kandidaten op grootte" });
  const spines = within(shelf).getAllByRole("button");
  // Backend order: the width is the size, the order stays the rank.
  expect(spines.map((spine) => spine.getAttribute("aria-label"))).toEqual(["Grote H264-bron, 12 GB, rang 1", "Andere bron, grootte onbekend, rang 2"]);
  expect(shelf.querySelector(".ds-spine--estimated")).toBeNull();
  expect(document.body).not.toHaveTextContent(/winst van|geschat|ongeveer .* winst/i);
});

it("fills the block under the shelf with the chosen candidate and lets Escape return to its spine", async () => {
  vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify(data)));
  render(<ProcessingCandidatePreview />);
  const shelf = await screen.findByRole("group", { name: "Volgende kandidaten op grootte" });
  const spine = within(shelf).getByRole("button", { name: /^Grote H264-bron/ });
  fireEvent.click(spine);
  const block = screen.getByRole("region", { name: "Grote H264-bron" });
  expect(block).toHaveTextContent("Rang 1");
  expect(block).toHaveTextContent("12 GB · H.264 · BluRay");
  expect(block).toHaveTextContent("Hoogste verwachte winst binnen codecprioriteit.");
  fireEvent.keyDown(within(block).getByRole("button", { name: "Sluiten" }), { key: "Escape" });
  expect(screen.queryByRole("region", { name: "Grote H264-bron" })).toBeNull();
  expect(spine).toHaveFocus();
});
