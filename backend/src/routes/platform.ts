import { performance } from "node:perf_hooks";
import { Router, type Response } from "express";
import { z } from "zod";

import { filterItems } from "../domain/filters";
import {
  buildLibraryViews,
  toSeriesSummary,
  type SeriesWorkspaceItem,
  type SeriesWorkspaceSummary,
} from "../domain/libraryViews";
import { createMediaCsv, createMediaCsvFilename } from "../domain/mediaCsv";
import { scoreMediaPriority } from "../domain/priorityScoring";
import type { MediaSource } from "../repositories/mediaRepository";
import type {
  ConversionInsights,
  DashboardItem,
  DashboardOperations,
  DashboardPayload,
  SavedWorkflowView,
  DashboardSummary,
  DashboardSyncState,
} from "./dashboard";

export type DashboardShellPayload = {
  fetchedAt: string | null;
  conversionInsights: ConversionInsights;
  libraryCounts: {
    films: number;
    priorities: number;
    series: number;
  };
  sourceCounts: Record<MediaSource, number>;
  summary: DashboardSummary;
  syncState: DashboardSyncState;
  operations: DashboardOperations;
  /** Bounded, read-only source-import activity for the overview. */
  recentImports?: DashboardItem[];
  savedViews: SavedWorkflowView[];
  warnings: string[];
};

export type PageMeta = {
  hasMore: boolean;
  limit: number;
  offset: number;
  returned: number;
  total: number;
};

export type OverviewPayload = DashboardShellPayload & {
  totalCount: number;
  visibleCount: number;
  priorityPreviewTotalCount: number;
  priorityPreviewVisibleCount: number;
  activeItemId: number | null;
  priorityPreview: DashboardItem[];
  selectedItem: DashboardItem | null;
};

export type SeriesWorkspacePayload = {
  shell: DashboardShellPayload;
  totalCount: number;
  visibleCount: number;
  activeSeriesId: string | null;
  page: PageMeta;
  series: SeriesWorkspaceSummary[];
  selectedSeries: SeriesWorkspaceItem | SeriesWorkspaceSummary | null;
};

export type SeriesDetailPayload = {
  activeSeriesId: string | null;
  selectedSeries: SeriesWorkspaceItem | null;
};

export type MediaWorkspacePayload = {
  shell: DashboardShellPayload;
  totalCount: number;
  visibleCount: number;
  activeItemId: number | null;
  page?: PageMeta;
  items: DashboardItem[];
  selectedItem: DashboardItem | null;
};

export type PlatformRouteDeps = {
  listDashboard: () => Promise<DashboardPayload> | DashboardPayload;
  platformReadModel?: PlatformReadModel;
};

const booleanQuerySchema = z.preprocess((value) => {
  if (value === "false") {
    return false;
  }

  if (value === "true") {
    return true;
  }

  return value;
}, z.boolean());

const libraryFilterShape = {
  resolution: z.enum(["all", "2160p", "1080p", "720p", "sd", "other", "unknown"]).optional(),
  hdr: z.enum(["all", "sdr", "hdr10", "hdr10_plus", "dolby_vision", "hlg", "unknown"]).optional(),
  workflow: z.enum(["all", "assessment-pending", "source-review", "ready-to-encode", "processing", "av1-existing", "qc-pending", "verified", "preserved", "qc-failed", "exception", "unknown"]).optional(),
  imported: z.enum(["all", "known", "unknown"]).optional(),
  importedFrom: z.iso.date().optional(),
  importedTo: z.iso.date().optional(),
  playback: z.enum(["all", "hdr10-base", "dolby-vision-only", "review", "not-assessed", "not-dolby-vision", "unknown"]).optional(),
  sourceDecision: z.enum(["all", "replace-source", "source-upgrade-optional", "ready-for-av1", "processing", "retained", "av1-verified", "verification-pending", "manual-review", "av1-present", "unknown"]).optional(),
};
function validImportRange(query: { importedFrom?: string; importedTo?: string; imported?: string }) {
  return !(query.importedFrom && query.importedTo && query.importedFrom > query.importedTo)
    && !(query.imported === "unknown" && (query.importedFrom || query.importedTo));
}

const seriesQuerySchema = z.object({
  ...libraryFilterShape,
  codec: z.enum(["all", "av1", "h264", "h265", "unknown"]).optional().default("all"),
  includeItems: booleanQuerySchema.optional().default(true),
  limit: z.coerce.number().int().min(1).max(250).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  search: z.string().optional().default(""),
  selectedId: z.string().optional(),
  status: z.enum(["all", "av1", "non-av1", "unknown"]).optional().default("all"),
  sort: z.enum(["default", "title", "size", "updated", "codec", "priority"]).optional(),
  direction: z.enum(["asc", "desc"]).optional(),
}).refine(validImportRange, { message: "Kies een geldige importperiode; onbekende importdatums hebben geen datumbereik." });

const mediaWorkspaceQuerySchema = z.object({
  ...libraryFilterShape,
  codec: z.enum(["all", "av1", "h264", "h265", "unknown"]).optional().default("all"),
  limit: z.coerce.number().int().min(1).max(250).optional(),
  mediaType: z.enum(["all", "episode", "movie"]).optional().default("all"),
  minSizeBytes: z.coerce.number().int().min(1).optional(),
  offset: z.coerce.number().int().min(0).optional().default(0),
  search: z.string().optional().default(""),
  selectedId: z.coerce.number().int().optional(),
  source: z.enum(["all", "radarr", "sonarr"]).optional().default("all"),
  status: z.enum(["all", "av1", "non-av1", "unknown"]).optional().default("all"),
  sort: z.enum(["default", "title", "size", "updated", "codec", "priority"]).optional(),
  direction: z.enum(["asc", "desc"]).optional(),
}).refine(validImportRange, { message: "Kies een geldige importperiode; onbekende importdatums hebben geen datumbereik." });

const overviewQuerySchema = mediaWorkspaceQuerySchema.safeExtend({
  limit: z.coerce.number().int().min(1).max(24).optional().default(8),
  offset: z.coerce.number().int().min(0).optional().default(0),
});

export type MediaWorkspaceQuery = z.infer<typeof mediaWorkspaceQuerySchema>;
export type OverviewQuery = z.infer<typeof overviewQuerySchema>;
export type SeriesQuery = z.infer<typeof seriesQuerySchema>;

export type PlatformReadModel = {
  exportFilmsCsv: (query: MediaWorkspaceQuery) => string;
  exportPrioritiesCsv: (query: MediaWorkspaceQuery) => string;
  getSeriesDetail: (query: SeriesQuery) => SeriesDetailPayload;
  listFilms: (query: MediaWorkspaceQuery) => MediaWorkspacePayload;
  listOverview: (query: OverviewQuery) => OverviewPayload;
  listPriorities: (query: MediaWorkspaceQuery) => MediaWorkspacePayload;
  listSeries: (query: SeriesQuery) => SeriesWorkspacePayload;
  listSettings: () => DashboardShellPayload;
};

function createEmptyConversionInsights(): ConversionInsights {
  return {
    av1SizeBytes: 0,
    h264BacklogSizeBytes: 0,
    h265BacklogSizeBytes: 0,
    nonAv1SizeBytes: 0,
    prioritySizeBytes: 0,
    topCandidate: null,
    totalSizeBytes: 0,
    unknownSizeBytes: 0,
  };
}

function getItemPriorityScore(item: DashboardItem): number {
  return (
    item.priorityScore ??
    scoreMediaPriority({
      codecNormalized: item.codecNormalized,
      mediaType: item.mediaType,
      resolution: item.resolution,
      sizeBytes: item.sizeBytes,
      status: item.status,
    }).priorityScore
  );
}

function createConversionInsightsFromItems(items: DashboardItem[]): ConversionInsights {
  if (items.length === 0) {
    return createEmptyConversionInsights();
  }

  const insightItems = items.reduce<ConversionInsights>((accumulator, item) => {
    const sizeBytes = item.sizeBytes ?? 0;

    accumulator.totalSizeBytes += sizeBytes;

    if (item.status === "av1") {
      accumulator.av1SizeBytes += sizeBytes;
    } else {
      accumulator.prioritySizeBytes += sizeBytes;

      if (item.codecNormalized === "h265") {
        accumulator.h265BacklogSizeBytes += sizeBytes;
      }

      if (item.codecNormalized === "h264") {
        accumulator.h264BacklogSizeBytes += sizeBytes;
      }
    }

    if (item.status === "non-av1") {
      accumulator.nonAv1SizeBytes += sizeBytes;
    }

    if (item.status === "unknown") {
      accumulator.unknownSizeBytes += sizeBytes;
    }

    return accumulator;
  }, createEmptyConversionInsights());
  const topCandidate =
    items
      .filter((item) => item.status !== "av1")
      .sort((left, right) => {
        const scoreDifference = getItemPriorityScore(right) - getItemPriorityScore(left);

        if (scoreDifference !== 0) {
          return scoreDifference;
        }

        return left.title.localeCompare(right.title);
      })[0] ?? null;

  return {
    ...insightItems,
    topCandidate,
  };
}

export function createDashboardShellPayload(payload: DashboardPayload): DashboardShellPayload {
  const views = buildLibraryViews(payload.items);
  const sourceCounts = payload.items.reduce<Record<MediaSource, number>>(
    (counts, item) => {
      counts[item.source] += 1;
      return counts;
    },
    {
      radarr: 0,
      sonarr: 0,
    },
  );

  return {
    fetchedAt: payload.fetchedAt,
    conversionInsights: payload.conversionInsights ?? createConversionInsightsFromItems(payload.items),
    libraryCounts: {
      films: views.overview.filmCount,
      priorities: views.overview.priorityCount,
      series: views.overview.seriesCount,
    },
    sourceCounts,
    summary: payload.summary,
    syncState: payload.syncState,
    operations: payload.operations,
    recentImports: payload.recentImports,
    savedViews: payload.savedViews ?? [],
    warnings: payload.warnings,
  };
}

function toSelectedItem(items: DashboardItem[], selectedId?: number): DashboardItem | null {
  return items.find((item) => item.id === selectedId) ?? items[0] ?? null;
}

function createPageMeta(total: number, limit: number, offset: number, returned: number): PageMeta {
  return {
    hasMore: offset + returned < total,
    limit,
    offset,
    returned,
    total,
  };
}

function paginateItems(items: DashboardItem[], limit: number, offset: number): { items: DashboardItem[]; page: PageMeta } {
  const pageItems = items.slice(offset, offset + limit);

  return {
    items: pageItems,
    page: createPageMeta(items.length, limit, offset, pageItems.length),
  };
}

export function createOverviewPayload(
  payload: DashboardPayload,
  query: z.infer<typeof overviewQuerySchema>,
): OverviewPayload {
  const shell = createDashboardShellPayload(payload);
  const filteredItems = filterItems(payload.items, {
    ...query,
    codec: query.codec,
    mediaType: query.mediaType,
    minSizeBytes: query.minSizeBytes,
    search: query.search,
    source: query.source,
    status: query.status,
  });
  const allViews = buildLibraryViews(payload.items);
  const filteredViews = buildLibraryViews(filteredItems);
  const priorityPreview = filteredViews.priorities.slice(query.offset, query.offset + query.limit);
  const selectedItem = toSelectedItem(priorityPreview, query.selectedId);

  return {
    ...shell,
    totalCount: payload.items.length,
    visibleCount: filteredItems.length,
    priorityPreviewTotalCount: allViews.overview.priorityCount,
    priorityPreviewVisibleCount: filteredViews.overview.priorityCount,
    activeItemId: selectedItem?.id ?? null,
    priorityPreview,
    selectedItem,
  };
}

export function createSeriesWorkspacePayload(
  payload: DashboardPayload,
  query: z.infer<typeof seriesQuerySchema>,
): SeriesWorkspacePayload {
  const shell = createDashboardShellPayload(payload);
  const allViews = buildLibraryViews(payload.items);
  const filteredItems = filterItems(payload.items, {
    ...query,
    codec: query.codec,
    mediaType: "episode",
    search: query.search,
    source: "sonarr",
    status: query.status,
  });
  const filteredViews = buildLibraryViews(filteredItems);
  const limit = query.limit ?? 100;
  const offset = query.offset ?? 0;
  const pageSeries = filteredViews.series.slice(offset, offset + limit);
  const selectedSeries = filteredViews.series.find((item) => item.id === query.selectedId) ?? pageSeries[0] ?? null;

  return {
    shell,
    totalCount: allViews.overview.seriesCount,
    visibleCount: filteredViews.overview.seriesCount,
    activeSeriesId: selectedSeries?.id ?? null,
    page: createPageMeta(filteredViews.series.length, limit, offset, pageSeries.length),
    series: pageSeries.map(toSeriesSummary),
    selectedSeries: query.includeItems ? selectedSeries : selectedSeries ? toSeriesSummary(selectedSeries) : null,
  };
}

export function createSeriesDetailPayload(
  payload: DashboardPayload,
  query: z.infer<typeof seriesQuerySchema>,
): SeriesDetailPayload {
  const filteredItems = filterItems(payload.items, {
    ...query,
    codec: query.codec,
    mediaType: "episode",
    search: query.search,
    source: "sonarr",
    status: query.status,
  });
  const filteredViews = buildLibraryViews(filteredItems);
  const selectedSeries =
    filteredViews.series.find((item) => item.id === query.selectedId) ?? filteredViews.series[0] ?? null;

  return {
    activeSeriesId: selectedSeries?.id ?? null,
    selectedSeries,
  };
}

export function createFilmsWorkspacePayload(
  payload: DashboardPayload,
  query: z.infer<typeof mediaWorkspaceQuerySchema>,
): MediaWorkspacePayload {
  const shell = createDashboardShellPayload(payload);
  const allViews = buildLibraryViews(payload.items);
  const filteredItems = filterItems(payload.items, {
    ...query,
    codec: query.codec,
    mediaType: "movie",
    minSizeBytes: query.minSizeBytes,
    search: query.search,
    source: "radarr",
    status: query.status,
  });
  const filteredViews = buildLibraryViews(filteredItems);
  const limit = query.limit ?? 100;
  const { items, page } = paginateItems(filteredViews.films, limit, query.offset);
  const selectedItem = toSelectedItem(items, query.selectedId);

  return {
    shell,
    totalCount: allViews.overview.filmCount,
    visibleCount: filteredViews.overview.filmCount,
    activeItemId: selectedItem?.id ?? null,
    page,
    items,
    selectedItem,
  };
}

export function createPrioritiesWorkspacePayload(
  payload: DashboardPayload,
  query: z.infer<typeof mediaWorkspaceQuerySchema>,
): MediaWorkspacePayload {
  const shell = createDashboardShellPayload(payload);
  const allViews = buildLibraryViews(payload.items);
  const filteredItems = filterItems(payload.items, {
    ...query,
    codec: query.codec,
    mediaType: query.mediaType,
    minSizeBytes: query.minSizeBytes,
    search: query.search,
    source: query.source,
    status: query.status,
  });
  const filteredViews = buildLibraryViews(filteredItems);
  const limit = query.limit ?? 100;
  const { items, page } = paginateItems(filteredViews.priorities, limit, query.offset);
  const selectedItem = toSelectedItem(items, query.selectedId);

  return {
    shell,
    totalCount: allViews.overview.priorityCount,
    visibleCount: filteredViews.overview.priorityCount,
    activeItemId: selectedItem?.id ?? null,
    page,
    items,
    selectedItem,
  };
}

function createFilmsWorkspaceCsv(payload: DashboardPayload, query: z.infer<typeof mediaWorkspaceQuerySchema>): string {
  const filteredItems = filterItems(payload.items, {
    ...query,
    codec: query.codec,
    mediaType: "movie",
    minSizeBytes: query.minSizeBytes,
    search: query.search,
    source: "radarr",
    status: query.status,
  });
  const views = buildLibraryViews(filteredItems);

  return createMediaCsv(views.films);
}

function createPrioritiesWorkspaceCsv(payload: DashboardPayload, query: z.infer<typeof mediaWorkspaceQuerySchema>): string {
  const filteredItems = filterItems(payload.items, {
    ...query,
    codec: query.codec,
    mediaType: query.mediaType,
    minSizeBytes: query.minSizeBytes,
    search: query.search,
    source: query.source,
    status: query.status,
  });
  const views = buildLibraryViews(filteredItems);

  return createMediaCsv(views.priorities);
}

function sendCsvResponse(res: Response, workspace: "films" | "priorities", csv: string): void {
  res
    .status(200)
    .setHeader("Content-Type", "text/csv; charset=utf-8")
    .setHeader("Content-Disposition", `attachment; filename="${createMediaCsvFilename(workspace)}"`)
    .send(csv);
}

export function createPlatformRouter(deps: PlatformRouteDeps): Router {
  const router = Router();

  router.get("/settings", async (_req, res) => {
    if (deps.platformReadModel) {
      res.status(200).json(deps.platformReadModel.listSettings());
      return;
    }

    const payload = await deps.listDashboard();
    res.status(200).json(createDashboardShellPayload(payload));
  });

  router.get("/overview", async (req, res) => {
    const query = overviewQuerySchema.parse(req.query);

    if (deps.platformReadModel) {
      const startedAt = performance.now();
      const payload = deps.platformReadModel.listOverview(query);
      res.setHeader("Server-Timing", `overview;dur=${(performance.now() - startedAt).toFixed(1)}`);
      res.status(200).json(payload);
      return;
    }

    const payload = await deps.listDashboard();

    res.status(200).json(createOverviewPayload(payload, query));
  });

  router.get("/series", async (req, res) => {
    const query = seriesQuerySchema.parse(req.query);

    if (deps.platformReadModel) {
      res.status(200).json(deps.platformReadModel.listSeries(query));
      return;
    }

    const payload = await deps.listDashboard();

    res.status(200).json(createSeriesWorkspacePayload(payload, query));
  });

  router.get("/series/detail", async (req, res) => {
    const query = seriesQuerySchema.parse(req.query);

    if (deps.platformReadModel) {
      res.status(200).json(deps.platformReadModel.getSeriesDetail(query));
      return;
    }

    const payload = await deps.listDashboard();

    res.status(200).json(createSeriesDetailPayload(payload, query));
  });

  router.get("/films/export.csv", async (req, res) => {
    const query = mediaWorkspaceQuerySchema.parse(req.query);

    if (deps.platformReadModel) {
      sendCsvResponse(res, "films", deps.platformReadModel.exportFilmsCsv(query));
      return;
    }

    const payload = await deps.listDashboard();

    sendCsvResponse(res, "films", createFilmsWorkspaceCsv(payload, query));
  });

  router.get("/priorities/export.csv", async (req, res) => {
    const query = mediaWorkspaceQuerySchema.parse(req.query);

    if (deps.platformReadModel) {
      sendCsvResponse(res, "priorities", deps.platformReadModel.exportPrioritiesCsv(query));
      return;
    }

    const payload = await deps.listDashboard();

    sendCsvResponse(res, "priorities", createPrioritiesWorkspaceCsv(payload, query));
  });

  router.get("/films", async (req, res) => {
    const query = mediaWorkspaceQuerySchema.parse(req.query);

    if (deps.platformReadModel) {
      res.status(200).json(deps.platformReadModel.listFilms(query));
      return;
    }

    const payload = await deps.listDashboard();

    res.status(200).json(createFilmsWorkspacePayload(payload, query));
  });

  router.get("/priorities", async (req, res) => {
    const query = mediaWorkspaceQuerySchema.parse(req.query);

    if (deps.platformReadModel) {
      res.status(200).json(deps.platformReadModel.listPriorities(query));
      return;
    }

    const payload = await deps.listDashboard();

    res.status(200).json(createPrioritiesWorkspacePayload(payload, query));
  });

  return router;
}
