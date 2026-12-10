import type { DashboardItem } from "./types";

/** The three technical values of an episode row, with the same fallbacks the row always used. */
export type EpisodeTech = { codec: string; resolution: string; profile: string };

export function episodeTech(episode: DashboardItem): EpisodeTech {
  return {
    codec: episode.codecRaw ?? episode.codecNormalized ?? "Onbekende codec",
    resolution: episode.resolution ?? "Onbekende resolutie",
    profile: episode.qualityProfile ?? "Onbekend profiel",
  };
}

export type SeasonGroup = {
  key: string;
  /** "S01", "Specials" for season 0, or "Overig" when neither the episode code nor the path names a season. */
  label: string;
  number: number | null;
  total: number;
  av1: number;
  nonAv1: number;
  /** The episodes of this season that the active filter shows. */
  visible: DashboardItem[];
  /** Technical values that every visible episode of this season shares; a row only shows the others. */
  shared: Partial<EpisodeTech>;
};

const EPISODE_CODE = /S(\d{1,3})E\d{1,3}/i;
const SEASON_FOLDER = /(?:^|[\\/])(?:Season|Seizoen)\s*(\d{1,3})(?:[\\/]|$)/i;

export function seasonNumber(episode: DashboardItem): number | null {
  const match = EPISODE_CODE.exec(episode.secondaryTitle ?? "") ?? SEASON_FOLDER.exec(episode.path ?? "");
  return match ? Number(match[1]) : null;
}

const TECH_KEYS = ["codec", "resolution", "profile"] as const;

/**
 * Episodes per season, in season order (unknown last). Counts are of the whole season; `visible` and `shared` follow
 * the filter, and a season without visible episodes is left out.
 */
export function groupEpisodesBySeason(all: DashboardItem[], visible: DashboardItem[]): SeasonGroup[] {
  const groups = new Map<string, SeasonGroup>();
  for (const episode of all) {
    const number = seasonNumber(episode);
    const key = number === null ? "overig" : String(number);
    const group = groups.get(key) ?? {
      key, label: number === null ? "Overig" : number === 0 ? "Specials" : `S${String(number).padStart(2, "0")}`, number,
      total: 0, av1: 0, nonAv1: 0, visible: [], shared: {},
    };
    group.total += 1;
    if (episode.status === "av1") group.av1 += 1;
    if (episode.status === "non-av1") group.nonAv1 += 1;
    groups.set(key, group);
  }
  const shown = new Set(visible.map((episode) => episode.id));
  for (const episode of all) {
    if (!shown.has(episode.id)) continue;
    const number = seasonNumber(episode);
    groups.get(number === null ? "overig" : String(number))!.visible.push(episode);
  }
  return [...groups.values()]
    .filter((group) => group.visible.length > 0)
    .map((group) => {
      const techs = group.visible.map(episodeTech);
      const shared: Partial<EpisodeTech> = {};
      for (const key of TECH_KEYS) if (techs.every((tech) => tech[key] === techs[0]![key])) shared[key] = techs[0]![key];
      return { ...group, shared };
    })
    .sort((left, right) => seasonRank(left.number) - seasonRank(right.number));
}

/** Regular seasons in order, then the specials (season 0), then episodes without a season. */
function seasonRank(number: number | null): number {
  return number === null ? Number.POSITIVE_INFINITY : number === 0 ? Number.MAX_SAFE_INTEGER : number;
}

/**
 * The season that opens by default: the first regular season with episodes still to convert, otherwise the latest
 * regular one. The specials open only when they are all the filter shows.
 */
export function defaultOpenSeason(groups: SeasonGroup[]): string | null {
  const regular = groups.filter((group) => group.number !== 0);
  return (regular.find((group) => group.nonAv1 > 0) ?? regular.at(-1) ?? groups.at(-1))?.key ?? null;
}
