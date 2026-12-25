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

type RadarrClientOptions = {
  baseUrl: string;
  apiKey: string;
  fetchImpl?: FetchLike;
  now?: () => string;
  timeoutMs?: number;
};

type RadarrMovieFile = {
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

type RadarrImage = {
  coverType?: string;
  remoteUrl?: string;
  url?: string;
};

type RadarrMovie = {
  id: number;
  title?: string;
  year?: number;
  images?: RadarrImage[];
  movieFile?: RadarrMovieFile | null;
};

function defaultNow(): string {
  return new Date().toISOString();
}

function defaultFetch(input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; redirect?: "error"; signal?: AbortSignal }): Promise<FetchResponse> {
  return fetch(input, init) as Promise<FetchResponse>;
}

function toResolutionLabel(resolution?: number): string | null {
  return typeof resolution === "number" ? `${resolution}p` : null;
}

function toArtworkUrl(baseUrl: string, image?: RadarrImage): string | null {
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

function pickImage(images: RadarrImage[] | undefined, coverType: string): RadarrImage | undefined {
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
    throw new Error(`Radarr request failed with status ${response.status}`);
  }

  return await response.json();
  } catch (error) {
    throw explainRefusedRedirect(error, "Radarr");
  } finally { clearTimeout(timer); }
}

async function searchMovie(fetchImpl: FetchLike, baseUrl: string, apiKey: string, timeoutMs: number, externalMediaId: string): Promise<{ commandId: number | null }> {
  const movieId = Number(externalMediaId);
  if (!Number.isInteger(movieId) || movieId <= 0) throw new Error("Radarr film-id is ongeldig");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${baseUrl.replace(/\/$/, "")}/api/v3/command`, { method: "POST", signal: controller.signal, redirect: "error", headers: { "X-Api-Key": apiKey, Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify({ name: "MoviesSearch", movieIds: [movieId] }) });
    if (!response.ok) { await discardResponseBody(response); throw new Error(`Radarr zoekopdracht faalde met status ${response.status}`); }
    const payload = await response.json() as { id?: unknown };
    return { commandId: typeof payload?.id === "number" ? payload.id : null };
  } catch (error) {
    throw explainRefusedRedirect(error, "Radarr");
  } finally { clearTimeout(timer); }
}

function assertMoviesPayload(data: unknown): RadarrMovie[] {
  if (!Array.isArray(data)) {
    throw new Error("Radarr response payload was not an array");
  }

  if (data.some((entry) => (
    typeof entry !== "object" ||
    entry === null ||
    !("id" in entry) ||
    typeof entry.id !== "number" ||
    !Number.isInteger(entry.id) ||
    entry.id <= 0
  ))) {
    throw new Error("Radarr response contained an invalid item");
  }

  return data as RadarrMovie[];
}

export function createRadarrClient(options: RadarrClientOptions) {
  const fetchImpl = options.fetchImpl ?? defaultFetch;
  const getNow = options.now ?? defaultNow;

  return {
    searchMedia: (externalMediaId: string) => searchMovie(fetchImpl, options.baseUrl, options.apiKey, options.timeoutMs ?? 15_000, externalMediaId),
    async listMedia(): Promise<MediaRecordInput[]> {
      const data = await fetchJson(
        fetchImpl,
        `${options.baseUrl.replace(/\/$/, "")}/api/v3/movie`,
        options.apiKey,
        options.timeoutMs ?? 15_000,
      );
      const timestamp = getNow();
      const movies = assertMoviesPayload(data);

      return movies.flatMap((movie) => {
        const movieFile = movie.movieFile;
        const path = movieFile?.path;

        if (!path) {
          return [];
        }

        const codecRaw = movieFile.mediaInfo?.videoCodec ?? null;
        const codecNormalized = normalizeCodec(codecRaw);
        const posterUrl = toArtworkUrl(options.baseUrl, pickImage(movie.images, "poster"));
        const backdropUrl = toArtworkUrl(options.baseUrl, pickImage(movie.images, "fanart"));

        return [
          {
            source: "radarr",
            mediaType: "movie",
            title: movie.title?.trim() || "Unknown movie",
            secondaryTitle: typeof movie.year === "number" ? String(movie.year) : null,
            codecRaw,
            codecNormalized,
            status: toCodecStatus(codecNormalized),
            resolution: toResolutionLabel(movieFile.quality?.quality?.resolution),
            sizeBytes: movieFile.size ?? null,
            path,
            qualityProfile: movieFile.quality?.quality?.name ?? null,
            posterUrl,
            backdropUrl,
            externalMediaId: String(movie.id),
            updatedAt: timestamp,
            lastImportedAt: movieFile.dateAdded ?? null,
          },
        ];
      });
    },
  };
}
