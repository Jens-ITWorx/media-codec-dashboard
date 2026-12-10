import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FilterBar } from "../components/FilterBar";
import type { DashboardFilters } from "../lib/types";

afterEach(() => { cleanup(); window.localStorage.clear(); });

const initial: DashboardFilters = { codec: "all", status: "all", search: "Arrival", source: "all", mediaType: "all", minSizeBytes: null, sort: "default", direction: "asc" };
function Filters() {
  const [filters, setFilters] = useState(initial);
  return <><FilterBar filters={filters} onChange={setFilters} onReset={() => setFilters(initial)} hasActiveFilters totalCount={100} visibleCount={12} showSourceFilter={false} showMediaTypeFilter={false} /><output data-testid="filters">{JSON.stringify(filters)}</output></>;
}

describe("clear library filtering", () => {
  it("keeps what every control sends in the regrouped filter row", () => {
    const onChange = vi.fn();
    const filters: DashboardFilters = { ...initial, codec: "h265", status: "non-av1" };
    render(<FilterBar filters={filters} onChange={onChange} onReset={() => {}} hasActiveFilters totalCount={100} visibleCount={12} showSourceFilter={false} showMediaTypeFilter={false} lead={<nav aria-label="Bibliotheek"><a href="/films">Films</a></nav>} />);
    const row = screen.getByRole("region", { name: "Mediafilters" });
    // The switch that the screen hands over sits in the row, before the status choice.
    const lead = within(row).getByRole("navigation", { name: "Bibliotheek" });
    const status = within(row).getByRole("group", { name: "Codecstatus" });
    expect(lead.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(status).getByRole("button", { name: "Nog om te zetten" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(status).getByRole("button", { name: "Alle media" }));
    expect(onChange).toHaveBeenLastCalledWith({ ...filters, codec: "all", status: "all" });
    fireEvent.click(within(status).getByRole("button", { name: "Reeds AV1" }));
    expect(onChange).toHaveBeenLastCalledWith({ ...filters, codec: "av1", status: "av1" });
    fireEvent.click(within(status).getByRole("button", { name: "Nog om te zetten" }));
    expect(onChange).toHaveBeenLastCalledWith({ ...filters, codec: "h265", status: "non-av1" });
    fireEvent.change(within(row).getByRole("searchbox", { name: "Titel zoeken" }), { target: { value: "Dune" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...filters, search: "Dune" });
    fireEvent.change(within(row).getByRole("combobox", { name: "Sorteren" }), { target: { value: "size" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...filters, sort: "size" });
    fireEvent.click(within(row).getByRole("button", { name: "Aflopend sorteren" }));
    expect(onChange).toHaveBeenLastCalledWith({ ...filters, direction: "desc" });
    fireEvent.change(within(row).getByRole("combobox", { name: "Dynamisch bereik" }), { target: { value: "hdr10" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...filters, hdr: "hdr10" });
  });

  it("names the refinements Meer filters only where no other control has that name", () => {
    const { container, unmount } = render(<FilterBar filters={initial} onChange={() => {}} onReset={() => {}} hasActiveFilters={false} totalCount={100} visibleCount={12} showSourceFilter={false} showMediaTypeFilter={false} />);
    expect(container.querySelector("details > summary")).toHaveTextContent("Meer filters");
    expect(screen.queryByRole("button", { name: "Meer filters" })).not.toBeInTheDocument();
    // Without active filters there is nothing to reset, so there is no button (Afwerking slice 2 review).
    expect(screen.queryByRole("button", { name: "Filters wissen" })).not.toBeInTheDocument();
    unmount();
    const priorities = render(<FilterBar filters={initial} onChange={() => {}} onReset={() => {}} hasActiveFilters={false} totalCount={100} visibleCount={12} />);
    expect(priorities.container.querySelector("details > summary")).toHaveTextContent("Beeldformaat, afspelen, bronkwaliteit en importperiode");
    const more = screen.getByRole("button", { name: "Meer filters" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("combobox", { name: "Bron" })).not.toBeInTheDocument();
    fireEvent.click(more);
    expect(screen.getByRole("combobox", { name: "Bron" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Minder filters" })).toHaveAttribute("aria-expanded", "true");
  });

  it("puts every filter but the view switch and the title search behind one Filters button for the phone", () => {
    const filters: DashboardFilters = { ...initial, codec: "h265", source: "radarr", status: "non-av1" };
    const { container } = render(<FilterBar filters={filters} onChange={() => {}} onReset={() => {}} hasActiveFilters totalCount={100} visibleCount={12} lead={<nav aria-label="Bibliotheek"><a href="/films">Films</a></nav>} />);
    const section = screen.getByRole("region", { name: "Mediafilters" });
    // Codec and source count; the title search stays visible and does not.
    const toggle = within(section).getByRole("button", { name: "Filters, 2 actief" });
    expect(toggle).toHaveTextContent(/^Filters2$/);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(section).not.toHaveClass("bib-filters--open");
    const controlled = toggle.getAttribute("aria-controls")!.split(" ").map((id) => document.getElementById(id)!);
    expect(controlled).toHaveLength(2);
    const inside = (element: HTMLElement) => controlled.some((part) => part.contains(element));
    expect(inside(within(section).getByRole("group", { name: "Codecstatus" }))).toBe(true);
    expect(inside(within(section).getByRole("combobox", { name: "Videocodec" }))).toBe(true);
    expect(inside(within(section).getByRole("button", { name: "Meer filters" }))).toBe(true);
    expect(inside(within(section).getByRole("combobox", { name: "Sorteren" }))).toBe(true);
    expect(inside(within(section).getByRole("button", { name: "Aflopend sorteren" }))).toBe(true);
    expect(inside(container.querySelector<HTMLElement>(".bib-refine")!)).toBe(true);
    // The view switch and the title search stay outside.
    expect(inside(within(section).getByRole("navigation", { name: "Bibliotheek" }))).toBe(false);
    expect(inside(within(section).getByRole("searchbox", { name: "Titel zoeken" }))).toBe(false);
    // The reset button is hidden with the filters on a phone (CSS, see afwerking-contract.test.ts).
    expect(within(section).getByRole("button", { name: "Filters wissen" })).toHaveClass("bib-filters__reset");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(section).toHaveClass("bib-filters--open");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("names the Filters button without a count when nothing but the title search is active", () => {
    render(<FilterBar filters={initial} onChange={() => {}} onReset={() => {}} hasActiveFilters totalCount={100} visibleCount={12} />);
    expect(screen.getByRole("button", { name: "Filters" })).toHaveTextContent(/^Filters$/);
  });

  it("keeps a contradictory status from an older deep link visible", () => {
    render(<FilterBar filters={{ ...initial, codec: "h265", status: "av1" }} onChange={() => {}} onReset={() => {}} hasActiveFilters totalCount={100} visibleCount={0} />);
    expect(screen.getByRole("button", { name: "Verwijder statusfilter AV1 aanwezig" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Verwijder codecfilter H265 / HEVC" })).toBeInTheDocument();
  });
  it("uses one codec choice and clears its coupled status without losing the title search", () => {
    render(<Filters />);
    fireEvent.change(screen.getByRole("combobox", { name: "Videocodec" }), { target: { value: "h265" } });
    expect(screen.queryByRole("combobox", { name: "Status" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Verwijder statusfilter/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Verwijder codecfilter H265 / HEVC" }));
    expect(JSON.parse(screen.getByTestId("filters").textContent!)).toMatchObject({ codec: "all", status: "all", search: "Arrival" });
    expect(screen.getByText("12 resultaten van 100 gevolgde bestanden")).toBeInTheDocument();
  });

  it("can broaden AV1 to all non-AV1 media and clear that status", () => {
    render(<Filters />);
    const choice = screen.getByRole("combobox", { name: "Videocodec" });
    fireEvent.change(choice, { target: { value: "av1" } });
    fireEvent.change(choice, { target: { value: "non-av1" } });
    expect(JSON.parse(screen.getByTestId("filters").textContent!)).toMatchObject({ codec: "all", status: "non-av1" });
    fireEvent.click(screen.getByRole("button", { name: "Verwijder statusfilter Niet-AV1" }));
    expect(choice).toHaveValue("all");
  });
});
