import type { Codec, CodecStatus } from "../domain/media";
import { getPriorityScoreSql } from "../domain/priorityScoring";
import { getSeriesIdFromGroupKey } from "../domain/seriesGrouping";
import type { DatabaseConnection } from "../db/connection";
import { resolutionGroupSql, type LibraryFilters } from "../domain/filters";

export type MediaSource = "radarr" | "sonarr";
export type MediaType = "episode" | "movie";

export type MediaRecord = {
  id: number;
  source: MediaSource;
  instanceId: string;
  mediaType: MediaType;
  title: string;
  secondaryTitle: string | null;
  codecRaw: string | null;
  codecNormalized: Codec;
  status: CodecStatus;
  resolution: string | null;
  sizeBytes: number | null;
  path: string;
  qualityProfile: string | null;
  posterUrl?: string | null;
  backdropUrl?: string | null;
  externalMediaId: string;
  seriesExternalId: string | null;
  updatedAt: string;
  lastImportedAt: string | null;
};

export type MediaRecordInput = Omit<MediaRecord, "id" | "instanceId" | "seriesExternalId"> & {
  instanceId?: string;
  seriesExternalId?: string | null;
};

export type MediaQueryOrder = "default" | "films" | "priorities";
export type MediaSort = "default" | "title" | "size" | "updated" | "codec" | "priority";

export type MediaQueryOptions = {
  resolution?: LibraryFilters["resolution"];
  imported?: LibraryFilters["imported"];
  importedFrom?: string;
  importedTo?: string;
  qualityPaths?: string[];
  qualityExcludePaths?: string[];
  qualityMediaIds?: number[];
  qualityExcludeMediaIds?: number[];
  codec?: Codec;
  limit?: number;
  mediaType?: MediaType;
  minSizeBytes?: number;
  offset?: number;
  order?: MediaQueryOrder;
  priorityOnly?: boolean;
  search?: string;
  source?: MediaSource;
  status?: CodecStatus;
  sort?: MediaSort;
  direction?: "asc" | "desc";
};

export type MediaSummaryCounts = {
  av1: number;
  nonAv1: number;
  total: number;
  unknown: number;
};

export type ConversionInsightStats = {
  av1SizeBytes: number;
  h264BacklogSizeBytes: number;
  h265BacklogSizeBytes: number;
  nonAv1SizeBytes: number;
  prioritySizeBytes: number;
  totalSizeBytes: number;
  unknownSizeBytes: number;
};

export type MediaRepositoryRevision = {
  latestUpdatedAt: string | null;
  total: number;
};

export type SeriesSummaryRecord = {
  id: string;
  av1Count: number;
  backlogCount: number;
  episodeCount: number;
  latestImportedAt: string | null;
  posterUrl: string | null;
  backdropUrl: string | null;
  status: CodecStatus;
  title: string;
  unknownCount: number;
};

export type SeriesSummaryQueryOptions = Pick<MediaQueryOptions, "codec" | "search" | "status" | "resolution" | "imported" | "importedFrom" | "importedTo" | "qualityPaths" | "qualityExcludePaths" | "qualityMediaIds" | "qualityExcludeMediaIds">;

type MediaRow = {
  id: number;
  source: MediaSource;
  instance_id: string;
  media_type: MediaType;
  title: string;
  secondary_title: string | null;
  codec_raw: string | null;
  codec_normalized: Codec;
  status: CodecStatus;
  resolution: string | null;
  size_bytes: number | null;
  path: string;
  quality_profile: string | null;
  poster_url: string | null;
  backdrop_url: string | null;
  external_media_id: string;
  series_external_id: string | null;
  updated_at: string;
  last_imported_at: string | null;
};

type SeriesSummaryRow = {
  av1_count: number;
  backdrop_url: string | null;
  backlog_count: number;
  episode_count: number;
  group_key: string;
  latest_imported_at: string | null;
  poster_url: string | null;
  title: string;
  unknown_count: number;
};

type ConversionInsightStatsRow = {
  av1_size_bytes: number;
  h264_backlog_size_bytes: number;
  h265_backlog_size_bytes: number;
  non_av1_size_bytes: number;
  priority_size_bytes: number;
  total_size_bytes: number;
  unknown_size_bytes: number;
};

function mapRow(row: MediaRow): MediaRecord {
  return {
    id: row.id,
    source: row.source,
    instanceId: row.instance_id,
    mediaType: row.media_type,
    title: row.title,
    secondaryTitle: row.secondary_title,
    codecRaw: row.codec_raw,
    codecNormalized: row.codec_normalized,
    status: row.status,
    resolution: row.resolution,
    sizeBytes: row.size_bytes,
    path: row.path,
    qualityProfile: row.quality_profile,
    posterUrl: row.poster_url,
    backdropUrl: row.backdrop_url,
    externalMediaId: row.external_media_id,
    seriesExternalId: row.series_external_id,
    updatedAt: row.updated_at,
    lastImportedAt: row.last_imported_at,
  };
}

function toSeriesStatus(backlogCount: number, unknownCount: number): CodecStatus {
  if (backlogCount > 0) {
    return "non-av1";
  }

  if (unknownCount > 0) {
    return "unknown";
  }

  return "av1";
}

function mapSeriesSummaryRow(row: SeriesSummaryRow): SeriesSummaryRecord {
  return {
    id: getSeriesIdFromGroupKey(row.group_key),
    av1Count: row.av1_count,
    backdropUrl: row.backdrop_url,
    backlogCount: row.backlog_count,
    episodeCount: row.episode_count,
    latestImportedAt: row.latest_imported_at,
    posterUrl: row.poster_url,
    status: toSeriesStatus(row.backlog_count, row.unknown_count),
    title: row.title,
    unknownCount: row.unknown_count,
  };
}

// SQLite's default SQLITE_MAX_VARIABLE_NUMBER leaves ample room at this width.
const ID_CHUNK_SIZE = 500;

function getSelectColumns(): string {
  return `
    id,
    source,
    instance_id,
    media_type,
    title,
    secondary_title,
    codec_raw,
    codec_normalized,
    status,
    resolution,
    size_bytes,
    path,
    quality_profile,
    poster_url,
    backdrop_url,
    external_media_id,
    series_external_id,
    updated_at,
    last_imported_at
  `;
}

function buildWhereClause(options: MediaQueryOptions): {
  params: Record<string, number | string>;
  whereSql: string;
} {
  const clauses: string[] = [];
  const params: Record<string, number | string> = {};

  if (options.resolution && options.resolution !== "all") {
    clauses.push(`(${resolutionGroupSql()}) = @resolution`); params.resolution = options.resolution;
  }
  if (options.imported === "known") clauses.push("julianday(last_imported_at) IS NOT NULL");
  if (options.imported === "unknown") clauses.push("julianday(last_imported_at) IS NULL");
  if (options.importedFrom) { clauses.push("julianday(last_imported_at) >= julianday(@importedFrom)"); params.importedFrom = options.importedFrom; }
  if (options.importedTo) { clauses.push("julianday(last_imported_at) < julianday(@importedTo) + 1"); params.importedTo = options.importedTo; }
  if (options.qualityPaths) { clauses.push("path COLLATE NOCASE IN (SELECT value FROM json_each(@qualityPaths))"); params.qualityPaths = JSON.stringify(options.qualityPaths); }
  if (options.qualityExcludePaths) { clauses.push("path COLLATE NOCASE NOT IN (SELECT value FROM json_each(@qualityExcludePaths))"); params.qualityExcludePaths = JSON.stringify(options.qualityExcludePaths); }
  if (options.qualityMediaIds) { clauses.push("id IN (SELECT CAST(value AS INTEGER) FROM json_each(@qualityMediaIds))"); params.qualityMediaIds = JSON.stringify(options.qualityMediaIds); }
  if (options.qualityExcludeMediaIds) { clauses.push("id NOT IN (SELECT CAST(value AS INTEGER) FROM json_each(@qualityExcludeMediaIds))"); params.qualityExcludeMediaIds = JSON.stringify(options.qualityExcludeMediaIds); }

  if (options.source) {
    clauses.push("source = @source");
    params.source = options.source;
  }

  if (options.mediaType) {
    clauses.push("media_type = @mediaType");
    params.mediaType = options.mediaType;
  }

  if (options.status) {
    clauses.push("status = @status");
    params.status = options.status;
  }

  if (options.codec) {
    clauses.push("codec_normalized = @codec");
    params.codec = options.codec;
  }

  if (options.priorityOnly === true) {
    clauses.push("status <> 'av1'");
  }

  if (options.minSizeBytes != null) {
    clauses.push("size_bytes >= @minSizeBytes");
    params.minSizeBytes = options.minSizeBytes;
  }

  const search = options.search?.trim().toLowerCase() ?? "";

  if (search.length > 0) {
    clauses.push(`
      LOWER(
        title || ' ' ||
        COALESCE(secondary_title, '') || ' ' ||
        path || ' ' ||
        COALESCE(quality_profile, '') || ' ' ||
        COALESCE(codec_raw, '')
      ) LIKE @search
    `);
    params.search = `%${search}%`;
    params.searchPrefix = `${search}%`;
  }

  return {
    params,
    whereSql: clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "",
  };
}

/** A search finds a title by its own name before it finds one by a path, profile or codec that mentions the words. */
const TITLE_MATCH_RANK_SQL = "CASE WHEN LOWER(title) LIKE @searchPrefix THEN 0 WHEN LOWER(title) LIKE @search THEN 1 ELSE 2 END";

function toOrderSql(order: MediaQueryOrder = "default", sort: MediaSort = "default", direction: "asc" | "desc" = "asc"): string {
  const sqlDirection = direction === "desc" ? "DESC" : "ASC";
  if (sort === "title") return `ORDER BY title COLLATE NOCASE ${sqlDirection}, id ASC`;
  if (sort === "size") return `ORDER BY COALESCE(size_bytes, -1) ${sqlDirection}, title COLLATE NOCASE ASC, id ASC`;
  if (sort === "updated") return `ORDER BY COALESCE(last_imported_at, updated_at) ${sqlDirection}, title COLLATE NOCASE ASC, id ASC`;
  if (sort === "codec") return `ORDER BY codec_normalized ${sqlDirection}, title COLLATE NOCASE ASC, id ASC`;
  if (sort === "priority") return `ORDER BY (${getPriorityScoreSql()}) ${sqlDirection}, title COLLATE NOCASE ASC, id ASC`;
  if (order === "films") {
    return "ORDER BY title COLLATE NOCASE ASC, COALESCE(secondary_title, '') COLLATE NOCASE ASC, id ASC";
  }

  if (order === "priorities") {
    return `
      ORDER BY
        (${getPriorityScoreSql()}) DESC,
        title COLLATE NOCASE ASC,
        COALESCE(secondary_title, '') COLLATE NOCASE ASC,
        id ASC
    `;
  }

  return "ORDER BY source ASC, media_type ASC, title ASC, external_media_id ASC";
}

function buildSeriesWhereClause(options: SeriesSummaryQueryOptions = {}): {
  params: Record<string, number | string>;
  whereSql: string;
} {
  return buildWhereClause({
    ...options,
    codec: options.codec,
    mediaType: "episode",
    search: options.search,
    source: "sonarr",
    status: options.status,
  });
}

function createSeriesSummarySql(whereSql: string): string {
  return `
    WITH filtered AS (
      SELECT
        CASE
          WHEN series_external_id IS NOT NULL AND series_external_id <> ''
            THEN 'v1:sonarr:' || instance_id || ':' || series_external_id
          ELSE 'v1:sonarr:' || instance_id || ':legacy-media-' || id
        END AS group_key,
        title,
        status,
        poster_url,
        backdrop_url,
        last_imported_at
      FROM media_items
      ${whereSql}
    )
    SELECT
      group_key,
      MIN(title) AS title,
      COUNT(*) AS episode_count,
      COALESCE(SUM(CASE WHEN status = 'av1' THEN 1 ELSE 0 END), 0) AS av1_count,
      COALESCE(SUM(CASE WHEN status = 'non-av1' THEN 1 ELSE 0 END), 0) AS backlog_count,
      COALESCE(SUM(CASE WHEN status = 'unknown' THEN 1 ELSE 0 END), 0) AS unknown_count,
      MAX(last_imported_at) AS latest_imported_at,
      MIN(NULLIF(poster_url, '')) AS poster_url,
      MIN(NULLIF(backdrop_url, '')) AS backdrop_url
    FROM filtered
    GROUP BY group_key
  `;
}

/**
 * Counts writes to media_items made through each connection. The counter
 * lives in JavaScript, so unlike a counter table it never moves back when a
 * transaction rolls back: a reused value could otherwise match a cached
 * revision for different data. One counter per connection, shared by every
 * repository on it (a second registration would replace the SQL function).
 */
const mediaWriteCounters = new WeakMap<DatabaseConnection, { writes: number } | null>();

function mediaWriteCounter(database: DatabaseConnection): { writes: number } | null {
  if (mediaWriteCounters.has(database)) return mediaWriteCounters.get(database)!;
  let counter: { writes: number } | null = { writes: 0 };
  try {
    const target = counter;
    database.function("media_items_revision_bump", { deterministic: false }, () => { target.writes += 1; return null; });
    database.exec(`
      CREATE TEMP TRIGGER IF NOT EXISTS media_items_revision_insert AFTER INSERT ON main.media_items
        BEGIN SELECT media_items_revision_bump(); END;
      CREATE TEMP TRIGGER IF NOT EXISTS media_items_revision_update AFTER UPDATE ON main.media_items
        BEGIN SELECT media_items_revision_bump(); END;
      CREATE TEMP TRIGGER IF NOT EXISTS media_items_revision_delete AFTER DELETE ON main.media_items
        BEGIN SELECT media_items_revision_bump(); END;
    `);
  } catch {
    // Without triggers (e.g. a connection that cannot create them) every
    // revision read queries the table, as before.
    counter = null;
  }
  mediaWriteCounters.set(database, counter);
  return counter;
}

export function createMediaRepository(database: DatabaseConnection) {
  const revisionStatement = database.prepare("SELECT COUNT(*) AS total, MAX(updated_at) AS latestUpdatedAt FROM media_items");
  let cachedRevision: { key: string; revision: MediaRepositoryRevision } | null = null;
  const revisionKey = (): string | null => {
    const counter = mediaWriteCounter(database);
    // data_version moves when another connection commits.
    return counter ? `${counter.writes}:${String(database.pragma("data_version", { simple: true }))}` : null;
  };
  const ensureSourceInstanceStatement = database.prepare(`
    INSERT OR IGNORE INTO source_instances (
      source,
      instance_id,
      label,
      configured
    ) VALUES (
      @source,
      @instanceId,
      @instanceId,
      0
    )
  `);
  const upsertStatement = database.prepare(`
    INSERT INTO media_items (
      source,
      instance_id,
      media_type,
      title,
      secondary_title,
      codec_raw,
      codec_normalized,
      status,
      resolution,
      size_bytes,
      path,
      quality_profile,
      poster_url,
      backdrop_url,
      external_media_id,
      series_external_id,
      updated_at,
      last_imported_at
    ) VALUES (
      @source,
      @instanceId,
      @mediaType,
      @title,
      @secondaryTitle,
      @codecRaw,
      @codecNormalized,
      @status,
      @resolution,
      @sizeBytes,
      @path,
      @qualityProfile,
      @posterUrl,
      @backdropUrl,
      @externalMediaId,
      @seriesExternalId,
      @updatedAt,
      @lastImportedAt
    )
    ON CONFLICT(source, instance_id, media_type, external_media_id) DO UPDATE SET
      title = excluded.title,
      secondary_title = excluded.secondary_title,
      codec_raw = excluded.codec_raw,
      codec_normalized = excluded.codec_normalized,
      status = excluded.status,
      resolution = excluded.resolution,
      size_bytes = excluded.size_bytes,
      path = excluded.path,
      quality_profile = excluded.quality_profile,
      poster_url = excluded.poster_url,
      backdrop_url = excluded.backdrop_url,
      series_external_id = excluded.series_external_id,
      updated_at = excluded.updated_at,
      last_imported_at = excluded.last_imported_at
    WHERE media_items.title IS NOT excluded.title
      OR media_items.secondary_title IS NOT excluded.secondary_title
      OR media_items.codec_raw IS NOT excluded.codec_raw
      OR media_items.codec_normalized IS NOT excluded.codec_normalized
      OR media_items.status IS NOT excluded.status
      OR media_items.resolution IS NOT excluded.resolution
      OR media_items.size_bytes IS NOT excluded.size_bytes
      OR media_items.path IS NOT excluded.path
      OR media_items.quality_profile IS NOT excluded.quality_profile
      OR media_items.poster_url IS NOT excluded.poster_url
      OR media_items.backdrop_url IS NOT excluded.backdrop_url
      OR media_items.series_external_id IS NOT excluded.series_external_id
      OR media_items.last_imported_at IS NOT excluded.last_imported_at
  `);

  const listStatement = database.prepare(`
    SELECT ${getSelectColumns()}
    FROM media_items
    ORDER BY source ASC, media_type ASC, title ASC, external_media_id ASC
  `);

  const getByIdStatement = database.prepare(`
    SELECT ${getSelectColumns()}
    FROM media_items
    WHERE id = @id
  `);

  const upsertManyTransaction = database.transaction((records: MediaRecordInput[]) => {
    let changed = 0;
    for (const record of records) {
      const instanceId = record.instanceId ?? "default";
      ensureSourceInstanceStatement.run({
        source: record.source,
        instanceId,
      });
      changed += upsertStatement.run({
        ...record,
        instanceId,
        posterUrl: record.posterUrl ?? null,
        backdropUrl: record.backdropUrl ?? null,
        seriesExternalId: record.seriesExternalId ?? null,
      }).changes;
    }
    return changed;
  });

  return {
    upsertMany(records: MediaRecordInput[]): number {
      return upsertManyTransaction(records);
    },

    listAll(): MediaRecord[] {
      return listStatement.all().map((row) => mapRow(row as MediaRow));
    },

    getById(id: number): MediaRecord | null {
      const row = getByIdStatement.get({ id }) as MediaRow | undefined;
      return row ? mapRow(row) : null;
    },

    listByCanonicalPaths(paths: readonly string[]): MediaRecord[] {
      if (paths.length === 0) return [];
      const keys = [...new Set(paths.map((path) => path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase()))];
      return database.prepare(`SELECT ${getSelectColumns()} FROM media_items
        WHERE lower(rtrim(replace(path, char(92), '/'), '/')) IN (SELECT value FROM json_each(?))
        ORDER BY id ASC`).all(JSON.stringify(keys)).map((row) => mapRow(row as MediaRow));
    },

    listByIds(ids: readonly number[]): MediaRecord[] {
      if (ids.length === 0) return [];
      const unique = [...new Set(ids)];
      const records: MediaRecord[] = [];
      // SQLite caps host parameters per statement, so read wide selections in chunks.
      for (let offset = 0; offset < unique.length; offset += ID_CHUNK_SIZE) {
        const chunk = unique.slice(offset, offset + ID_CHUNK_SIZE);
        const statement = database.prepare(`
          SELECT ${getSelectColumns()}
          FROM media_items
          WHERE id IN (${chunk.map(() => "?").join(", ")})
        `);
        records.push(...statement.all(...chunk).map((row) => mapRow(row as MediaRow)));
      }
      return records;
    },

    queryItems(options: MediaQueryOptions = {}): MediaRecord[] {
      const { params, whereSql } = buildWhereClause(options);
      const limitSql = options.limit == null ? "" : "LIMIT @limit OFFSET @offset";
      const statement = database.prepare(`
        SELECT ${getSelectColumns()}
        FROM media_items
        ${whereSql}
        ${params.search ? toOrderSql(options.order, options.sort, options.direction).replace(/^ORDER BY /, `ORDER BY ${TITLE_MATCH_RANK_SQL}, `) : toOrderSql(options.order, options.sort, options.direction)}
        ${limitSql}
      `);

      return statement
        .all({
          ...params,
          limit: options.limit ?? -1,
          offset: options.offset ?? 0,
        })
        .map((row) => mapRow(row as MediaRow));
    },

    countItems(options: MediaQueryOptions = {}): number {
      const { params, whereSql } = buildWhereClause(options);
      const statement = database.prepare(`
        SELECT COUNT(*) AS count
        FROM media_items
        ${whereSql}
      `);
      const row = statement.get(params) as { count: number };

      return row.count;
    },

    querySeriesSummaries(options: SeriesSummaryQueryOptions = {}): SeriesSummaryRecord[] {
      const { params, whereSql } = buildSeriesWhereClause(options);
      const statement = database.prepare(`
        ${createSeriesSummarySql(whereSql)}
        ORDER BY title COLLATE NOCASE ASC, group_key COLLATE NOCASE ASC
      `);

      return statement.all(params).map((row) => mapSeriesSummaryRow(row as SeriesSummaryRow));
    },

    countSeriesSummaries(options: SeriesSummaryQueryOptions = {}): number {
      const { params, whereSql } = buildSeriesWhereClause(options);
      const statement = database.prepare(`
        SELECT COUNT(*) AS count
        FROM (
          ${createSeriesSummarySql(whereSql)}
        )
      `);
      const row = statement.get(params) as { count: number };

      return row.count;
    },

    querySeriesItems(groupKey: string, options: SeriesSummaryQueryOptions = {}): MediaRecord[] {
      const { params, whereSql } = buildSeriesWhereClause(options);
      const identitySql = `
        CASE
          WHEN series_external_id IS NOT NULL AND series_external_id <> ''
            THEN 'v1:sonarr:' || instance_id || ':' || series_external_id
          ELSE 'v1:sonarr:' || instance_id || ':legacy-media-' || id
        END
      `;
      const groupWhereSql = whereSql
        ? `${whereSql} AND ${identitySql} = @groupKey`
        : `WHERE ${identitySql} = @groupKey`;
      const statement = database.prepare(`
        SELECT ${getSelectColumns()}
        FROM media_items
        ${groupWhereSql}
        ORDER BY COALESCE(secondary_title, '') COLLATE NOCASE ASC, external_media_id ASC, id ASC
      `);

      return statement
        .all({
          ...params,
          groupKey,
        })
        .map((row) => mapRow(row as MediaRow));
    },

    getSummary(): MediaSummaryCounts {
      const row = database
        .prepare(
          `
            SELECT
              COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN status = 'av1' THEN 1 ELSE 0 END), 0) AS av1,
              COALESCE(SUM(CASE WHEN status = 'non-av1' THEN 1 ELSE 0 END), 0) AS nonAv1,
              COALESCE(SUM(CASE WHEN status = 'unknown' THEN 1 ELSE 0 END), 0) AS unknown
            FROM media_items
          `,
        )
        .get() as MediaSummaryCounts;

      return {
        av1: row.av1,
        nonAv1: row.nonAv1,
        total: row.total,
        unknown: row.unknown,
      };
    },

    getSourceCounts(): Record<MediaSource, number> {
      const rows = database
        .prepare(
          `
            SELECT source, COUNT(*) AS count
            FROM media_items
            GROUP BY source
          `,
        )
        .all() as Array<{ count: number; source: MediaSource }>;

      return rows.reduce<Record<MediaSource, number>>(
        (counts, row) => {
          counts[row.source] = row.count;
          return counts;
        },
        {
          radarr: 0,
          sonarr: 0,
        },
      );
    },

    getConversionInsightStats(): ConversionInsightStats {
      const row = database
        .prepare(
          `
            WITH physical_media AS (
              SELECT status, codec_normalized, size_bytes
              FROM media_items
              WHERE id IN (
                SELECT MIN(id)
                FROM media_items
                GROUP BY path COLLATE NOCASE
              )
            )
            SELECT
              COALESCE(SUM(size_bytes), 0) AS total_size_bytes,
              COALESCE(SUM(CASE WHEN status = 'av1' THEN size_bytes ELSE 0 END), 0) AS av1_size_bytes,
              COALESCE(SUM(CASE WHEN status = 'non-av1' THEN size_bytes ELSE 0 END), 0) AS non_av1_size_bytes,
              COALESCE(SUM(CASE WHEN status = 'unknown' THEN size_bytes ELSE 0 END), 0) AS unknown_size_bytes,
              COALESCE(SUM(CASE WHEN status <> 'av1' THEN size_bytes ELSE 0 END), 0) AS priority_size_bytes,
              COALESCE(SUM(CASE WHEN status <> 'av1' AND codec_normalized = 'h265' THEN size_bytes ELSE 0 END), 0) AS h265_backlog_size_bytes,
              COALESCE(SUM(CASE WHEN status <> 'av1' AND codec_normalized = 'h264' THEN size_bytes ELSE 0 END), 0) AS h264_backlog_size_bytes
            FROM physical_media
          `,
        )
        .get() as ConversionInsightStatsRow;

      return {
        av1SizeBytes: row.av1_size_bytes,
        h264BacklogSizeBytes: row.h264_backlog_size_bytes,
        h265BacklogSizeBytes: row.h265_backlog_size_bytes,
        nonAv1SizeBytes: row.non_av1_size_bytes,
        prioritySizeBytes: row.priority_size_bytes,
        totalSizeBytes: row.total_size_bytes,
        unknownSizeBytes: row.unknown_size_bytes,
      };
    },

    getTopConversionCandidate(): MediaRecord | null {
      const statement = database.prepare(`
        SELECT ${getSelectColumns()}
        FROM media_items
        WHERE status <> 'av1'
        ${toOrderSql("priorities")}
        LIMIT 1
      `);
      const row = statement.get() as MediaRow | undefined;

      return row ? mapRow(row) : null;
    },

    /**
     * Polled by every stale check. The COUNT(*) and MAX(updated_at) only run
     * again after media_items changed (on this connection, or a commit on
     * another one); otherwise the previous result is still exact.
     */
    getRevision(): MediaRepositoryRevision {
      const key = revisionKey();
      if (key !== null && cachedRevision?.key === key) return { ...cachedRevision.revision };
      const row = revisionStatement.get() as MediaRepositoryRevision;
      const revision = { latestUpdatedAt: row.latestUpdatedAt, total: row.total };
      if (key !== null) cachedRevision = { key, revision };
      return { ...revision };
    },
  };
}
