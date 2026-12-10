import { describe, expect, it } from "vitest";

import { parseFiltersFromSearch, parseLedgerFiltersFromSearch, toFilterSearchParams, toLedgerRouteUrl } from "../lib/filterQuery";
import type { DashboardFilters } from "../lib/types";

const DEFAULT_FILTERS: DashboardFilters = {
  codec: "all",
  mediaType: "all",
  minSizeBytes: null,
  search: "",
  source: "all",
  status: "all",
  sort: "default",
  direction: "asc",
};

it("roundtrips the distinct attempts dataset, UTC period and failure filters", () => {
  const filters = { view: "attempts" as const, attemptOutcome: "failed" as const, failureCode: "encode-command-failed", completedFrom: "2026-10-11T00:00:00.000Z", completedBefore: "2026-10-12T00:00:00.000Z" };
  expect(parseLedgerFiltersFromSearch(toLedgerRouteUrl("/ledger", filters).split("?")[1])).toMatchObject(filters);
  expect(parseLedgerFiltersFromSearch("?view=invalid&attemptOutcome=converted").view).toBeUndefined();
});

describe("filter query helpers", () => {
  it("round-trips absolute period bounds and percentage sorting", () => {
    const filters = { completedFrom: "2026-10-10T22:00:00.000Z", completedBefore: "2026-10-11T22:00:00.000Z", sort: "saving-percent" as const };
    expect(parseLedgerFiltersFromSearch(toLedgerRouteUrl("/ledger", filters).replace("/ledger", ""))).toMatchObject(filters);
  });
  it("round-trips history sorting and ignores unsupported URL sort values", () => {
    const filters = { sort: "saving" as const, direction: "desc" as const };
    expect(parseLedgerFiltersFromSearch(toLedgerRouteUrl("/ledger", filters).replace("/ledger", ""))).toMatchObject(filters);
    expect(parseLedgerFiltersFromSearch("?sort=unknown&direction=sideways")).not.toHaveProperty("sort");
  });
  it("keeps current and historical codecs distinct in shared ledger URLs", () => {
    const filters = { currentCodec: "av1", sourceCodec: "h264", outcome: "converted" as const, search: "Film" };
    const url = toLedgerRouteUrl("/ledger", filters);
    expect(parseLedgerFiltersFromSearch(url.slice(url.indexOf("?")))).toEqual({ ...filters, origin: undefined });
    expect(parseLedgerFiltersFromSearch("?currentCodec=other&sourceCodec=other")).toMatchObject({ currentCodec: undefined, sourceCodec: undefined });
  });
  it("hydrates known filter values from the URL and ignores invalid values", () => {
    expect(
      parseFiltersFromSearch(
        "?codec=h265&status=non-av1&source=radarr&mediaType=movie&minSizeBytes=8000000000&search=Dune&unused=value",
        DEFAULT_FILTERS,
      ),
    ).toEqual({
      codec: "h265",
      mediaType: "movie",
      minSizeBytes: 8_000_000_000,
      search: "Dune",
      source: "radarr",
      status: "non-av1",
      sort: "default",
      direction: "asc",
    });

    expect(parseFiltersFromSearch("?codec=vp9&status=bad&minSizeBytes=-1", DEFAULT_FILTERS)).toEqual(DEFAULT_FILTERS);
  });

  it("serializes only active filter values into stable query params", () => {
    const params = toFilterSearchParams({
      codec: "h265",
      mediaType: "all",
      minSizeBytes: 8_000_000_000,
      search: "  Dune  ",
      source: "all",
      status: "non-av1",
      sort: "default",
      direction: "asc",
    });

    expect(params.toString()).toBe("search=Dune&status=non-av1&codec=h265&minSizeBytes=8000000000");
  });
});
