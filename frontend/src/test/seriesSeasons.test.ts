import { describe, expect, it } from "vitest";

import { defaultOpenSeason, groupEpisodesBySeason } from "../lib/seriesSeasons";
import type { DashboardItem } from "../lib/types";

const episode = (id: number, code: string, status: DashboardItem["status"]): DashboardItem => ({
  id, title: "X", secondaryTitle: code, source: "sonarr", mediaType: "episode", codecRaw: "h265", status,
  resolution: "1080p", qualityProfile: "HDTV-1080p", path: `/mnt/series/X/${code}.mkv`, lastImportedAt: null,
} as DashboardItem);

describe("seriesSeasons (Afwerking slice 6 review)", () => {
  it("labels season 0 as Specials, sorts it after the numbered seasons and never opens it by default", () => {
    const items = [episode(1, "S00E01", "non-av1"), episode(2, "S01E01", "av1"), episode(3, "S02E01", "av1")];
    const groups = groupEpisodesBySeason(items, items);

    expect(groups.map((group) => group.label)).toEqual(["S01", "S02", "Specials"]);
    // Only the specials still need conversion: the latest regular season opens instead.
    expect(defaultOpenSeason(groups)).toBe("2");
  });

  it("opens the first regular season with non-AV1 episodes, and the specials when they are all there is", () => {
    const items = [episode(1, "S00E01", "non-av1"), episode(2, "S01E01", "av1"), episode(3, "S02E01", "non-av1")];
    expect(defaultOpenSeason(groupEpisodesBySeason(items, items))).toBe("2");
    const specials = [episode(1, "S00E01", "non-av1")];
    expect(defaultOpenSeason(groupEpisodesBySeason(specials, specials))).toBe("0");
  });
});
