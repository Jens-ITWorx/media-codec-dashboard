import type { DatabaseConnection } from "../db/connection";
import { getSeriesIdFromGroupKey } from "../domain/seriesGrouping";
import { physicalMediaCte } from "./statisticsService";

export type LibraryWallFilm = {
  id: number;
  title: string;
  year: string | null;
  bytes: number;
  status: "av1" | "non-av1" | "unknown";
  codec: "av1" | "h265" | "h264" | "other" | "unknown";
  posterUrl: string | null;
  resolution: string | null;
};

export type LibraryWallSeries = {
  id: string;
  title: string;
  episodes: number;
  bytes: number;
  av1Bytes: number;
  hevcBytes: number;
  h264Bytes: number;
  otherBytes: number;
  unknownBytes: number;
  posterUrl: string | null;
};

export type LibraryWallPayload = {
  generatedAt: string;
  totals: {
    bytes: number;
    av1Bytes: number;
    hevcBytes: number;
    h264Bytes: number;
    otherBytes: number;
    unknownBytes: number;
    films: { count: number; bytes: number };
    series: { count: number; bytes: number };
  };
  films: LibraryWallFilm[];
  series: LibraryWallSeries[];
  unsized: { films: number; episodes: number };
};

type Revision = { total: number; latestUpdatedAt: string | null };

type FilmRow = {
  id: number; title: string; year: string | null; bytes: number; status: string; codec: string;
  poster_url: string | null; resolution: string | null;
};
type SeriesRow = {
  group_key: string; title: string; episodes: number; bytes: number;
  av1_bytes: number; hevc_bytes: number; h264_bytes: number; other_bytes: number; unknown_bytes: number;
  poster_url: string | null;
};
type UnsizedRow = { films: number; episodes: number };

// Same classes as distributions.codecs in the statistics: a missing or empty
// codec is unknown, anything that is not AV1, H.265 or H.264 is other.
const codecClassSql = `
  CASE LOWER(COALESCE(NULLIF(codec_normalized, ''), 'unknown'))
    WHEN 'av1' THEN 'av1' WHEN 'h265' THEN 'h265' WHEN 'h264' THEN 'h264'
    WHEN 'unknown' THEN 'unknown' ELSE 'other' END
`;
const sizedSql = "size_bytes IS NOT NULL AND size_bytes > 0";

export function createLibraryWallService(
  database: DatabaseConnection,
  deps: { getRevision: () => Revision },
): { get(): LibraryWallPayload } {
  const filmStatement = database.prepare(`${physicalMediaCte}
    SELECT id, title, secondary_title AS year, size_bytes AS bytes, status,
      ${codecClassSql} AS codec, NULLIF(poster_url, '') AS poster_url, resolution
    FROM physical_media
    WHERE media_type = 'movie' AND ${sizedSql}
    ORDER BY size_bytes DESC, id ASC
  `);
  // The group key matches createSeriesSummarySql in mediaRepository.
  // `episodes` is the logical count of /series: every media_items row of the
  // group, unsized and multi-episode references included. Bytes stay physical.
  const seriesStatement = database.prepare(`${physicalMediaCte}, episodes AS (
    SELECT
      CASE
        WHEN series_external_id IS NOT NULL AND series_external_id <> ''
          THEN 'v1:sonarr:' || instance_id || ':' || series_external_id
        ELSE 'v1:sonarr:' || instance_id || ':legacy-media-' || id
      END AS group_key,
      title, size_bytes, poster_url, ${codecClassSql} AS codec
    FROM physical_media
    WHERE media_type = 'episode' AND ${sizedSql}
  ), logical AS (
    SELECT
      CASE
        WHEN series_external_id IS NOT NULL AND series_external_id <> ''
          THEN 'v1:sonarr:' || instance_id || ':' || series_external_id
        ELSE 'v1:sonarr:' || instance_id || ':legacy-media-' || id
      END AS group_key,
      COUNT(*) AS n
    FROM media_items WHERE media_type = 'episode' GROUP BY group_key
  )
    SELECT group_key, MIN(title) AS title,
      logical.n AS episodes, SUM(size_bytes) AS bytes,
      SUM(CASE WHEN codec = 'av1' THEN size_bytes ELSE 0 END) AS av1_bytes,
      SUM(CASE WHEN codec = 'h265' THEN size_bytes ELSE 0 END) AS hevc_bytes,
      SUM(CASE WHEN codec = 'h264' THEN size_bytes ELSE 0 END) AS h264_bytes,
      SUM(CASE WHEN codec = 'other' THEN size_bytes ELSE 0 END) AS other_bytes,
      SUM(CASE WHEN codec = 'unknown' THEN size_bytes ELSE 0 END) AS unknown_bytes,
      MIN(NULLIF(poster_url, '')) AS poster_url
    FROM episodes JOIN logical USING (group_key)
    GROUP BY group_key
    ORDER BY bytes DESC, group_key ASC
  `);
  const unsizedStatement = database.prepare(`${physicalMediaCte}
    SELECT
      COALESCE(SUM(CASE WHEN media_type = 'movie' THEN 1 ELSE 0 END), 0) AS films,
      COALESCE(SUM(CASE WHEN media_type = 'episode' THEN 1 ELSE 0 END), 0) AS episodes
    FROM physical_media WHERE NOT (${sizedSql})
  `);

  let cached: { key: string; payload: LibraryWallPayload } | null = null;

  function build(): LibraryWallPayload {
    const films = (filmStatement.all() as FilmRow[]).map((row): LibraryWallFilm => ({
      id: row.id,
      title: row.title,
      year: row.year,
      bytes: row.bytes,
      status: row.status as LibraryWallFilm["status"],
      codec: row.codec as LibraryWallFilm["codec"],
      posterUrl: row.poster_url,
      resolution: row.resolution,
    }));
    const series = (seriesStatement.all() as SeriesRow[]).map((row): LibraryWallSeries => ({
      id: getSeriesIdFromGroupKey(row.group_key),
      title: row.title,
      episodes: row.episodes,
      bytes: row.bytes,
      av1Bytes: row.av1_bytes,
      hevcBytes: row.hevc_bytes,
      h264Bytes: row.h264_bytes,
      otherBytes: row.other_bytes,
      unknownBytes: row.unknown_bytes,
      posterUrl: row.poster_url,
    }));
    const unsized = unsizedStatement.get() as UnsizedRow;

    const totals = {
      bytes: 0, av1Bytes: 0, hevcBytes: 0, h264Bytes: 0, otherBytes: 0, unknownBytes: 0,
      films: { count: films.length, bytes: 0 },
      series: { count: series.length, bytes: 0 },
    };
    for (const film of films) {
      totals.films.bytes += film.bytes;
      if (film.codec === "av1") totals.av1Bytes += film.bytes;
      else if (film.codec === "h265") totals.hevcBytes += film.bytes;
      else if (film.codec === "h264") totals.h264Bytes += film.bytes;
      else if (film.codec === "other") totals.otherBytes += film.bytes;
      else totals.unknownBytes += film.bytes;
    }
    for (const entry of series) {
      totals.series.bytes += entry.bytes;
      totals.av1Bytes += entry.av1Bytes;
      totals.hevcBytes += entry.hevcBytes;
      totals.h264Bytes += entry.h264Bytes;
      totals.otherBytes += entry.otherBytes;
      totals.unknownBytes += entry.unknownBytes;
    }
    totals.bytes = totals.films.bytes + totals.series.bytes;

    return {
      generatedAt: new Date().toISOString(),
      totals,
      films,
      series,
      unsized: { films: unsized.films, episodes: unsized.episodes },
    };
  }

  return {
    get() {
      const key = JSON.stringify(deps.getRevision());
      if (cached?.key === key) return cached.payload;
      const payload = build();
      cached = { key, payload };
      return payload;
    },
  };
}
