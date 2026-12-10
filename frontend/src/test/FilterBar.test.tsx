import { describe, expect, it } from "vitest";

import { applyCodecFilter, applyStatusFilter } from "../components/FilterBar";
import type { DashboardFilters } from "../lib/types";

const FILTERS: DashboardFilters = {
  codec: "all",
  mediaType: "all",
  minSizeBytes: null,
  search: "",
  source: "all",
  status: "all",
  sort: "default",
  direction: "asc",
};

describe("compatible library codec filters", () => {
  it("keeps the status in sync with a quick codec choice", () => {
    expect(applyCodecFilter(FILTERS, "av1")).toMatchObject({ codec: "av1", status: "av1" });
    expect(applyCodecFilter(FILTERS, "h265")).toMatchObject({ codec: "h265", status: "non-av1" });
    expect(applyCodecFilter(FILTERS, "other")).toMatchObject({ codec: "other", status: "non-av1" });
    expect(applyCodecFilter(FILTERS, "unknown")).toMatchObject({ codec: "unknown", status: "unknown" });
    expect(applyCodecFilter({ ...FILTERS, status: "non-av1" }, "all")).toMatchObject({ codec: "all", status: "all" });
  });

  it("removes a contradictory codec when status changes", () => {
    expect(applyStatusFilter({ ...FILTERS, codec: "av1", status: "av1" }, "non-av1")).toMatchObject({ codec: "all", status: "non-av1" });
    expect(applyStatusFilter({ ...FILTERS, codec: "h265", status: "non-av1" }, "av1")).toMatchObject({ codec: "av1", status: "av1" });
  });
});
