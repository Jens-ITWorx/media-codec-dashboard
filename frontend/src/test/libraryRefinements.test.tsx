import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LibraryRefinementControls } from "../components/LibraryRefinementControls";
import { FilterBar } from "../components/FilterBar";
import { createMediaExportUrl, fetchMediaWorkspace, fetchSeriesDetail, fetchSeriesWorkspace } from "../lib/api";
import { parseFiltersFromSearch, toFilterSearchParams } from "../lib/filterQuery";
import type { DashboardFilters } from "../lib/types";

const defaults: DashboardFilters = { codec:"all", direction:"asc", mediaType:"all", minSizeBytes:null, search:"", sort:"default", source:"all", status:"all" };
const filters: DashboardFilters = { ...defaults, resolution:"2160p", hdr:"hdr10_plus", workflow:"verified", imported:"known", importedFrom:"2026-10-01", importedTo:"2026-10-11", playback:"hdr10-base", sourceDecision:"replace-source" };
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.localStorage.clear(); });

describe("library refinements", () => {
  it("shares all refinements and rejects invalid calendar dates and unsupported values", () => {
    expect(parseFiltersFromSearch(`?${toFilterSearchParams(filters)}`, defaults)).toEqual(filters);
    expect(parseFiltersFromSearch("?resolution=8k&hdr=banana&workflow=anything&importedFrom=2026-02-30&importedTo=2026-99-10",defaults)).toEqual(defaults);
  });

  it("uses the same refinements in media, series, selected series and the complete CSV", async () => {
    const fetchMock = vi.spyOn(globalThis,"fetch").mockImplementation(async () => new Response("{}",{status:200,headers:{"content-type":"application/json"}}));
    await fetchMediaWorkspace({filters,selectedId:null,workspace:"films"});
    await fetchSeriesWorkspace({...filters,selectedId:null});
    await fetchSeriesDetail({...filters,selectedId:"sonarr:series-a"});
    const urls = [...fetchMock.mock.calls.map(call=>String(call[0])),createMediaExportUrl("films",filters)];
    for (const url of urls) {
      const params=new URL(url,"http://localhost").searchParams;
      for(const key of ["resolution","hdr","workflow","imported","importedFrom","importedTo","playback","sourceDecision"] as const) expect(params.get(key)).toBe(filters[key]);
    }
  });

  it("keeps unknown imports and date bounds mutually consistent", () => {
    const onChange=vi.fn();
    const {rerender}=render(<LibraryRefinementControls filters={filters} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Importbewijs"),{target:{value:"unknown"}});
    expect(onChange).toHaveBeenLastCalledWith({...filters,imported:"unknown",importedFrom:undefined,importedTo:undefined});
    rerender(<LibraryRefinementControls filters={{...defaults,imported:"unknown"}} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Geïmporteerd vanaf (UTC)"),{target:{value:"2026-10-01"}});
    expect(onChange).toHaveBeenLastCalledWith({...defaults,imported:"known",importedFrom:"2026-10-01"});
  });

  it("shows removable chips and preserves refinements in a saved view", () => {
    const onChange=vi.fn();
    render(<FilterBar filters={filters} hasActiveFilters onChange={onChange} onReset={vi.fn()} totalCount={20} visibleCount={10} presetScope="test" />);
    fireEvent.click(screen.getByRole("button",{name:"Verwijder resolutiefilter 2160p / 4K"}));
    expect(onChange).toHaveBeenLastCalledWith({...filters,resolution:undefined});
    const save=screen.getByRole("button",{name:/bewaar|opslaan/i});
    fireEvent.click(save);
    const stored=JSON.parse(window.localStorage.getItem("media-codec-dashboard:personal-filter-views")!);
    expect(stored.test[0].filters).toEqual(filters);
  });

  it("exposes playback and source-decision facets", () => {
    render(<FilterBar filters={filters} hasActiveFilters onChange={vi.fn()} onReset={vi.fn()} totalCount={20} visibleCount={10} presetScope="test" />);
    expect(screen.getByLabelText("Afspeelcompatibiliteit")).toHaveValue("hdr10-base");
    expect(screen.getByLabelText("Bronkwaliteitsbesluit")).toHaveValue("replace-source");
  });
});
