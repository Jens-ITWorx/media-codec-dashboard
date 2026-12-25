import type { SeriesWorkspaceItem, SeriesWorkspaceSummary } from "../domain/libraryViews";
import { createMediaCsv } from "../domain/mediaCsv";
import { scoreMediaPriority } from "../domain/priorityScoring";
import { getSeriesGroupKeyFromId } from "../domain/seriesGrouping";
import { matchesQualityFilters, type LibraryFilters } from "../domain/filters";
import { projectImportPipeline } from "../domain/importPipeline";
import type {
  MediaRepositoryRevision,
  MediaSource,
  MediaRecord,
  MediaType,
} from "../repositories/mediaRepository";
import type { createMediaRepository } from "../repositories/mediaRepository";
import type { createQualityControlRepository, QualityControlItem } from "../repositories/qualityControlRepository";
import type { createSyncStateRepository, SyncStateRecord } from "../repositories/syncStateRepository";
import type { createWebhookEventRepository, WebhookEventRecord } from "../repositories/webhookEventRepository";
import type {
  DashboardItem,
  DashboardImportLifecycle,
  ConversionInsights,
  DashboardOperations,
  DashboardSourceOperations,
  DashboardSyncStatus,
  DashboardWebhookEvent,
  DashboardWebhookStatus,
  SavedWorkflowView,
} from "../routes/dashboard";
import type {
  DashboardShellPayload,
  MediaWorkspacePayload,
  MediaWorkspaceQuery,
  OverviewPayload,
  OverviewQuery,
  PageMeta,
  PlatformReadModel,
  SeriesDetailPayload,
  SeriesQuery,
  SeriesWorkspacePayload,
} from "../routes/platform";

type PlatformReadModelDeps = {
  frontendPollMs: number;
  fullResyncIntervalMs: number;
  mediaRepository: ReturnType<typeof createMediaRepository>;
  qualityControlRepository?: ReturnType<typeof createQualityControlRepository>;
  syncStateRepository: ReturnType<typeof createSyncStateRepository>;
  webhookEventRepository: ReturnType<typeof createWebhookEventRepository>;
};

type LibraryProjection = {
  conversionInsights: ConversionInsights;
  key: string;
  libraryCounts: DashboardShellPayload["libraryCounts"];
  revision: MediaRepositoryRevision;
};

type SeriesProjection = {
  key: string;
  summaries: SeriesWorkspaceSummary[];
  visibleCount: number;
};

function toImportLifecycle(item: QualityControlItem | undefined): DashboardImportLifecycle {
  if (!item) {
    return {
      detail: "De import is gedetecteerd; er is nog geen kwaliteitsbewijs aan gekoppeld.",
      label: "Nieuw",
      reportItemId: null,
      stage: "audit-pending",
    };
  }

  switch (item.workflowState) {
    case "assessment-pending":
      return {
        detail: "De import is bekend, maar de kwaliteitsaudit heeft nog geen beoordeling opgeleverd.",
        label: "Nieuw",
        reportItemId: item.reportItemId,
        stage: "audit-pending",
      };
    case "source-review":
    case "exception":
      return {
        detail: item.recommendation ?? item.reasons ?? "Een bronbeslissing is nodig voordat verwerking veilig kan starten.",
        label: "Actie nodig",
        reportItemId: item.reportItemId,
        stage: "action-needed",
      };
    case "qc-failed":
      return {
        detail: item.latestRun?.error ?? "De laatste kwaliteitscontrole is niet geslaagd; controleer de output.",
        label: "Actie nodig",
        reportItemId: item.reportItemId,
        stage: "action-needed",
      };
    case "ready-to-encode":
      return {
        detail: "De bron is goedgekeurd; Tdarr wacht op gecontroleerde toelating.",
        label: "Klaar",
        reportItemId: item.reportItemId,
        stage: "ready",
      };
    case "processing":
      return {
        detail: item.latestRun?.state === "queued" ? "De taak is aan Tdarr aangeboden en wacht op een worker." : "Tdarr verwerkt deze import; verificatie volgt na afronding.",
        label: item.latestRun?.state === "queued" ? "In wachtrij" : "Bezig",
        reportItemId: item.reportItemId,
        stage: item.latestRun?.state === "queued" ? "queued" : "processing",
      };
    case "qc-pending":
      return {
        detail: "De output is ontvangen; objectieve vergelijking en streamcontrole zijn nog niet compleet.",
        label: "Verifiëren",
        reportItemId: item.reportItemId,
        stage: "verification-pending",
      };
    case "verified":
      return {
        detail: "Bron, output en streams zijn objectief gecontroleerd.",
        label: "Geverifieerd",
        reportItemId: item.reportItemId,
        stage: "verified",
      };
    case "preserved":
      return {
        detail: item.preservationDisposition?.summary ?? "Het origineel is bewust behouden als veiligste uitkomst.",
        label: "Behouden",
        reportItemId: item.reportItemId,
        stage: "preserved",
      };
    case "av1-existing":
      return {
        detail: "AV1 is al aanwezig; nieuwe verwerking is niet nodig.",
        label: "AV1 aanwezig",
        reportItemId: item.reportItemId,
        stage: "native-av1",
      };
  }
}

function toDashboardItem(record: MediaRecord, lifecycle?: DashboardImportLifecycle): DashboardItem {
  const priority = scoreMediaPriority({
    codecNormalized: record.codecNormalized,
    mediaType: record.mediaType,
    resolution: record.resolution,
    sizeBytes: record.sizeBytes,
    status: record.status,
  });

  return {
    backdropUrl: record.backdropUrl ?? null,
    codecNormalized: record.codecNormalized,
    codecRaw: record.codecRaw,
    externalMediaId: record.externalMediaId,
    id: record.id,
    instanceId: record.instanceId,
    lastImportedAt: record.lastImportedAt,
    mediaType: record.mediaType,
    path: record.path,
    priorityBand: priority.priorityBand,
    priorityReasons: priority.priorityReasons,
    priorityScore: priority.priorityScore,
    posterUrl: record.posterUrl ?? null,
    qualityProfile: record.qualityProfile,
    resolution: record.resolution,
    secondaryTitle: record.secondaryTitle,
    seriesExternalId: record.seriesExternalId,
    sizeBytes: record.sizeBytes,
    source: record.source,
    status: record.status,
    title: record.title,
    updatedAt: record.updatedAt,
    ...(lifecycle ? { lifecycle } : {}),
  };
}

function mapDashboardSyncStatus(input: SyncStateRecord): DashboardSyncStatus {
  if (
    input.status === "error" &&
    input.lastFullSyncAt !== null &&
    input.lastSuccessfulUpdateAt === input.lastFullSyncAt
  ) {
    return "degraded";
  }

  return input.status;
}

function createEmptySyncState(): SyncStateRecord {
  return {
    id: 1,
    lastError: null,
    lastEventAt: null,
    lastFullSyncAt: null,
    lastSuccessfulUpdateAt: null,
    status: "idle",
  };
}

function toProcessingDurationMs(receivedAt: string, processedAt: string | null): number | null {
  if (!processedAt) {
    return null;
  }

  const received = Date.parse(receivedAt);
  const processed = Date.parse(processedAt);

  if (Number.isNaN(received) || Number.isNaN(processed) || processed < received) {
    return null;
  }

  return processed - received;
}

function toWebhookEventKind(eventType: string): "natural" | "test" {
  return eventType.toLowerCase() === "test" ? "test" : "natural";
}

function createEmptySourceOperations(): DashboardSourceOperations {
  return {
    latestWebhookAt: null,
    latestWebhookEventType: null,
    latestWebhookStatus: null,
    latestNaturalWebhookAt: null,
    latestNaturalWebhookEventType: null,
    latestNaturalWebhookStatus: null,
    naturalWebhookProcessed: 0,
    testWebhookProcessed: 0,
    trackedFiles: 0,
    webhookFailed: 0,
    webhookPending: 0,
    webhookProcessed: 0,
    webhookTotal: 0,
  };
}

function createOperations(input: {
  frontendPollMs: number;
  fullResyncIntervalMs: number;
  sourceCounts: Record<MediaSource, number>;
  webhookEvents: WebhookEventRecord[];
}): DashboardOperations {
  const sortedWebhookEvents = [...input.webhookEvents].sort((left, right) => {
    const receivedComparison = right.receivedAt.localeCompare(left.receivedAt);
    return receivedComparison !== 0 ? receivedComparison : right.id - left.id;
  });
  const mapWebhookStatusCount = (status: DashboardWebhookStatus) =>
    input.webhookEvents.filter((event) => event.status === status).length;
  const sourceOperations = (["radarr", "sonarr"] as MediaSource[]).reduce<
    Record<MediaSource, DashboardSourceOperations>
  >(
    (accumulator, source) => {
      const sourceEvents = sortedWebhookEvents.filter((event) => event.source === source);
      const latestEvent = sourceEvents[0] ?? null;
      const naturalEvents = sourceEvents.filter((event) => toWebhookEventKind(event.eventType) === "natural");
      const testEvents = sourceEvents.filter((event) => toWebhookEventKind(event.eventType) === "test");
      const latestNaturalEvent = naturalEvents[0] ?? null;

      accumulator[source] = {
        trackedFiles: input.sourceCounts[source],
        webhookTotal: input.webhookEvents.filter((event) => event.source === source).length,
        webhookPending: input.webhookEvents.filter((event) => event.source === source && event.status === "pending").length,
        webhookProcessed: input.webhookEvents.filter((event) => event.source === source && event.status === "processed").length,
        webhookFailed: input.webhookEvents.filter((event) => event.source === source && event.status === "failed").length,
        latestWebhookAt: latestEvent?.receivedAt ?? null,
        latestWebhookEventType: latestEvent?.eventType ?? null,
        latestWebhookStatus: latestEvent?.status ?? null,
        latestNaturalWebhookAt: latestNaturalEvent?.receivedAt ?? null,
        latestNaturalWebhookEventType: latestNaturalEvent?.eventType ?? null,
        latestNaturalWebhookStatus: latestNaturalEvent?.status ?? null,
        naturalWebhookProcessed: naturalEvents.filter((event) => event.status === "processed").length,
        testWebhookProcessed: testEvents.filter((event) => event.status === "processed").length,
      };

      return accumulator;
    },
    {
      radarr: createEmptySourceOperations(),
      sonarr: createEmptySourceOperations(),
    },
  );
  const recent: DashboardWebhookEvent[] = sortedWebhookEvents.slice(0, 8).map((event) => ({
    eventKind: toWebhookEventKind(event.eventType),
    eventType: event.eventType,
    externalId: event.externalId,
    id: event.id,
    processedAt: event.processedAt,
    processingDurationMs: toProcessingDurationMs(event.receivedAt, event.processedAt),
    receivedAt: event.receivedAt,
    source: event.source,
    status: event.status,
  }));

  return {
    runtime: {
      frontendPollMs: input.frontendPollMs,
      fullResyncIntervalMs: input.fullResyncIntervalMs,
      webhookPaths: {
        radarr: "/api/webhooks/radarr",
        sonarr: "/api/webhooks/sonarr",
      },
    },
    sources: sourceOperations,
    webhooks: {
      failed: mapWebhookStatusCount("failed"),
      natural: input.webhookEvents.filter((event) => toWebhookEventKind(event.eventType) === "natural").length,
      pending: mapWebhookStatusCount("pending"),
      processed: mapWebhookStatusCount("processed"),
      recent,
      test: input.webhookEvents.filter((event) => toWebhookEventKind(event.eventType) === "test").length,
      total: input.webhookEvents.length,
    },
  };
}

function createSavedWorkflowViews(mediaRepository: ReturnType<typeof createMediaRepository>): SavedWorkflowView[] {
  return [
    {
      count: mediaRepository.countItems({
        mediaType: "movie",
        source: "radarr",
        status: "non-av1",
      }),
      description: "Films that are known conversion candidates.",
      filters: {
        mediaType: "movie",
        source: "radarr",
        status: "non-av1",
      },
      id: "movies-to-convert",
      label: "Non-AV1 movies",
      route: "films",
      tone: "non-av1",
    },
    {
      count: mediaRepository.countItems({
        status: "unknown",
      }),
      description: "Files where codec detection still needs a manual look.",
      filters: {
        status: "unknown",
      },
      id: "unknown-codecs",
      label: "Unknown codecs",
      route: "priorities",
      tone: "unknown",
    },
    {
      count: mediaRepository.countItems({
        codec: "h265",
        priorityOnly: true,
      }),
      description: "HEVC/H265 files that are not AV1 yet.",
      filters: {
        codec: "h265",
      },
      id: "h265-backlog",
      label: "H265 inventory",
      route: "priorities",
      tone: "non-av1",
    },
    {
      count: mediaRepository.countItems({
        codec: "h265",
        minSizeBytes: 8_000_000_000,
        priorityOnly: true,
      }),
      description: "Large H265 files above 8 GB, ranked as technical storage opportunities.",
      filters: {
        codec: "h265",
        minSizeBytes: 8_000_000_000,
      },
      id: "large-h265",
      label: "Large H265 inventory",
      route: "priorities",
      tone: "non-av1",
    },
  ];
}

function createConversionInsights(mediaRepository: ReturnType<typeof createMediaRepository>): ConversionInsights {
  const stats = mediaRepository.getConversionInsightStats();
  const topCandidate = mediaRepository.getTopConversionCandidate();

  return {
    ...stats,
    topCandidate: topCandidate ? toDashboardItem(topCandidate) : null,
  };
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

function toSelectedItem(items: DashboardItem[], selectedId?: number): DashboardItem | null {
  return items.find((item) => item.id === selectedId) ?? items[0] ?? null;
}

function createSeriesItem(summary: SeriesWorkspaceSummary, items: DashboardItem[]): SeriesWorkspaceItem {
  return {
    ...summary,
    items,
  };
}

function optionalAll<T extends string>(value: T | "all"): T | undefined {
  return value === "all" ? undefined : value;
}

function toMediaFilters(query: MediaWorkspaceQuery | OverviewQuery, overrides: {
  mediaType?: MediaType;
  priorityOnly?: boolean;
  source?: MediaSource;
} = {}) {
  return {
    codec: optionalAll(query.codec),
    mediaType: overrides.mediaType ?? optionalAll(query.mediaType),
    minSizeBytes: "minSizeBytes" in query ? query.minSizeBytes : undefined,
    priorityOnly: overrides.priorityOnly,
    search: query.search,
    source: overrides.source ?? optionalAll(query.source),
    status: optionalAll(query.status),
    resolution: query.resolution,
    imported: query.imported,
    importedFrom: query.importedFrom,
    importedTo: query.importedTo,
  };
}

export function createPlatformReadModel(deps: PlatformReadModelDeps): PlatformReadModel {
  let cachedProjection: LibraryProjection | null = null;
  let cachedSeriesProjection: SeriesProjection | null = null;
  let libraryFilterEvidence: { key: string; rows: Array<{
    path: string;
    hdrType: string;
    workflowState: string;
    playbackStatus: string;
    sourceDecision: string;
    playbackMediaId: number | null;
    sourceDecisionMediaId: number | null;
  }> } | null = null;

  function qualityPathFilters(query: LibraryFilters) {
    const hasPathFacet = (query.hdr != null && query.hdr !== "all") || (query.workflow != null && query.workflow !== "all");
    const hasPlaybackFacet = query.playback != null && query.playback !== "all";
    const hasDecisionFacet = query.sourceDecision != null && query.sourceDecision !== "all";
    if (!hasPathFacet && !hasPlaybackFacet && !hasDecisionFacet) return {};
    const revision = deps.mediaRepository.getRevision();
    const key = `${revision.total}:${revision.latestUpdatedAt ?? ""}:${deps.qualityControlRepository?.getWorkflowRevision() ?? "unavailable"}`;
    if (libraryFilterEvidence?.key !== key) libraryFilterEvidence = {
      key, rows: deps.qualityControlRepository?.getLibraryFilterEvidence() ?? [],
    };
    const rows = libraryFilterEvidence.rows;
    const filters: {
      qualityPaths?: string[];
      qualityExcludePaths?: string[];
      qualityMediaIds?: number[];
      qualityExcludeMediaIds?: number[];
    } = {};

    if (hasPathFacet) {
      // Preserve the established path-wide HDR/workflow behavior.
      const pathQuery = { hdr: query.hdr, workflow: query.workflow };
      const missingMatches = matchesQualityFilters({}, pathQuery);
      const paths = rows.filter(row => matchesQualityFilters(row, pathQuery) !== missingMatches).map(row => row.path);
      if (missingMatches) filters.qualityExcludePaths = paths;
      else filters.qualityPaths = paths;
    }

    if (hasPlaybackFacet) {
      const playbackQuery = { playback: query.playback };
      const missingMatches = matchesQualityFilters({}, playbackQuery);
      const mediaIds = [...new Set(rows
        .filter(row => matchesQualityFilters(row, playbackQuery) !== missingMatches)
        .map(row => row.playbackMediaId)
        .filter((mediaId): mediaId is number => mediaId !== null))];
      if (missingMatches) filters.qualityExcludeMediaIds = mediaIds;
      else filters.qualityMediaIds = mediaIds;
    }

    if (hasDecisionFacet) {
      const decisionQuery = { sourceDecision: query.sourceDecision };
      const missingMatches = matchesQualityFilters({}, decisionQuery);
      const mediaIds = [...new Set(rows
        .filter(row => matchesQualityFilters(row, decisionQuery) !== missingMatches)
        .map(row => row.sourceDecisionMediaId)
        .filter((mediaId): mediaId is number => mediaId !== null))];
      if (missingMatches) filters.qualityExcludeMediaIds = [...new Set([...(filters.qualityExcludeMediaIds ?? []), ...mediaIds])];
      else filters.qualityMediaIds = filters.qualityMediaIds
        ? filters.qualityMediaIds.filter(mediaId => mediaIds.includes(mediaId))
        : mediaIds;
    }

    // Unknown facets exclude only IDs with known current evidence. Missing or
    // stale aliases stay unknown even when another ID shares their path.
    return filters;
  }

  function libraryFilters(query: MediaWorkspaceQuery | OverviewQuery, overrides: Parameters<typeof toMediaFilters>[1] = {}) {
    return { ...toMediaFilters(query, overrides), ...qualityPathFilters(query) };
  }

  function seriesFilters(query: SeriesQuery) {
    return { codec: optionalAll(query.codec), search: query.search, status: optionalAll(query.status), resolution: query.resolution,
      imported: query.imported, importedFrom: query.importedFrom, importedTo: query.importedTo, ...qualityPathFilters(query) };
  }

  const unknownQualityEvidence = () => ({
    reportItemId: null,
    source: { codec: null, hdr: null, resolution: null, tier: null, confidence: null, sizeBytes: null, importedAt: null },
    decision: { label: null, reason: null, evidenceLevel: "onbekend" },
    playbackStatus: null,
    attempt: null,
  } as const);

  function withQualityEvidence(items: DashboardItem[]): DashboardItem[] {
    if (items.length === 0) return items;
    const evidenceByMediaId = new Map<number, NonNullable<DashboardItem["qualityEvidence"]>>();
    if (deps.qualityControlRepository) {
      for (let offset = 0; offset < items.length; offset += 250) {
        for (const row of deps.qualityControlRepository.getLibraryQualityEvidence(items.slice(offset, offset + 250).map((item) => item.id))) {
          evidenceByMediaId.set(row.mediaId, row.qualityEvidence);
        }
      }
    }
    return items.map((item) => ({
      ...item,
      qualityEvidence: evidenceByMediaId.get(item.id) ?? unknownQualityEvidence(),
    }));
  }

  function getLibraryProjection(): LibraryProjection {
    const revision = deps.mediaRepository.getRevision();
    const key = `${revision.total}:${revision.latestUpdatedAt ?? ""}`;

    if (cachedProjection?.key === key) {
      return cachedProjection;
    }

    cachedProjection = {
      conversionInsights: createConversionInsights(deps.mediaRepository),
      key,
      libraryCounts: {
        films: deps.mediaRepository.countItems({
          mediaType: "movie",
          source: "radarr",
        }),
        priorities: deps.mediaRepository.countItems({
          priorityOnly: true,
        }),
        series: deps.mediaRepository.countSeriesSummaries(),
      },
      revision,
    };

    return cachedProjection;
  }

  function createShell(includeRecentImports: boolean, attachRecentImportEvidence = true): DashboardShellPayload {
    const projection = getLibraryProjection();
    const syncState = deps.syncStateRepository.get() ?? createEmptySyncState();
    const sourceCounts = deps.mediaRepository.getSourceCounts();
    const summary = deps.mediaRepository.getSummary();
    const webhookEvents = deps.webhookEventRepository.listAll();
    const recentImportRecords = includeRecentImports
      ? deps.mediaRepository
        .queryItems({ imported: "known", sort: "updated", direction: "desc", limit: 8 })
      : [];
    const qualityByMediaId = new Map(
      (deps.qualityControlRepository?.getItemsByMediaIds(recentImportRecords.map((record) => record.id)) ?? [])
        .filter((item) => item.mediaId !== null)
        .map((item) => [item.mediaId!, item]),
    );
    const recentImports = includeRecentImports
      ? (attachRecentImportEvidence ? withQualityEvidence : (items: DashboardItem[]) => items)(recentImportRecords.map((record) => ({
        ...toDashboardItem(record, toImportLifecycle(qualityByMediaId.get(record.id))),
        importPipeline: projectImportPipeline(record, qualityByMediaId.get(record.id)),
      })))
      : undefined;

    return {
      fetchedAt: syncState.lastSuccessfulUpdateAt,
      conversionInsights: projection.conversionInsights,
      libraryCounts: projection.libraryCounts,
      operations: createOperations({
        frontendPollMs: deps.frontendPollMs,
        fullResyncIntervalMs: deps.fullResyncIntervalMs,
        sourceCounts,
        webhookEvents,
      }),
      recentImports,
      savedViews: createSavedWorkflowViews(deps.mediaRepository),
      sourceCounts,
      summary,
      syncState: {
        lastError: syncState.lastError,
        lastFullSyncAt: syncState.lastFullSyncAt,
        lastSuccessfulUpdateAt: syncState.lastSuccessfulUpdateAt,
        status: mapDashboardSyncStatus(syncState),
      },
      warnings: syncState.lastError ? [syncState.lastError] : [],
    };
  }

  function listSettings(): DashboardShellPayload {
    return createShell(true);
  }

  function getSeriesProjection(query: SeriesQuery): SeriesProjection {
    const revision = deps.mediaRepository.getRevision();
    const selectedSourceKey = JSON.stringify({
      codec: query.codec,
      search: query.search.trim(),
      status: query.status,
      resolution: query.resolution, hdr: query.hdr, workflow: query.workflow, imported: query.imported,
      importedFrom: query.importedFrom, importedTo: query.importedTo,
      playback: query.playback, sourceDecision: query.sourceDecision,
      qualityRevision: [query.hdr, query.workflow, query.playback, query.sourceDecision].some(value => value != null && value !== "all")
        ? deps.qualityControlRepository?.getWorkflowRevision() : undefined,
    });
    const key = `${revision.total}:${revision.latestUpdatedAt ?? ""}:${selectedSourceKey}`;

    if (cachedSeriesProjection?.key === key) {
      return cachedSeriesProjection;
    }

    const summaries = deps.mediaRepository.querySeriesSummaries(seriesFilters(query));

    cachedSeriesProjection = {
      key,
      summaries,
      visibleCount: summaries.length,
    };

    return cachedSeriesProjection;
  }

  function getSeriesItems(summary: SeriesWorkspaceSummary, query: SeriesQuery): DashboardItem[] {
    return withQualityEvidence(deps.mediaRepository
      .querySeriesItems(getSeriesGroupKeyFromId(summary.id), seriesFilters(query))
      .map((record) => toDashboardItem(record)));
  }

  function listOverview(query: OverviewQuery): OverviewPayload {
    const filters = libraryFilters(query);
    const priorityFilters = libraryFilters(query, { priorityOnly: true });
    const priorityPreviewItems = deps.mediaRepository
      .queryItems({
        ...priorityFilters,
        limit: query.limit,
        offset: query.offset,
        order: "priorities",
      })
      .map((record) => toDashboardItem(record));
    const shell = createShell(true, false);
    const evidenceItems = withQualityEvidence([...priorityPreviewItems, ...(shell.recentImports ?? [])]);
    const priorityPreview = evidenceItems.slice(0, priorityPreviewItems.length);
    const recentImports = evidenceItems.slice(priorityPreviewItems.length);
    const selectedItem = toSelectedItem(priorityPreview, query.selectedId);

    return {
      ...shell,
      activeItemId: selectedItem?.id ?? null,
      priorityPreview,
      priorityPreviewTotalCount: deps.mediaRepository.countItems({ priorityOnly: true }),
      priorityPreviewVisibleCount: deps.mediaRepository.countItems(priorityFilters),
      recentImports,
      selectedItem,
      totalCount: deps.mediaRepository.getRevision().total,
      visibleCount: deps.mediaRepository.countItems(filters),
    };
  }

  function listSeries(query: SeriesQuery): SeriesWorkspacePayload {
    const projection = getSeriesProjection(query);
    const limit = query.limit ?? 100;
    const offset = query.offset ?? 0;
    const direction = query.direction === "desc" ? -1 : 1;
    // A search finds a series by its own name before it finds one by an episode or a path that mentions the words.
    const needle = query.search?.trim().toLowerCase() ?? "";
    const titleRank = (title: string) => !needle ? 0 : title.toLowerCase().startsWith(needle) ? 0 : title.toLowerCase().includes(needle) ? 1 : 2;
    const orderedSummaries = [...projection.summaries].sort((left, right) => {
      const byTitleMatch = titleRank(left.title) - titleRank(right.title);
      if (byTitleMatch !== 0) return byTitleMatch;
      if (query.sort === "size" || query.sort === "priority") {
        return (left.backlogCount - right.backlogCount) * direction || left.title.localeCompare(right.title);
      }
      if (query.sort === "updated") {
        return ((left.latestImportedAt ?? "").localeCompare(right.latestImportedAt ?? "")) * direction || left.title.localeCompare(right.title);
      }
      if (query.sort === "codec") {
        return left.status.localeCompare(right.status) * direction || left.title.localeCompare(right.title);
      }
      return left.title.localeCompare(right.title) * direction;
    });
    const summaries = orderedSummaries.slice(offset, offset + limit);
    const selectedSummary = orderedSummaries.find((item) => item.id === query.selectedId) ?? summaries[0] ?? null;
    const shell = createShell(false);

    return {
      activeSeriesId: selectedSummary?.id ?? null,
      page: createPageMeta(projection.visibleCount, limit, offset, summaries.length),
      selectedSeries:
        query.includeItems && selectedSummary
          ? createSeriesItem(selectedSummary, getSeriesItems(selectedSummary, query))
          : selectedSummary,
      series: summaries,
      shell,
      totalCount: shell.libraryCounts.series,
      visibleCount: projection.visibleCount,
    };
  }

  function getSeriesDetail(query: SeriesQuery): SeriesDetailPayload {
    const projection = getSeriesProjection(query);
    const selectedSummary = projection.summaries.find((item) => item.id === query.selectedId) ?? projection.summaries[0] ?? null;
    const selectedSeries = selectedSummary ? createSeriesItem(selectedSummary, getSeriesItems(selectedSummary, query)) : null;

    return {
      activeSeriesId: selectedSeries?.id ?? null,
      selectedSeries,
    };
  }

  function listFilms(query: MediaWorkspaceQuery): MediaWorkspacePayload {
    const limit = query.limit ?? 100;
    const filters = libraryFilters(query, {
      mediaType: "movie",
      source: "radarr",
    });
    const records = deps.mediaRepository.queryItems({
      ...filters,
      limit,
      offset: query.offset,
      order: "films",
      sort: query.sort,
      direction: query.direction,
    });
    const items = withQualityEvidence(records.map((record) => toDashboardItem(record)));
    const selectedItem = toSelectedItem(items, query.selectedId);
    const visibleCount = deps.mediaRepository.countItems(filters);

    return {
      activeItemId: selectedItem?.id ?? null,
      items,
      page: createPageMeta(visibleCount, limit, query.offset, items.length),
      selectedItem,
      shell: createShell(false),
      totalCount: deps.mediaRepository.countItems({
        mediaType: "movie",
        source: "radarr",
      }),
      visibleCount,
    };
  }

  function listPriorities(query: MediaWorkspaceQuery): MediaWorkspacePayload {
    const limit = query.limit ?? 100;
    const filters = libraryFilters(query, {
      priorityOnly: true,
    });
    const records = deps.mediaRepository.queryItems({
      ...filters,
      limit,
      offset: query.offset,
      order: "priorities",
      sort: query.sort,
      direction: query.direction,
    });
    const items = withQualityEvidence(records.map((record) => toDashboardItem(record)));
    const selectedItem = toSelectedItem(items, query.selectedId);
    const visibleCount = deps.mediaRepository.countItems(filters);

    return {
      activeItemId: selectedItem?.id ?? null,
      items,
      page: createPageMeta(visibleCount, limit, query.offset, items.length),
      selectedItem,
      shell: createShell(false),
      totalCount: deps.mediaRepository.countItems({ priorityOnly: true }),
      visibleCount,
    };
  }

  function exportFilmsCsv(query: MediaWorkspaceQuery): string {
    const filters = libraryFilters(query, {
      mediaType: "movie",
      source: "radarr",
    });

    return createMediaCsv(
      deps.mediaRepository
        .queryItems({
          ...filters,
          order: "films", sort: query.sort, direction: query.direction,
        })
        .map((record) => toDashboardItem(record)),
    );
  }

  function exportPrioritiesCsv(query: MediaWorkspaceQuery): string {
    const filters = libraryFilters(query, {
      priorityOnly: true,
    });

    return createMediaCsv(
      deps.mediaRepository
        .queryItems({
          ...filters,
          order: "priorities", sort: query.sort, direction: query.direction,
        })
        .map((record) => toDashboardItem(record)),
    );
  }

  return {
    exportFilmsCsv,
    exportPrioritiesCsv,
    getSeriesDetail,
    listFilms,
    listOverview,
    listPriorities,
    listSeries,
    listSettings,
  };
}
