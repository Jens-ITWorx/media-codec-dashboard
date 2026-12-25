import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LibrarySearchResults } from "../components/LibrarySearchResults";
import { fetchMediaWorkspace, fetchSeriesWorkspace } from "../lib/api";
vi.mock("../lib/api", () => ({ fetchMediaWorkspace: vi.fn(), fetchSeriesWorkspace: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
describe("library-wide search", () => {
  it("queries both collections in bounded pages and retains working results if one source fails", async () => {
    vi.mocked(fetchMediaWorkspace).mockResolvedValue({ items: [{ id: 7, title: "Arrival", codecNormalized: "av1" }], visibleCount: 1 } as Awaited<ReturnType<typeof fetchMediaWorkspace>>);
    vi.mocked(fetchSeriesWorkspace).mockRejectedValue(new Error("Series tijdelijk niet bereikbaar"));
    const select = vi.fn();
    render(<LibrarySearchResults query="Arrival" onSelect={select} />);
    // Every result says where it leads.
    expect(await screen.findByRole("button", { name: /Arrival/ })).toHaveAccessibleName(/Opent in Films/);
    expect(screen.getByRole("button", { name: /Arrival/ }).querySelector(".ds-poster--thumb")).not.toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: /Arrival/ }));
    expect(select).toHaveBeenCalledWith("films", "Arrival", "7");
    expect(await screen.findByRole("alert")).toHaveTextContent("Series tijdelijk niet bereikbaar");
    expect(fetchMediaWorkspace).toHaveBeenCalledWith(expect.objectContaining({ limit: 12, filters: expect.objectContaining({ search: "Arrival" }) }));
    expect(fetchSeriesWorkspace).toHaveBeenCalledWith(expect.objectContaining({ limit: 12, includeItems: false, search: "Arrival" }));
  });
  it("says what to try when a collection has no match", async () => {
    vi.mocked(fetchMediaWorkspace).mockResolvedValue({ items: [], visibleCount: 0 } as unknown as Awaited<ReturnType<typeof fetchMediaWorkspace>>);
    vi.mocked(fetchSeriesWorkspace).mockResolvedValue({ series: [], visibleCount: 0 } as unknown as Awaited<ReturnType<typeof fetchSeriesWorkspace>>);
    render(<LibrarySearchResults query="Xyzzy" onSelect={() => undefined} />);
    expect(await screen.findByText("Geen titel gevonden in Films. Probeer een ander deel van de naam.")).toBeInTheDocument();
    expect(await screen.findByText("Geen titel gevonden in Series. Probeer een ander deel van de naam.")).toBeInTheDocument();
    // The results stand in the search dialog: no second dialog of their own.
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
