import { describe, expect, it } from "vitest";

import { groupEpisodesBySeason } from "../lib/seriesSeasons";
import type { DashboardItem } from "../lib/types";

const episode = (id: number, code: string, status: DashboardItem["status"]): DashboardItem => ({
  id, title: "X", secondaryTitle: code, source: "sonarr", mediaType: "episode", codecRaw: "h265", status,
  resolution: "1080p", qualityProfile: "HDTV-1080p", path: `/mnt/series/X/${code}.mkv`, lastImportedAt: null,
} as DashboardItem);

describe("seriesSeasons (Afwerking slice 6 review)", () => {
  // Every season has its own shelf since De plank (task 6); none opens by default, so defaultOpenSeason went in task 11.
  it("labels season 0 as Specials and sorts it after the numbered seasons", () => {
    const items = [episode(1, "S00E01", "non-av1"), episode(2, "S01E01", "av1"), episode(3, "S02E01", "av1")];
    const groups = groupEpisodesBySeason(items, items);

    expect(groups.map((group) => group.label)).toEqual(["S01", "S02", "Specials"]);
  });
});
