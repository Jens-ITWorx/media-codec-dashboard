import type {
  ConversionInsights,
  DashboardFilters,
  DashboardPayload,
  DashboardShellSnapshot,
  QualityReportFilters,
} from "./types";

export const DEFAULT_FILTERS: DashboardFilters = {
  codec: "all",
  mediaType: "all",
  search: "",
  source: "all",
  status: "all",
  minSizeBytes: null,
  sort: "default",
  direction: "asc",
};

export const DEFAULT_QUALITY_FILTERS: QualityReportFilters = {
  codec: "all",
  collection: null,
  deep: "all",
  direction: "desc",
  hdr: "all",
  minPriority: 0,
  mediaKind: "all",
  search: "",
  sort: "priority",
  workflow: "replace",
  playback: "all",
  decision: "all",
  av1Health: "all",
  evidence: "all",
};

export const EMPTY_CONVERSION_INSIGHTS: ConversionInsights = {
  av1SizeBytes: 0,
  h264BacklogSizeBytes: 0,
  h265BacklogSizeBytes: 0,
  nonAv1SizeBytes: 0,
  prioritySizeBytes: 0,
  topCandidate: null,
  totalSizeBytes: 0,
  unknownSizeBytes: 0,
};

export const EMPTY_PAYLOAD: DashboardPayload = {
  fetchedAt: null,
  conversionInsights: EMPTY_CONVERSION_INSIGHTS,
  items: [],
  summary: {
    av1: 0,
    nonAv1: 0,
    total: 0,
    unknown: 0,
  },
  syncState: {
    lastError: null,
    lastFullSyncAt: null,
    lastSuccessfulUpdateAt: null,
    status: "idle",
  },
  operations: {
    runtime: {
      frontendPollMs: 15000,
      fullResyncIntervalMs: 300000,
      webhookPaths: {
        radarr: "/api/webhooks/radarr",
        sonarr: "/api/webhooks/sonarr",
      },
    },
    sources: {
      radarr: {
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
      },
      sonarr: {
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
      },
    },
    webhooks: {
      failed: 0,
      natural: 0,
      pending: 0,
      processed: 0,
      recent: [],
      test: 0,
      total: 0,
    },
  },
  savedViews: [],
  warnings: [],
};

export const EMPTY_SHELL: DashboardShellSnapshot = {
  fetchedAt: null,
  conversionInsights: EMPTY_CONVERSION_INSIGHTS,
  libraryCounts: {
    films: 0,
    priorities: 0,
    series: 0,
  },
  sourceCounts: {
    radarr: 0,
    sonarr: 0,
  },
  summary: EMPTY_PAYLOAD.summary,
  syncState: EMPTY_PAYLOAD.syncState,
  operations: EMPTY_PAYLOAD.operations,
  recentImports: [],
  savedViews: EMPTY_PAYLOAD.savedViews ?? [],
  warnings: EMPTY_PAYLOAD.warnings,
};
