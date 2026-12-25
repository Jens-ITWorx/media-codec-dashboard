import { normalizeCodec, toCodecStatus } from "../domain/media";
import type { MediaRecordInput } from "../repositories/mediaRepository";
import { explainRefusedRedirect } from "./redirectRefusal";

type FetchResponse = {
  ok: boolean;
  status: number;
  body?: { cancel: () => Promise<void> | void } | null;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
};

type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; redirect?: "error"; signal?: AbortSignal }) => Promise<FetchResponse>;

type SonarrClientOptions = {
  baseUrl: string;
  apiKey: string;
  fetchImpl?: FetchLike;
  now?: () => string;
  timeoutMs?: number;
};

type SonarrEpisodeFile = {
  id: number;
  path?: string;
  size?: number;
  quality?: {
    quality?: {
      name?: string;
      resolution?: number;
    };
  };
  mediaInfo?: {
    videoCodec?: string;
  };
  dateAdded?: string;
};

type SonarrImage = {
  coverType?: string;
  remoteUrl?: string;
  url?: string;
};

type SonarrEpisode = {
  id: number;
  seriesId?: number;
  title?: string;
  seriesTitle?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  episodeFile?: SonarrEpisodeFile | null;
};

type SonarrSeries = {
  id: number;
  title?: string;
  images?: SonarrImage[];
  statistics?: {
    episodeFileCount?: number;
  };
};

const SONARR_EPISODE_DETAIL_CONCURRENCY = 8;

function defaultNow(): string {
  return new Date().toISOString();
}

function defaultFetch(input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; redirect?: "error"; signal?: AbortSignal }): Promise<FetchResponse> {
  return fetch(input, init) as Promise<FetchResponse>;
}

function formatEpisodeCode(seasonNumber?: number, episodeNumber?: number): string | null {
  if (typeof seasonNumber !== "number" || typeof episodeNumber !== "number") {
    return null;
  }

  return `S${String(seasonNumber).padStart(2, "0")}E${String(episodeNumber).padStart(2, "0")}`;
}

function toResolutionLabel(resolution?: number): string | null {
  return typeof resolution === "number" ? `${resolution}p` : null;
}

function toArtworkUrl(baseUrl: string, image?: SonarrImage): string | null {
  if (!image) {
    return null;
  }

  if (image.remoteUrl?.trim()) {
    return image.remoteUrl.trim();
  }

  if (image.url?.trim()) {
    return new URL(image.url.trim(), `${baseUrl.replace(/\/$/, "")}/`).toString();
  }

  return null;
}

function pickImage(images: SonarrImage[] | undefined, coverType: string): SonarrImage | undefined {
  return images?.find((image) => image.coverType?.toLowerCase() === coverType);
}

async function discardResponseBody(response: FetchResponse): Promise<void> {
  try {
    if (response.body) {
      await response.body.cancel();
      return;
    }

    await response.text();
  } catch {
    // The status is the only upstream error detail exposed; body cleanup is best-effort.
  }
}

async function fetchJson(fetchImpl: FetchLike, url: string, apiKey: string, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
  const response = await fetchImpl(url, {
    signal: controller.signal,
    redirect: "error",
    headers: {
      "X-Api-Key": apiKey,
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    await discardResponseBody(response);
    throw new Error(`Sonarr request failed with status ${response.status}`);
  }

  return await response.json();
  } catch (error) {
    throw explainRefusedRedirect(error, "Sonarr");
  } finally { clearTimeout(timer); }
}

async function searchEpisode(fetchImpl: FetchLike, baseUrl: string, apiKey: string, timeoutMs: number, externalMediaId: string): Promise<{ commandId: number | null }> {
  const episodeId = Number(externalMediaId);
  if (!Number.isInteger(episodeId) || episodeId <= 0) throw new Error("Sonarr episode-id is ongeldig");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${baseUrl.replace(/\/$/, "")}/api/v3/command`, { method: "POST", signal: controller.signal, redirect: "error", headers: { "X-Api-Key": apiKey, Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify({ name: "EpisodeSearch", episodeIds: [episodeId] }) });
    if (!response.ok) { await discardResponseBody(response); throw new Error(`Sonarr zoekopdracht faalde met status ${response.status}`); }
    const payload = await response.json() as { id?: unknown };
    return { commandId: typeof payload?.id === "number" ? payload.id : null };
  } catch (error) {
    throw explainRefusedRedirect(error, "Sonarr");
  } finally { clearTimeout(timer); }
}

function assertEpisodesPayload(data: unknown): SonarrEpisode[] {
  if (!Array.isArray(data)) {
    throw new Error("Sonarr response payload was not an array");
  }

  if (data.some((entry) => (
    typeof entry !== "object" ||
    entry === null ||
    !("id" in entry) ||
    typeof entry.id !== "number" ||
    !Number.isInteger(entry.id) ||
    entry.id <= 0
  ))) {
    throw new Error("Sonarr episode response contained an invalid item");
  }

  return data as SonarrEpisode[];
}

function assertSeriesPayload(data: unknown): SonarrSeries[] {
  if (!Array.isArray(data)) {
    throw new Error("Sonarr response payload was not an array");
  }

  if (data.some((entry) => (
    typeof entry !== "object" ||
    entry === null ||
    !("id" in entry) ||
    typeof entry.id !== "number" ||
    !Number.isInteger(entry.id) ||
    entry.id <= 0
  ))) {
    throw new Error("Sonarr series response contained an invalid item");
  }

  return data as SonarrSeries[];
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await task(items[index]);
    }
  }

  await Promise.all(
    Array.from(
      { length: Math.min(concurrency, items.length) },
      () => worker(),
    ),
  );

  return results;
}

export function createSonarrClient(options: SonarrClientOptions) {
  const fetchImpl = options.fetchImpl ?? defaultFetch;
  const getNow = options.now ?? defaultNow;
  let warnings: string[] = [];

  return {
    searchMedia: (externalMediaId: string) => searchEpisode(fetchImpl, options.baseUrl, options.apiKey, options.timeoutMs ?? 15_000, externalMediaId),
    async listMedia(): Promise<MediaRecordInput[]> {
      warnings = [];
      const baseUrl = options.baseUrl.replace(/\/$/, "");
      const seriesData = await fetchJson(
        fetchImpl,
        `${baseUrl}/api/v3/series`,
        options.apiKey,
        options.timeoutMs ?? 15_000,
      );
      const timestamp = getNow();
      const series = assertSeriesPayload(seriesData);
      const seriesWithFiles = series.filter((entry) => (
        entry.statistics?.episodeFileCount === undefined || entry.statistics.episodeFileCount > 0
      ));
      const episodeResults = await mapWithConcurrency(
        seriesWithFiles,
        SONARR_EPISODE_DETAIL_CONCURRENCY,
        async (entry) => {
          try {
            const episodeData = await fetchJson(
              fetchImpl,
              `${baseUrl}/api/v3/episode?seriesId=${entry.id}&includeEpisodeFile=true`,
              options.apiKey,
              options.timeoutMs ?? 15_000,
            );

            return {
              group: {
                series: entry,
                episodes: assertEpisodesPayload(episodeData),
              },
              warning: null,
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : "Unknown Sonarr detail error";
            return {
              group: null,
              warning: `Afleveringsdetails mislukt voor serie ${entry.id}: ${message}`,
            };
          }
        },
      );
      warnings = episodeResults.flatMap((result) => result.warning === null ? [] : [result.warning]);
      const episodeGroups = episodeResults.flatMap((result) => result.group === null ? [] : [result.group]);

      return episodeGroups.flatMap(({ series: seriesEntry, episodes }) =>
        episodes.flatMap((episode) => {
          const episodeFile = episode.episodeFile;
          const path = episodeFile?.path;

          if (!path) {
            return [];
          }

          const codecRaw = episodeFile.mediaInfo?.videoCodec ?? null;
          const codecNormalized = normalizeCodec(codecRaw);
          const posterUrl = toArtworkUrl(baseUrl, pickImage(seriesEntry.images, "poster"));
          const backdropUrl = toArtworkUrl(baseUrl, pickImage(seriesEntry.images, "fanart"));

          return [
            {
              source: "sonarr",
              mediaType: "episode",
              title: episode.seriesTitle?.trim() || seriesEntry.title?.trim() || episode.title?.trim() || "Unknown series",
              secondaryTitle: formatEpisodeCode(episode.seasonNumber, episode.episodeNumber),
              codecRaw,
              codecNormalized,
              status: toCodecStatus(codecNormalized),
              resolution: toResolutionLabel(episodeFile.quality?.quality?.resolution),
              sizeBytes: episodeFile.size ?? null,
              path,
              qualityProfile: episodeFile.quality?.quality?.name ?? null,
              posterUrl,
              backdropUrl,
              externalMediaId: String(episode.id),
              seriesExternalId: String(seriesEntry.id),
              updatedAt: timestamp,
              lastImportedAt: episodeFile.dateAdded ?? null,
            },
          ];
        }),
      );
    },
    consumeWarnings(): string[] {
      const currentWarnings = warnings;
      warnings = [];
      return currentWarnings;
    },
  };
}
